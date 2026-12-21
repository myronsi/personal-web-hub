import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (path: string) => fileURLToPath(new URL(`./src/${path}`, import.meta.url));

export default defineConfig({
  // NestJS needs legacy decorators with metadata; Vite's built-in oxc transformer emits both.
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
    include: ['test/**/*.test.ts'],
    exclude: ['test/integration/**'],
    setupFiles: ['reflect-metadata'],
    testTimeout: 20_000,
  },
});
