/**
 * Creates the document bucket on a local S3-compatible server, if it is missing.
 *
 *   pnpm storage:create-bucket
 *
 * For development and tests. Production buckets are created and secured (no
 * public access) with the provider's own tools. Uses the STORAGE_* settings
 * from apps/api/.env.
 */
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { CreateBucketCommand, HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { loadStorageConfig } from '../storage/storage.config.js';

const fromFile = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
const config = loadStorageConfig({ ...fromFile, ...process.env });

const client = new S3Client({
  region: config.STORAGE_REGION,
  endpoint: config.STORAGE_ENDPOINT,
  forcePathStyle: config.STORAGE_FORCE_PATH_STYLE,
  credentials: { accessKeyId: config.STORAGE_ACCESS_KEY_ID, secretAccessKey: config.STORAGE_SECRET_ACCESS_KEY },
});
try {
  try {
    await client.send(new HeadBucketCommand({ Bucket: config.STORAGE_BUCKET }));
    console.log(`Bucket ${config.STORAGE_BUCKET} already exists`);
  } catch {
    await client.send(new CreateBucketCommand({ Bucket: config.STORAGE_BUCKET }));
    console.log(`Created bucket ${config.STORAGE_BUCKET}`);
  }
} finally {
  client.destroy();
}
