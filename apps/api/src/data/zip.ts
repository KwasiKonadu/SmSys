import { inflateRawSync } from 'node:zlib';
import { FileError } from './file-error.js';

/**
 * Reading an uploaded ZIP without trusting it. The directory is checked in full before anything is unpacked, and
 * each entry is unpacked with a hard ceiling at the size it declared, so an archive that lies about its size is
 * refused rather than believed.
 */
export interface ZipEntry {
  name: string;
  size: number;
  read(): Uint8Array;
}

const END = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const damaged = () => new FileError('The file is not a readable XLSX workbook');

export function zipEntries(bytes: Uint8Array, limits: { entries: number; expandedBytes: number }): Map<string, ZipEntry> {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end record is last, followed only by a comment of at most 65535 bytes.
  let end = data.length - 22;
  while (end >= 0 && end > data.length - 22 - 65_536 && data.readUInt32LE(end) !== END) end--;
  if (end < 0 || data.readUInt32LE(end) !== END) throw damaged();
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new FileError('ZIP64 workbooks are not accepted');
  if (count > limits.entries) throw new FileError(`The workbook holds more than ${limits.entries} parts`);

  const found = new Map<string, ZipEntry>();
  let expanded = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > data.length || data.readUInt32LE(at) !== CENTRAL) throw damaged();
    const flags = data.readUInt16LE(at + 8);
    const method = data.readUInt16LE(at + 10);
    const packed = data.readUInt32LE(at + 20);
    const size = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28);
    const local = data.readUInt32LE(at + 42);
    const name = data.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);

    if (flags & 1) throw new FileError('Password-protected workbooks are not accepted');
    if (method !== 0 && method !== 8) throw damaged();
    if (name.startsWith('/') || name.includes('\\') || name.split('/').includes('..')) throw new FileError('The workbook holds a part with an unsafe name');
    if (found.has(name.toLowerCase())) throw new FileError('The workbook holds the same part twice');
    expanded += size;
    if (expanded > limits.expandedBytes) throw new FileError('The workbook expands to more data than can be imported');
    if (local + 30 > data.length || data.readUInt32LE(local) !== LOCAL) throw damaged();
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    if (start + packed > data.length) throw damaged();

    found.set(name.toLowerCase(), {
      name,
      size,
      read() {
        const raw = data.subarray(start, start + packed);
        let out: Buffer;
        try {
          out = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) });
        } catch {
          throw damaged();
        }
        if (out.length !== size) throw damaged();
        return out;
      },
    });
  }
  return found;
}
