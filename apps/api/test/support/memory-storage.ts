import { readFile, writeFile } from 'node:fs/promises';
import { DocumentStorage, StorageObjectNotFoundError } from '../../src/storage/document-storage.js';

/**
 * A second, complete implementation of `DocumentStorage`, holding objects in
 * memory. It exists to show that the registration and review code depends on
 * the interface and nothing else.
 */
export class MemoryDocumentStorage extends DocumentStorage {
  readonly objects = new Map<string, { bytes: Buffer; contentType: string }>();

  put(key: string, bytes: Buffer, options: { contentType: string }) {
    this.objects.set(key, { bytes: Buffer.from(bytes), contentType: options.contentType });
    return Promise.resolve();
  }

  get(key: string) {
    const found = this.objects.get(key);
    return found ? Promise.resolve(Buffer.from(found.bytes)) : Promise.reject(new StorageObjectNotFoundError(key));
  }

  async putFile(key: string, path: string, options: { contentType: string }) {
    await this.put(key, await readFile(path), options);
  }

  async getToFile(key: string, path: string) {
    await writeFile(path, await this.get(key));
  }

  delete(key: string) {
    this.objects.delete(key);
    return Promise.resolve();
  }

  check() {
    return Promise.resolve();
  }
}
