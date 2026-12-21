import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (path: string) => fileURLToPath(new URL(`./src/${path}`, import.meta.url));

// Tests against a real Postgres in Docker (testcontainers). Without a Docker daemon
// they are skipped with a message; run with: pnpm test:integration
export default defineConfig({
  oxc: {
    decorator: { legacy: true, emitDecoratorMetadata: true },
  },
  // The example imports the package by name; point it at the sources so tests share one copy.
  resolve: {
    alias: [
      { find: /^@hub\/service-kit\/testing\/pglite$/, replacement: src('testing/pglite.ts') },
      { find: /^@hub\/service-kit\/testing$/, replacement: src('testing/index.ts') },
      { find: /^@hub\/service-kit$/, replacement: src('index.ts') },
    ],
  },
  test: {
    include: ['test/integration/**/*.int.test.ts'],
    setupFiles: ['reflect-metadata'],
    testTimeout: 120_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
