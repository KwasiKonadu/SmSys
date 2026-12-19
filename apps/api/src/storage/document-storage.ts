/** The object does not exist (or was removed outside the application). */
export class StorageObjectNotFoundError extends Error {
  constructor(readonly key: string) {
    super(`Stored object not found: ${key}`);
  }
}

/** The store could not be reached or refused the request. */
export class StorageUnavailableError extends Error {
  constructor(operation: string, cause: unknown) {
    super(`Document storage is unavailable (${operation})`, { cause });
  }
}

/**
 * Where document contents live. Business code depends on this class only:
 * it knows nothing about buckets, endpoints or any provider's SDK, so changing
 * provider means writing another implementation and binding it in
 * `StorageModule`.
 *
 * Keys are chosen by the caller, are never reused, and say nothing a person
 * could guess a document from. Objects are private: the only way to read one
 * is `get`, called by code that has already checked permissions.
 */
export abstract class DocumentStorage {
  /** Stores the bytes under `key`. Rejects with `StorageUnavailableError`. */
  abstract put(key: string, bytes: Buffer, options: { contentType: string }): Promise<void>;

  /**
   * The stored bytes. Rejects with `StorageObjectNotFoundError` when there is
   * no such object, `StorageUnavailableError` for any other failure.
   */
  abstract get(key: string): Promise<Buffer>;

  /** Stores a local file under `key` without holding it in memory. */
  abstract putFile(key: string, path: string, options: { contentType: string }): Promise<void>;

  /** Writes the stored object to a local file without holding it in memory. Errors as for `get`. */
  abstract getToFile(key: string, path: string): Promise<void>;

  /** Removes the object. Removing an absent object succeeds. */
  abstract delete(key: string): Promise<void>;

  /** Resolves when the store can be used. For readiness checks. */
  abstract check(): Promise<void>;
}
