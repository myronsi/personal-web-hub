#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const [task, ...extra] = process.argv.slice(2);
if (!task) {
  process.stderr.write('usage: node scripts/run-task.mjs <task> [turbo args]\n');
  process.exit(2);
}

const TURBO_STARTUP_FAILURES = [
  /Unable to find package manager binary/,
  /spawn(?:Sync)? \S*turbo(?:\.exe)?\S* (?:EPERM|EACCES|UNKNOWN)\b/,
];

const startupSpawnCodes = new Set(['EPERM', 'EACCES', 'UNKNOWN']);
const require = createRequire(import.meta.url);
const turboShim = require.resolve('turbo/bin/turbo');

function runTurbo() {
  return new Promise((resolve) => {
    const output = [];
    const child = spawn(process.execPath, [turboShim, 'run', task, ...extra], {
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    const tee = (stream, target) => {
      stream.on('data', (chunk) => {
        output.push(chunk.toString());
        target.write(chunk);
      });
    };
    tee(child.stdout, process.stdout);
    tee(child.stderr, process.stderr);
    child.on('error', (error) => {
      resolve(
        startupSpawnCodes.has(error.code)
          ? { startupFailure: `${error.code} starting turbo` }
          : { status: 1 },
      );
    });
    child.on('close', (status) => {
      if (status === 0) {
        resolve({ status: 0 });
        return;
      }
      const text = output.join('');
      const failure = TURBO_STARTUP_FAILURES.find((pattern) => pattern.test(text));
      resolve(failure ? { startupFailure: text.match(failure)[0] } : { status: status ?? 1 });
    });
  });
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) {
    throw result.error;
  }
  return result.status ?? 1;
}

const turbo = await runTurbo();
if (!turbo.startupFailure) {
  process.exit(turbo.status);
}

process.stderr.write(
  `[run-task] turbo could not start: ${turbo.startupFailure}.\n` +
    '[run-task] Falling back to "pnpm -r run" (topological order, no cache).\n',
);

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
