import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import pg from 'pg';
import type { StorageConfig } from '../../src/storage/storage.config.js';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  interface ProvidedContext {
    appDatabaseUrl: string;
    migratorDatabaseUrl: string;
    decoyDatabaseName: string;
    adminDatabaseUrl: string;
    storageConfig: StorageConfig;
  }
}

/**
 * Reads one variable from the environment or an env file, without loading the
 * file into `process.env`, which the application under test would inherit.
 */
function read(file: string, name: string): string {
  const value =
    process.env[name] ??
    (existsSync(file) ? parseEnv(readFileSync(file, 'utf8'))[name] : undefined);
  if (!value) {
    throw new Error(`Set ${name} (see apps/api/${file}.example)`);
  }
  return value;
}

/**
 * `smsys_test` creates an empty database, the migrator applies the migrations
 * to it, and the application under test connects as `smsys_app`. It is dropped
 * afterwards. The development database is never connected to.
 */
export default async function setup(project: TestProject) {
  const adminUrl = read('.env.test', 'TEST_DATABASE_URL');
  const migratorLogin = new URL(read('.env.migrate', 'MIGRATION_DATABASE_URL'));
  const appLogin = new URL(read('.env', 'DATABASE_URL'));

  const name = `smsys_test_${randomBytes(6).toString('hex')}`;
  // A second, empty database that the application role must fail to drop.
  const decoy = `${name}_decoy`;

  // Always the test server: only the login comes from the other URLs.
  const urlFor = (login: URL) => {
    const url = new URL(adminUrl);
    url.username = login.username;
    url.password = login.password;
    url.pathname = `/${name}`;
    return url.href;
  };

  const run = async (connectionString: string, statements: string[]) => {
    const client = new pg.Client({ connectionString });
    await client.connect();
    try {
      for (const statement of statements) {
        await client.query(statement);
      }
    } finally {
      await client.end();
    }
  };

  // Without FORCE: ending other roles' sessions would need extra privileges.
  // Every connection is closed by the time this runs.
  const drop = () =>
    run(adminUrl, [
      `DROP DATABASE IF EXISTS "${name}"`,
      `DROP DATABASE IF EXISTS "${decoy}"`,
    ]);

  // Document storage: a private bucket of its own, removed afterwards.
  const bucket = name.replace(/_/g, '-');
  const storageConfig: StorageConfig = {
    STORAGE_ENDPOINT: read('.env', 'STORAGE_ENDPOINT'),
    STORAGE_REGION: process.env.STORAGE_REGION ?? 'us-east-1',
    STORAGE_BUCKET: bucket,
    STORAGE_ACCESS_KEY_ID: read('.env', 'STORAGE_ACCESS_KEY_ID'),
    STORAGE_SECRET_ACCESS_KEY: read('.env', 'STORAGE_SECRET_ACCESS_KEY'),
    STORAGE_FORCE_PATH_STYLE: true,
  };
  const s3 = new S3Client({
    region: storageConfig.STORAGE_REGION,
    endpoint: storageConfig.STORAGE_ENDPOINT,
    forcePathStyle: true,
    credentials: {
      accessKeyId: storageConfig.STORAGE_ACCESS_KEY_ID,
      secretAccessKey: storageConfig.STORAGE_SECRET_ACCESS_KEY,
    },
  });
  const dropBucket = async () => {
    try {
      for (;;) {
        const listed = await s3.send(new ListObjectsV2Command({ Bucket: bucket }));
        if (!listed.Contents?.length) break;
        await s3.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: { Objects: listed.Contents.map(({ Key }) => ({ Key })) },
          }),
        );
      }
      await s3.send(new DeleteBucketCommand({ Bucket: bucket }));
    } catch {
      // Already gone, or never created.
    }
    s3.destroy();
  };

  try {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
    await run(adminUrl, [
      `CREATE DATABASE "${name}"`,
      `CREATE DATABASE "${decoy}"`,
    ]);
    await run(urlFor(new URL(adminUrl)), [
      'GRANT USAGE, CREATE ON SCHEMA public TO smsys_migrator WITH GRANT OPTION',
    ]);
    execFileSync('prisma', ['migrate', 'deploy'], {
      env: {
        ...process.env,
        MIGRATION_DATABASE_URL: urlFor(migratorLogin),
      },
      stdio: 'inherit',
    });
  } catch (error) {
    await drop();
    await dropBucket();
    throw error;
  }

  project.provide('appDatabaseUrl', urlFor(appLogin));
  project.provide('migratorDatabaseUrl', urlFor(migratorLogin));
  project.provide('decoyDatabaseName', decoy);
  project.provide('adminDatabaseUrl', adminUrl);
  project.provide('storageConfig', storageConfig);
  return async () => {
    await drop();
    await dropBucket();
  };
}
