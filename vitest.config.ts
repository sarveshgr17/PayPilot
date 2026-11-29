import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@paypilot/shared': resolve(import.meta.dirname, 'shared/src/index.ts'),
    },
  },
  test: {
    include: [
      'shared/src/**/*.test.ts',
      'server/src/**/*.test.ts',
      'server/scripts/**/*.test.ts',
      'client/src/**/*.test.ts',
    ],
    environment: 'node',
  },
});
