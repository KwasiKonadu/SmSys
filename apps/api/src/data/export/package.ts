import { createHash } from 'node:crypto';
import { closeSync, openSync, writeSync } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';
import { strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate';

export const PACKAGE_FORMAT = 'smsys-school-export';
export const PACKAGE_VERSION = 1;
/** The database schema the data files follow: the latest migration that shapes them. */
export const PACKAGE_SCHEMA = '20270108090000_procurement_history_index';
const MAX_EXPANDED_BYTES = 8 * 1024 * 1024 * 1024;

export interface PackageFile {
  path: string;
  module: string;
  /** Rows (lines) for data files. */
  records?: number;
  /** Data files whose identifiers this one refers to: load those first. */
  dependsOn?: string[];
  bytes: number;
  sha256: string;
}
export interface PackageDocument {
  path: string;
  owner: { table: string; id: string };
  kind: string;
  contentType: string | null;
  bytes: number;
  sha256: string;
}
export interface Manifest {
  format: string;
  formatVersion: number;
  databaseSchema: string;
  school: { id: string; name: string };
  exportedAt: string;
  recordCounts: Record<string, number>;
  files: PackageFile[];
  documents: PackageDocument[];
  notIncluded: string[];
}

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** A ZIP without the 64-bit extensions holds at most 65535 entries, the manifest among them. */
const MAX_ENTRIES = 65_000;
export class PackageLimitError extends Error {}

export interface Entry {
  write(chunk: Uint8Array): void;
  /** Closes the entry and says what went into it. */
  end(): { bytes: number; sha256: string };
}

/**
 * Writes a package to a file a piece at a time: compressed bytes go to disk as they are produced, so memory does
 * not grow with the size of the package. Entries are written one after another; the manifest comes last. Stops as
 * soon as the file would pass `maxBytes`.
 */
export class PackageWriter {
  private readonly zip: Zip;
  private readonly fd: number;
  private written = 0;
  private entries = 0;
  private failure?: Error;
  private open = true;

  constructor(path: string, private readonly maxBytes: number) {
    this.fd = openSync(path, 'wx', 0o600);
    this.zip = new Zip((error, chunk) => {
      if (error) this.failure ??= error;
      if (this.failure) return;
      this.written += chunk.length;
      if (this.written > this.maxBytes) {
        this.failure = new PackageLimitError(`The package would be larger than ${Math.round(this.maxBytes / 1024 / 1024)} MiB, the limit for one package`);
        return;
      }
      for (let at = 0; at < chunk.length; ) at += writeSync(this.fd, chunk, at);
    });
  }

  private check() {
    if (this.failure) throw this.failure;
  }

  /** `compress: false` for bytes that are compressed already, such as photographs. */
  entry(path: string, compress = true): Entry {
    if (++this.entries > MAX_ENTRIES) throw new PackageLimitError(`A package may hold at most ${MAX_ENTRIES} files`);
    const file = compress ? new ZipDeflate(path, { level: 6 }) : new ZipPassThrough(path);
    this.zip.add(file);
    const hash = createHash('sha256');
    let bytes = 0;
    return {
      write: (chunk) => {
        hash.update(chunk);
        bytes += chunk.length;
        // In slices, so one large piece is not compressed into one large piece of memory.
        for (let at = 0; at < chunk.length; at += 1 << 20) file.push(chunk.slice(at, at + (1 << 20)));
        this.check();
      },
      end: () => {
        file.push(new Uint8Array(0), true);
        this.check();
        return { bytes, sha256: hash.digest('hex') };
      },
    };
  }

  /** Adds the manifest and closes the file. Returns its size. */
  finish(manifest: Omit<Manifest, 'format' | 'formatVersion' | 'databaseSchema'>) {
    const full: Manifest = { format: PACKAGE_FORMAT, formatVersion: PACKAGE_VERSION, databaseSchema: PACKAGE_SCHEMA, ...manifest };
    const entry = this.entry('manifest.json');
    entry.write(strToU8(JSON.stringify(full, null, 2)));
    entry.end();
    this.zip.end();
    this.check();
    this.close();
    return this.written;
  }

  /** Releases the file; safe to call again. The caller removes it. */
  close() {
    if (this.open) closeSync(this.fd);
    this.open = false;
  }
}

interface Stored {
  method: number;
  /** Where the compressed bytes start, and how many there are. */
  start: number;
  packed: number;
  size: number;
}
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;

/** The archive's directory, read from the end of the file; nothing is unpacked. */
async function directory(file: FileHandle) {
  const { size } = await file.stat();
  const read = async (at: number, length: number) => {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, at);
    if (bytesRead !== length) throw new Error('short');
    return buffer;
  };
  const tail = await read(Math.max(0, size - 65_557), Math.min(size, 65_557));
  let end = tail.length - 22;
  while (end >= 0 && tail.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('no end record');
  const count = tail.readUInt16LE(end + 10);
  const central = await read(tail.readUInt32LE(end + 16), tail.readUInt32LE(end + 12));
  const entries = new Map<string, Stored>();
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (central.readUInt32LE(at) !== 0x02014b50) throw new Error('directory');
    const method = central.readUInt16LE(at + 10);
    const packed = central.readUInt32LE(at + 20);
    const entrySize = central.readUInt32LE(at + 24);
    const nameLength = central.readUInt16LE(at + 28);
    const local = central.readUInt32LE(at + 42);
    const name = central.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + central.readUInt16LE(at + 30) + central.readUInt16LE(at + 32);
    const header = await read(local, 30);
    if (header.readUInt32LE(0) !== 0x04034b50 || (method !== 0 && method !== 8) || entries.has(name)) throw new Error('entry');
    entries.set(name, { method, start: local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28), packed, size: entrySize });
  }
  return entries;
}

