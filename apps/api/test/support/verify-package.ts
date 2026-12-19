import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyPackage } from '../../src/data/export/package.js';

/** Verification works on a file, so downloaded bytes are put in one. */
export async function verifyBytes(bytes: Uint8Array) {
  const dir = await mkdtemp(join(tmpdir(), 'package-spec-'));
  try {
    await writeFile(join(dir, 'p.zip'), bytes);
    return await verifyPackage(join(dir, 'p.zip'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
