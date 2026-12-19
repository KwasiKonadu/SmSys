import { parse } from 'csv-parse/sync';
import { DEFAULT_EXPANDED_BYTES, FileError, MAX_CELL_LENGTH, MAX_COLUMNS, readXlsx } from './xlsx.js';

export { FileError, MAX_CELL_LENGTH, MAX_COLUMNS };

export interface SourceRow {
  /** The line in the source sheet; the header is usually line 1. */
  line: number;
  cells: string[];
}
export interface Table {
  format: 'CSV' | 'XLSX';
  encoding: string | null;
  headers: string[];
  rows: SourceRow[];
}

const startsWith = (bytes: Uint8Array, ...signature: number[]) => signature.every((b, i) => bytes[i] === b);

/** Text in the encodings spreadsheets actually save: UTF-8, UTF-16 with a mark, and Windows-1252. */
function decode(bytes: Uint8Array): { text: string; encoding: string } {
  if (startsWith(bytes, 0xff, 0xfe)) return { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'UTF-16LE' };
  if (startsWith(bytes, 0xfe, 0xff)) return { text: new TextDecoder('utf-16be').decode(bytes), encoding: 'UTF-16BE' };
  if (bytes.includes(0)) throw new FileError('The file is not a spreadsheet: upload CSV or XLSX');
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'UTF-8' };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'Windows-1252' };
  }
}

/** The separator used most on the first line, outside quotes. */
function delimiterOf(text: string) {
  const counts = new Map([[',', 0], [';', 0], ['\t', 0]]);
  let quoted = false;
  for (const c of text.slice(0, 10_000)) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === '\n') break;
    else if (!quoted && counts.has(c)) counts.set(c, counts.get(c)! + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}

/** Reads a whole table, deciding what the file is from its content. */
export function readTable(bytes: Uint8Array, maxRows: number, expandedBytes = DEFAULT_EXPANDED_BYTES): Table {
  if (bytes.length === 0) throw new FileError('The file is empty');
  if (startsWith(bytes, 0xd0, 0xcf, 0x11, 0xe0)) throw new FileError('Old .xls workbooks (and password-protected ones) are not supported: save as XLSX or CSV');
  if (startsWith(bytes, 0x25, 0x50, 0x44, 0x46) || startsWith(bytes, 0x89, 0x50, 0x4e, 0x47) || startsWith(bytes, 0xff, 0xd8, 0xff)) {
    throw new FileError('The file is not a spreadsheet: upload CSV or XLSX');
  }
  const rows: SourceRow[] = [];
  const add = (cells: string[], line: number) => {
    if (rows.length > maxRows) throw new FileError(`Files may have at most ${maxRows} rows; split the file`);
    if (cells.some((c) => c.length > MAX_CELL_LENGTH)) throw new FileError(`Line ${line} has a value longer than ${MAX_CELL_LENGTH} characters`);
    rows.push({ line, cells });
  };

  let format: Table['format'] = 'XLSX';
  let encoding: string | null = null;
  if (startsWith(bytes, 0x50, 0x4b, 0x03, 0x04)) readXlsx(bytes, add, expandedBytes);
  else {
    format = 'CSV';
    const decoded = decode(bytes);
    encoding = decoded.encoding;
    let parsed: { record: string[]; info: { lines: number } }[];
    try {
      parsed = parse(decoded.text, {
        bom: true, delimiter: delimiterOf(decoded.text), relax_column_count: true, info: true,
        max_record_size: MAX_CELL_LENGTH * MAX_COLUMNS, to: maxRows + 2,
      }) as unknown as typeof parsed;
    } catch (error) {
      const line = (error as { lines?: number }).lines;
      throw new FileError(`The CSV file is malformed${line ? ` near line ${line}` : ''}: check for unmatched quotes`);
    }
    // A record's line is where the previous one ended, so multi-line values keep the numbering right.
    let ended = 0;
    for (const { record, info } of parsed) {
      if (record.some((c) => c.trim() !== '')) add(record, ended + 1);
      ended = info.lines;
    }
  }

  const header = rows.shift();
  if (!header) throw new FileError('The file has no header row');
  const headers = header.cells.map((h) => h.trim());
  while (headers.length && headers[headers.length - 1] === '') headers.pop();
  if (headers.length === 0 || headers.length > MAX_COLUMNS) throw new FileError(`The first row must hold between 1 and ${MAX_COLUMNS} column headings`);
  const seen = new Set<string>();
  for (const [i, h] of headers.entries()) {
    if (h === '') throw new FileError(`Column ${i + 1} has no heading`);
    if (seen.has(h.toLowerCase())) throw new FileError(`The heading "${h}" appears twice`);
    seen.add(h.toLowerCase());
  }
  if (rows.length === 0) throw new FileError('The file has headings but no rows');
  if (rows.length > maxRows) throw new FileError(`Files may have at most ${maxRows} rows; split the file`);
  for (const row of rows) {
    if (row.cells.slice(headers.length).some((c) => c.trim() !== '')) throw new FileError(`Line ${row.line} has more values than there are headings`);
    row.cells = headers.map((_, i) => row.cells[i] ?? '');
  }
  return { format, encoding, headers, rows };
}
