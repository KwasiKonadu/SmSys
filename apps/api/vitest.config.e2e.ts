import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // These tests need no database or storage. Point at a closed port so they can
    // never reach a developer's data, and so they run where there is no .env (CI).
    env: {
      DATABASE_URL: 'postgresql://none:none@127.0.0.1:1/none',
      STORAGE_ENDPOINT: 'http://127.0.0.1:1',
      STORAGE_BUCKET: 'none',
      STORAGE_ACCESS_KEY_ID: 'none',
      STORAGE_SECRET_ACCESS_KEY: 'none',
    },
  },
});
