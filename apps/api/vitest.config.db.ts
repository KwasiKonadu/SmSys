import { defineConfig } from 'vitest/config';

// Integration tests against a real PostgreSQL server.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.db-spec.ts'],
    globalSetup: ['./test/support/database.global-setup.ts'],
    setupFiles: ['./test/support/database.setup.ts'],
    fileParallelism: false,
    // Workflows make many requests, each hashing or querying a real database.
    testTimeout: 30_000,
    // The upgrade specs create a database and replay every earlier migration before they start.
    hookTimeout: 60_000,
  },
});
