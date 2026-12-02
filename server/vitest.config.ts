import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// API tests run against a separate database so they never touch dev data.
const TEST_DB = 'postgresql://dine:dine@localhost:5432/dine_central_test?schema=public';

export default defineConfig({
  resolve: {
    alias: {
      '@dine/shared': fileURLToPath(new URL('../packages/shared/src/index.ts', import.meta.url)),
    },
  },
  test: {
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? TEST_DB,
      UPLOAD_DIR: join(tmpdir(), 'dine-central-test-uploads'),
    },
    globalSetup: ['./src/test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
