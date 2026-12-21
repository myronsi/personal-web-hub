#!/usr/bin/env node
// Runs a workspace task through Turborepo (ADR 001). Where the turbo binary cannot start —
// for example Windows Smart App Control blocks unsigned executables — it falls back to
// `pnpm -r run`, building dependencies first so tasks see the same inputs as with turbo.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const [task, ...extra] = process.argv.slice(2);
if (!task) {
  console.error('usage: node scripts/run-task.mjs <task> [turbo args]');
  process.exit(2);
}

const require = createRequire(import.meta.url);
const turboShim = require.resolve('turbo/bin/turbo');

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) {
    throw result.error;
  }
  return result.status ?? 1;
}

const probe = spawnSync(process.execPath, [turboShim, '--version'], { encoding: 'utf8' });
if (probe.status === 0) {
  process.exit(run(process.execPath, [turboShim, 'run', task, ...extra]));
}

console.warn(
  `[run-task] turbo could not start (${(probe.stderr || probe.error?.message || '').split('\n').find((l) => /Error|blocked/i.test(l)) ?? 'unknown error'}).\n` +
    '[run-task] Falling back to "pnpm -r run" (topological order, no cache).',
);

// pnpm sets npm_execpath: a JS entry point (pnpm <= 10) or a native executable (pnpm 11+).
const execPath = process.env.npm_execpath;
const pnpm = !execPath
  ? ['corepack', ['pnpm']]
  : /\.[cm]?js$/.test(execPath)
    ? [process.execPath, [execPath]]
    : [execPath, []];
const pnpmRun = (name) => run(pnpm[0], [...pnpm[1], '-r', '--sort', 'run', name]);

if (task !== 'build') {
  const status = pnpmRun('build');
  if (status !== 0) {
    process.exit(status);
  }
}
process.exit(pnpmRun(task));
