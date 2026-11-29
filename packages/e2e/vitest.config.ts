import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Only the harness's own unit tests. playwright/ holds Layer 3's
    // Playwright tests, which need a built app and a browser, and fixtures/
    // is copied into the generated app and tested there.
    include: ['src/**/*.test.ts'],
  },
});
