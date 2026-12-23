import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (path: string) => fileURLToPath(new URL(`./src/${path}`, import.meta.url));

export default defineConfig({
  oxc: {
    decorator: { legacy: true, emitDecoratorMetadata: true },
  },
  resolve: {
    alias: [
      { find: /^@hub\/service-kit\/testing\/pglite$/, replacement: src('testing/pglite.ts') },
      { find: /^@hub\/service-kit\/testing$/, replacement: src('testing/index.ts') },
      { find: /^@hub\/service-kit$/, replacement: src('index.ts') },
    ],
  },
  test: {
    include: ['test/integration/**/*.int.test.ts'],
    globalSetup: ['test/integration/docker.global-setup.ts'],
    setupFiles: ['reflect-metadata'],
    testTimeout: 120_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
