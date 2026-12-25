import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const TEST_ONLY_MODULE = /\.test\.[jt]sx?$|\/src\/testing\//;

export const testCodeIn = (moduleIds: readonly string[]): string | undefined =>
  moduleIds.find((id) => TEST_ONLY_MODULE.test(id.replaceAll('\\', '/')));

const noTestCodeInBundle: Plugin = {
  name: 'no-test-code-in-bundle',
  generateBundle(_options, bundle) {
    for (const output of Object.values(bundle)) {
      if (output.type !== 'chunk') continue;
      const testOnly = testCodeIn(output.moduleIds);
      if (testOnly !== undefined) this.error(`Test code must not ship in the app: ${testOnly}`);
    }
  },
};

export default defineConfig({
  plugins: [noTestCodeInBundle],
  test: { environment: 'jsdom' },
});
