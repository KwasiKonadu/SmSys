/**
 * Copies document contents that are still in PostgreSQL into object storage,
 * verifying each copy.
 *
 *   pnpm documents:migrate-storage
 *
 * Needed only for a database that held documents before storage was
 * introduced; it does nothing when there are none. Uses the migration
 * credentials (apps/api/.env.migrate) for the database and the STORAGE_*
 * settings from apps/api/.env. See docs/development/document-storage.md.
 */
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { migrateDocumentsToStorage } from '../storage/migrate-documents.js';
import { S3DocumentStorage } from '../storage/s3-document-storage.js';
import { loadStorageConfig } from '../storage/storage.config.js';

if (existsSync('.env.migrate')) process.loadEnvFile('.env.migrate');
const url = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error('MIGRATION_DATABASE_URL is not set (see .env.migrate.example)');

// Only the storage settings: the API's database credentials are not needed here.
const fromFile = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
const config = loadStorageConfig({ ...fromFile, ...process.env });

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
const storage = new S3DocumentStorage(config);
try {
  await storage.check();
  const report = await migrateDocumentsToStorage(prisma, storage, console.log);
  console.log(
    `${report.migrated} migrated, ${report.alreadyInStorage} already in storage, ${report.failed.length} failed`,
  );
  if (report.failed.length > 0) process.exitCode = 1;
} finally {
  storage.destroy();
  await prisma.$disconnect();
}
