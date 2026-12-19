import { createHash } from 'node:crypto';
import type { PrismaClient } from '../generated/prisma/client.js';
import type { DocumentStorage } from './document-storage.js';

export interface MigrationReport {
  migrated: number;
  alreadyInStorage: number;
  failed: { id: string; reason: string }[];
}

interface Row {
  id: string;
  registration_id: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  data: Uint8Array | null;
}

/**
 * Copies document bytes still held in PostgreSQL into object storage, for
 * databases that held documents before storage was introduced.
 *
 * Each document is copied, read back from storage and compared with its
 * recorded digest, and only then given its `storage_key`. The bytes stay in
 * the database until the later migration that drops the column, which refuses
 * to run while any document has no `storage_key`. Nothing is deleted here, a
 * failure leaves the document untouched, and running it again continues where
 * it stopped. The `data` column exists only between the two migrations, so
 * this reads it with raw SQL.
 */
export async function migrateDocumentsToStorage(
  prisma: PrismaClient,
  storage: DocumentStorage,
  log: (message: string) => void = () => {},
): Promise<MigrationReport> {
  const report: MigrationReport = { migrated: 0, alreadyInStorage: 0, failed: [] };

  const [{ count }] = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT count(*) AS count FROM registration_documents WHERE storage_key IS NOT NULL`;
  report.alreadyInStorage = Number(count);

  const pending = await prisma.$queryRaw<Pick<Row, 'id'>[]>`
    SELECT id FROM registration_documents WHERE storage_key IS NULL ORDER BY uploaded_at, id`;

  for (const { id } of pending) {
    try {
      const [row] = await prisma.$queryRaw<Row[]>`
        SELECT id, registration_id, content_type, size_bytes, sha256, data
        FROM registration_documents WHERE id = ${id}::uuid AND storage_key IS NULL`;
      if (!row) continue; // Another run finished it.
      if (!row.data) throw new Error('has neither stored bytes nor a storage reference');

      const bytes = Buffer.from(row.data);
      if (bytes.length !== row.size_bytes || sha256(bytes) !== row.sha256) {
        throw new Error('its bytes do not match the recorded size and digest');
      }

      const key = `registrations/${row.registration_id}/${row.id}`;
      await storage.put(key, bytes, { contentType: row.content_type });
      const stored = await storage.get(key);
      if (stored.length !== row.size_bytes || sha256(stored) !== row.sha256) {
        throw new Error('the stored copy did not match when read back');
      }

      const updated = await prisma.$executeRaw`
        UPDATE registration_documents SET storage_key = ${key}
        WHERE id = ${id}::uuid AND storage_key IS NULL`;
      if (updated === 1) report.migrated++;
      log(`migrated ${id}`);
    } catch (error) {
      report.failed.push({ id, reason: (error as Error).message });
      log(`FAILED ${id}: ${(error as Error).message}`);
    }
  }
  return report;
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
