import { z } from 'zod';

const boolean = z.enum(['true', 'false']).transform((value) => value === 'true');

/**
 * Settings for the S3-compatible object store that holds document contents.
 * Shared by the API's environment validation and by the command-line tools, so
 * both read the same variables.
 */
export const storageShape = {
  /** Leave unset for AWS S3. Set it for any other S3-compatible server. */
  STORAGE_ENDPOINT: z.url().optional(),
  STORAGE_REGION: z.string().min(1).default('us-east-1'),
  /** The bucket must exist and must not allow public access. */
  STORAGE_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'must be a valid bucket name'),
  STORAGE_ACCESS_KEY_ID: z.string().min(1),
  STORAGE_SECRET_ACCESS_KEY: z.string().min(1),
  /** Path-style addressing, which most self-hosted servers need. */
  STORAGE_FORCE_PATH_STYLE: boolean.default(false),
};

const storageSchema = z.object(storageShape);
export type StorageConfig = z.output<typeof storageSchema>;

/** Reads the storage settings from a set of variables. Reports names, never values. */
export function loadStorageConfig(source: Record<string, unknown>): StorageConfig {
  const result = storageSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid storage configuration. ${problems}`);
  }
  return result.data;
}
