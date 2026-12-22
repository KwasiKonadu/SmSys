import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { inject } from 'vitest';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { migrateDocumentsToStorage } from '../src/storage/migrate-documents.js';
import { S3DocumentStorage } from '../src/storage/s3-document-storage.js';
import { PDF, PNG } from './support/onboarding.js';

const MIGRATIONS = new URL('../prisma/migrations/', import.meta.url);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const names = () =>
  readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
const sqlOf = (name: string) => readFileSync(new URL(`${name}/migration.sql`, MIGRATIONS), 'utf8');

/**
 * Moving existing documents out of PostgreSQL. A scratch database is taken to
 * the point between the two storage migrations, filled with documents whose
 * bytes are in the database, and migrated.
 */
describe('Moving documents from PostgreSQL to object storage', () => {
  const admin = new URL(inject('adminDatabaseUrl'));
  const name = `smsys_test_mig_${randomBytes(5).toString('hex')}`;
  const migratorLogin = new URL(inject('migratorDatabaseUrl'));
  const urlOf = (login: URL) => {
    const url = new URL(admin);
    url.username = login.username;
    url.password = login.password;
    url.pathname = `/${name}`;
    return url.href;
  };

  const first = names().find((n) => n.endsWith('_document_storage_references'))!;
  const last = names().find((n) => n.endsWith('_document_content_removed'))!;

  let db: pg.Client;
  let prisma: PrismaClient;
  let storage: S3DocumentStorage;
  let registrationId: string;
  const docs: Record<string, { id: string; bytes: Buffer }> = {};

  const insertDocument = async (label: string, bytes: Buffer | null, overrides: { sha256?: string; type?: string } = {}) => {
    const id = crypto.randomUUID();
    const content = bytes ?? Buffer.alloc(0);
    await db.query(
      `INSERT INTO registration_documents
         (id, registration_id, type, file_name, content_type, size_bytes, sha256, data, uploaded_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, (SELECT created_by_user_id FROM school_registrations WHERE id = $2))`,
      [id, registrationId, overrides.type ?? 'other', `${label}.bin`, label === 'png' ? 'image/png' : 'application/pdf',
        Math.max(content.length, 1), overrides.sha256 ?? sha(content), bytes],
    );
    docs[label] = { id, bytes: content };
  };

  const state = async () => {
    const { rows } = await db.query<{ id: string; storage_key: string | null }>('SELECT id, storage_key FROM registration_documents');
    return new Map(rows.map((r) => [r.id, r.storage_key]));
  };

  beforeAll(async () => {
    const root = new pg.Client({ connectionString: admin.href });
    await root.connect();
    await root.query(`CREATE DATABASE "${name}"`);
    await root.end();
    const owner = new pg.Client({ connectionString: urlOf(admin) });
    await owner.connect();
    await owner.query('GRANT USAGE, CREATE ON SCHEMA public TO smsys_migrator WITH GRANT OPTION');
    await owner.end();

    db = new pg.Client({ connectionString: urlOf(migratorLogin) });
    await db.connect();
    // The schema as it was before bytes left the database: everything up to the first storage migration.
    for (const migration of names().filter((n) => n <= first)) await db.query(sqlOf(migration));

    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: urlOf(migratorLogin) }) });
    // Written in SQL: the generated client knows columns this old schema does not have yet.
    const { rows: [user] } = await db.query(
      `INSERT INTO users (id, full_name, email, password_hash, updated_at) VALUES (gen_random_uuid(), 'Old Registrant', 'old@example.test', 'x', now()) RETURNING id`,
    );
    const registration = await prisma.schoolRegistration.create({
      data: { registrantUserId: user.id, createdByUserId: user.id, name: 'Legacy School' },
    });
    registrationId = registration.id;
    storage = new S3DocumentStorage(inject('storageConfig'));
  });

  afterAll(async () => {
    storage?.destroy();
    await prisma?.$disconnect();
    await db?.end();
    const root = new pg.Client({ connectionString: admin.href });
    await root.connect();
    await root.query(`DROP DATABASE IF EXISTS "${name}"`);
    await root.end();
  });

  it('copies, verifies and links each document, and leaves failures untouched', async () => {
    await insertDocument('pdf', PDF);
    await insertDocument('png', PNG);
    await insertDocument('tampered', Buffer.from('%PDF-1.4 tampered'), { sha256: sha(Buffer.from('something else')) });
    await insertDocument('empty', null);

    const report = await migrateDocumentsToStorage(prisma, storage);
    expect(report.migrated).toBe(2);
    expect(report.alreadyInStorage).toBe(0);
    expect(report.failed.map((f) => f.id).sort()).toEqual([docs.tampered.id, docs.empty.id].sort());
    expect(report.failed.find((f) => f.id === docs.tampered.id)?.reason).toMatch(/do not match the recorded/);
    expect(report.failed.find((f) => f.id === docs.empty.id)?.reason).toMatch(/neither stored bytes nor a storage reference/);

    // Stored contents are byte for byte what was in the database, under keys tied to the registration.
    const keys = await state();
    for (const label of ['pdf', 'png'] as const) {
      const key = keys.get(docs[label].id)!;
      expect(key).toBe(`registrations/${registrationId}/${docs[label].id}`);
      expect(Buffer.compare(await storage.get(key), docs[label].bytes)).toBe(0);
    }
    expect(keys.get(docs.tampered.id)).toBeNull();
    expect(keys.get(docs.empty.id)).toBeNull();

    // Nothing was deleted from PostgreSQL: the bytes are still there.
    const { rows } = await db.query<{ data: Buffer | null }>('SELECT data FROM registration_documents WHERE id = $1', [docs.pdf.id]);
    expect(Buffer.compare(rows[0].data!, PDF)).toBe(0);
    await expect(storage.get(`registrations/${registrationId}/${docs.tampered.id}`)).rejects.toThrow();
  });

  it('will not drop the column while any document lacks a stored copy', async () => {
    await expect(db.query(sqlOf(last))).rejects.toThrow(/2 document\(s\) have no object-storage reference/);

    const { rows } = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'registration_documents' AND column_name = 'data'`,
    );
    expect(rows).toHaveLength(1); // Unchanged.
    expect((await state()).size).toBe(4);
  });

  it('continues where it stopped once a problem is resolved, and is safe to repeat', async () => {
    // An operator repairs the recorded digest and discards the row that never had any content.
    await db.query('UPDATE registration_documents SET sha256 = $1 WHERE id = $2', [sha(docs.tampered.bytes), docs.tampered.id]);
    await db.query('DELETE FROM registration_documents WHERE id = $1', [docs.empty.id]);

    const second = await migrateDocumentsToStorage(prisma, storage);
    expect(second).toEqual({ migrated: 1, alreadyInStorage: 2, failed: [] });

    const third = await migrateDocumentsToStorage(prisma, storage);
    expect(third).toEqual({ migrated: 0, alreadyInStorage: 3, failed: [] });
  });

  it('finishes by removing the bytes from PostgreSQL, keeping every document and its association', async () => {
    const before = await state();
    await db.query(sqlOf(last));

    const { rows: columns } = await db.query<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'registration_documents'`,
    );
    expect(columns.map((c) => c.column_name)).not.toContain('data');
    expect(columns.find((c) => c.column_name === 'storage_key')?.is_nullable).toBe('NO');

    expect(await state()).toEqual(before);
    const { rows } = await db.query<{ id: string; registration_id: string }>('SELECT id, registration_id FROM registration_documents');
    expect(rows.every((r) => r.registration_id === registrationId)).toBe(true);
    for (const label of ['pdf', 'png', 'tampered'] as const) {
      expect(Buffer.compare(await storage.get(before.get(docs[label].id)!), docs[label].bytes)).toBe(0);
    }
  });
});
