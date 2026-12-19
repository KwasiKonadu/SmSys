import { inject } from 'vitest';

// Runs before each test file is imported, so ConfigModule sees the test database.
process.env.DATABASE_URL = inject('appDatabaseUrl');
