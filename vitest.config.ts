import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'scripts/test/**/*.test.ts'],
    // The shared machines of CI, the Windows ones most of all, take several times as long over writing to disk.
    testTimeout: process.env['CI'] ? 30_000 : 5_000,
  },
});
