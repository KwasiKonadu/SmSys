import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // These tests need no database. Point at a closed port so they can never
    // reach a developer's data.
    env: { DATABASE_URL: 'postgresql://none:none@127.0.0.1:1/none' },
  },
});
