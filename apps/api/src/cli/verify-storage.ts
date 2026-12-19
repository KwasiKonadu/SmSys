/**
 * Compares the database's file references with the bucket, after a restore or on a schedule.
 *
 *   pnpm storage:verify            # every referenced object exists, at the recorded size
 *   pnpm storage:verify --deep     # also reads each one and compares its digest
 *   pnpm storage:verify --orphans  # also lists objects nothing refers to
 *
 * Reads only: it changes neither the database nor the bucket. Uses DATABASE_URL (the runtime role is enough) and
 * the STORAGE_* settings. Exits 1 when a referenced object is missing or altered. Orphans do not fail it: a
 * database restored to an earlier time than the bucket leaves them, and they may be wanted.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import pg from 'pg';
import { loadStorageConfig, type StorageConfig } from '../storage/storage.config.js';

interface Reference {
  source: string;
  id: string;
  key: string;
  sha256: string | null;
  size: number | null;
}

/** Every column that names a stored object. A file purged by retention is no longer referred to. */
const REFERENCES = `
  SELECT 'registration_documents' AS source, id, storage_key AS key, sha256, size_bytes AS size FROM registration_documents
  UNION ALL SELECT 'student_documents', id, storage_key, sha256, size_bytes FROM student_documents
  UNION ALL SELECT 'staff_documents', id, storage_key, sha256, size_bytes FROM staff_documents
  UNION ALL SELECT 'students.photo', id, photo_storage_key, photo_sha256, NULL FROM students WHERE photo_storage_key IS NOT NULL
  UNION ALL SELECT 'staff.photo', id, photo_storage_key, photo_sha256, NULL FROM staff WHERE photo_storage_key IS NOT NULL
  UNION ALL SELECT 'school_profiles.logo', school_id, logo_storage_key, logo_sha256, NULL FROM school_profiles WHERE logo_storage_key IS NOT NULL
  UNION ALL SELECT 'import_jobs', id, storage_key, sha256, size_bytes FROM import_jobs WHERE purged_at IS NULL
  UNION ALL SELECT 'export_jobs', id, storage_key, sha256, size_bytes FROM export_jobs WHERE storage_key IS NOT NULL AND status = 'READY'`;

export interface StorageReport {
  referenced: number;
  missing: string[];
  altered: string[];
  orphans: string[];
}

export async function verifyStorage(databaseUrl: string, config: StorageConfig, options: { deep?: boolean; orphans?: boolean } = {}): Promise<StorageReport> {
  const database = new pg.Client({ connectionString: databaseUrl });
  const client = new S3Client({
    region: config.STORAGE_REGION,
    endpoint: config.STORAGE_ENDPOINT,
    forcePathStyle: config.STORAGE_FORCE_PATH_STYLE,
    credentials: { accessKeyId: config.STORAGE_ACCESS_KEY_ID, secretAccessKey: config.STORAGE_SECRET_ACCESS_KEY },
  });
  try {
    await database.connect();
    // The bucket is listed first, so a file uploaded while this runs is not reported as missing.
    const stored = new Map<string, number>();
    let next: string | undefined;
    do {
      const page = await client.send(new ListObjectsV2Command({ Bucket: config.STORAGE_BUCKET, ContinuationToken: next }));
      for (const object of page.Contents ?? []) stored.set(object.Key!, object.Size ?? 0);
      next = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (next);
    const { rows } = await database.query<Reference>(REFERENCES);

    const report: StorageReport = { referenced: rows.length, missing: [], altered: [], orphans: [] };
    const known = new Set<string>();
    for (const row of rows) {
      known.add(row.key);
      // Names the record, not the key: the record is what someone repairs.
      const name = `${row.source} ${row.id}`;
      const size = stored.get(row.key);
      if (size === undefined) report.missing.push(name);
      else if (row.size !== null && Number(row.size) !== size) report.altered.push(name);
      else if (options.deep && row.sha256) {
        const body = (await client.send(new GetObjectCommand({ Bucket: config.STORAGE_BUCKET, Key: row.key }))).Body!;
        const digest = createHash('sha256');
        for await (const chunk of body as AsyncIterable<Buffer>) digest.update(chunk);
        if (digest.digest('hex') !== row.sha256) report.altered.push(name);
      }
    }
    if (options.orphans) report.orphans = [...stored.keys()].filter((key) => !known.has(key));
    return report;
  } finally {
    client.destroy();
    await database.end();
  }
}

async function main() {
  const fromFile = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
  const env = { ...fromFile, ...process.env };
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const args = new Set(process.argv.slice(2));
  const report = await verifyStorage(env.DATABASE_URL, loadStorageConfig(env), { deep: args.has('--deep'), orphans: args.has('--orphans') });
  console.log(`${report.referenced} referenced, ${report.missing.length} missing, ${report.altered.length} altered${args.has('--orphans') ? `, ${report.orphans.length} unreferenced` : ''}`);
  for (const name of report.missing) console.log(`MISSING ${name}`);
  for (const name of report.altered) console.log(`ALTERED ${name}`);
  for (const key of report.orphans) console.log(`UNREFERENCED ${key}`);
  process.exitCode = report.missing.length + report.altered.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Verification failed');
    process.exitCode = 2;
  });
}
