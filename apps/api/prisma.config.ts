import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// The Prisma CLI uses migration credentials, kept apart from the API's .env.
// Existing variables take precedence over the file.
if (existsSync('.env.migrate')) {
  process.loadEnvFile('.env.migrate');
}

const url = process.env.MIGRATION_DATABASE_URL;
const shadowDatabaseUrl = process.env.SHADOW_DATABASE_URL;

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  // There is deliberately no fallback to DATABASE_URL. The datasource is
  // omitted when unset so that `prisma generate` works without a database.
  ...(url && {
    datasource: {
      url,
      ...(shadowDatabaseUrl && { shadowDatabaseUrl }),
    },
  }),
});
