import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { DocumentStorage, StorageObjectNotFoundError, StorageUnavailableError } from './document-storage.js';
import type { StorageConfig } from './storage.config.js';

const NOT_FOUND = new Set(['NoSuchKey', 'NotFound']);

/** DocumentStorage for AWS S3 and S3-compatible servers (RustFS, MinIO, Garage, ...). */
export class S3DocumentStorage extends DocumentStorage {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: StorageConfig) {
    super();
    this.bucket = config.STORAGE_BUCKET;
    this.client = new S3Client({
      region: config.STORAGE_REGION,
      endpoint: config.STORAGE_ENDPOINT,
      forcePathStyle: config.STORAGE_FORCE_PATH_STYLE,
      credentials: {
        accessKeyId: config.STORAGE_ACCESS_KEY_ID,
        secretAccessKey: config.STORAGE_SECRET_ACCESS_KEY,
      },
      // A slow store must not hold requests open indefinitely.
      maxAttempts: 2,
      requestHandler: { connectionTimeout: 3_000, requestTimeout: 20_000 },
    });
  }

  async put(key: string, bytes: Buffer, options: { contentType: string }) {
    try {
      await this.client.send(
        new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: bytes, ContentType: options.contentType }),
      );
    } catch (error) {
      throw new StorageUnavailableError('put', error);
    }
  }

  async get(key: string) {
    try {
      const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return Buffer.from((await response.Body?.transformToByteArray()) ?? []);
    } catch (error) {
      const name = (error as { name?: string }).name ?? '';
      if (NOT_FOUND.has(name)) throw new StorageObjectNotFoundError(key);
      throw new StorageUnavailableError('get', error);
    }
  }

  async putFile(key: string, path: string, options: { contentType: string }) {
    const body = createReadStream(path);
    try {
      await this.client.send(
        new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentLength: (await stat(path)).size, ContentType: options.contentType }),
      );
    } catch (error) {
      throw new StorageUnavailableError('put', error);
    } finally {
      body.destroy();
    }
  }

  async getToFile(key: string, path: string) {
    try {
      const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      await pipeline(response.Body as Readable, createWriteStream(path, { mode: 0o600 }));
    } catch (error) {
      const name = (error as { name?: string }).name ?? '';
      if (NOT_FOUND.has(name)) throw new StorageObjectNotFoundError(key);
      throw new StorageUnavailableError('get', error);
    }
  }

  async delete(key: string) {
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    } catch (error) {
      throw new StorageUnavailableError('delete', error);
    }
  }

  async check() {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch (error) {
      throw new StorageUnavailableError('check', error);
    }
  }

  /** Releases connections. For the process or test that created it. */
  destroy() {
    this.client.destroy();
  }
}
