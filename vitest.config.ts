import { defineConfig } from 'vitest/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@inkdrop/protocol': path.resolve(rootDir, 'packages/protocol/src/index.ts'),
      '@inkdrop/pc-node': path.resolve(rootDir, 'apps/pc-node/src/index.ts'),
    },
  },
  test: {
    globals: false,
    environment: 'node',
    include: [
      'packages/*/tests/**/*.test.ts',
      'apps/*/tests/**/*.test.ts',
    ],
    testTimeout: 15000,
  },
});
