import { Global, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { DocumentStorage } from './document-storage.js';
import { S3DocumentStorage } from './s3-document-storage.js';

/**
 * Binds `DocumentStorage` to a provider. Changing provider means changing the
 * factory below; nothing that uses `DocumentStorage` changes.
 */
@Global()
@Module({
  providers: [
    {
      provide: DocumentStorage,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new S3DocumentStorage({
          STORAGE_ENDPOINT: config.get('STORAGE_ENDPOINT', { infer: true }),
          STORAGE_REGION: config.get('STORAGE_REGION', { infer: true }),
          STORAGE_BUCKET: config.get('STORAGE_BUCKET', { infer: true }),
          STORAGE_ACCESS_KEY_ID: config.get('STORAGE_ACCESS_KEY_ID', { infer: true }),
          STORAGE_SECRET_ACCESS_KEY: config.get('STORAGE_SECRET_ACCESS_KEY', { infer: true }),
          STORAGE_FORCE_PATH_STYLE: config.get('STORAGE_FORCE_PATH_STYLE', { infer: true }),
        }),
    },
  ],
  exports: [DocumentStorage],
})
export class StorageModule implements OnApplicationShutdown {
  constructor(private readonly storage: DocumentStorage) {}

  onApplicationShutdown() {
    if (this.storage instanceof S3DocumentStorage) this.storage.destroy();
  }
}