/** One entry's unpacked bytes, a piece at a time, never past the size the archive declared for it. */
async function unpack(file: FileHandle, entry: Stored, onChunk: (chunk: Buffer) => void) {
  let seen = 0;
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      seen += chunk.length;
      if (seen > entry.size) return done(new Error('longer than declared'));
      onChunk(chunk);
      done();
    },
  });
  const source = entry.packed === 0 ? Readable.from([]) : file.createReadStream({ start: entry.start, end: entry.start + entry.packed - 1, autoClose: false });
  if (entry.method === 0) await pipeline(source, sink);
  else await pipeline(source, createInflateRaw(), sink);
}

/**
 * Whether a package is whole and is one this version understands: the first step of any future restore. It reads
 * only, a piece at a time, so memory does not grow with the package; nothing is loaded anywhere.
 */
export async function verifyPackage(path: string): Promise<{ ok: boolean; problems: string[]; manifest?: Manifest }> {
  const file = await open(path, 'r');
  try {
    let entries: Map<string, Stored>;
    try {
      entries = await directory(file);
    } catch {
      return { ok: false, problems: ['The file is not a readable ZIP archive'] };
    }
    if ([...entries.values()].reduce((n, e) => n + e.size, 0) > MAX_EXPANDED_BYTES) return { ok: false, problems: ['The package expands to more data than can be checked'] };
    let manifest: Manifest;
    try {
      const entry = entries.get('manifest.json')!;
      if (entry.size > MAX_MANIFEST_BYTES) throw new Error('too large');
      const chunks: Buffer[] = [];
      await unpack(file, entry, (c) => chunks.push(c));
      manifest = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Manifest;
      if (!Array.isArray(manifest.files) || !Array.isArray(manifest.documents)) throw new Error('shape');
    } catch {
      return { ok: false, problems: ['manifest.json is missing or unreadable'] };
    }
    const problems: string[] = [];
    if (manifest.format !== PACKAGE_FORMAT) problems.push('This is not a school export package');
    if (manifest.formatVersion !== PACKAGE_VERSION) problems.push(`Package version ${manifest.formatVersion} is not supported`);
    if (manifest.databaseSchema !== PACKAGE_SCHEMA) problems.push(`The package follows database schema ${manifest.databaseSchema}; this system is at ${PACKAGE_SCHEMA}`);
    const listed = new Set(['manifest.json']);
    const paths = new Set(manifest.files.map((f) => f.path));
    for (const item of [...manifest.files, ...manifest.documents] as (PackageFile | PackageDocument)[]) {
      listed.add(item.path);
      const entry = entries.get(item.path);
      if (!entry) {
        problems.push(`${item.path} is missing`);
        continue;
      }
      const hash = createHash('sha256');
      let bytes = 0;
      let lines = 0;
      let inLine = false;
      try {
        await unpack(file, entry, (chunk) => {
          hash.update(chunk);
          bytes += chunk.length;
          for (const byte of chunk) {
            if (byte !== 10) inLine = true;
            else if (inLine) {
              lines++;
              inLine = false;
            }
          }
        });
      } catch {
        problems.push(`${item.path} is damaged`);
        continue;
      }
      if (bytes !== item.bytes || hash.digest('hex') !== item.sha256) problems.push(`${item.path} does not match its checksum`);
      if ('records' in item && item.records !== undefined && lines + (inLine ? 1 : 0) !== item.records) problems.push(`${item.path} does not hold ${item.records} records`);
    }
    for (const item of manifest.files) for (const needed of item.dependsOn ?? []) if (!paths.has(needed)) problems.push(`${item.path} depends on ${needed}, which is not in the package`);
    for (const name of entries.keys()) if (!listed.has(name)) problems.push(`${name} is not listed in the manifest`);
    return { ok: problems.length === 0, problems, manifest };
  } finally {
    await file.close();
  }
}
