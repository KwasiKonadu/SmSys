import { closeSync, openSync, writeSync } from 'node:fs';
import { strToU8, zipSync, Zip, ZipDeflate } from 'fflate';
import { SaxesParser } from 'saxes';
import { FileError } from './file-error.js';
import { zipEntries } from './zip.js';

export { FileError };

/**
 * The little of SpreadsheetML that importing and exporting a table needs. Cells are read as their stored values:
 * formulas are never evaluated (the value the spreadsheet last saved is used), macros are refused, and nothing
 * in a workbook's metadata is believed.
 */
export const DEFAULT_EXPANDED_BYTES = 50 * 1024 * 1024;
export const MAX_COLUMNS = 100;
export const MAX_CELL_LENGTH = 2000;
export const MAX_SHEETS = 50;
/** Ordinary workbooks hold a few dozen parts, more when they carry pictures. */
const MAX_PARTS = 1000;
const MAX_SHARED_STRINGS = 500_000;
const MAX_DEPTH = 64;

type Attributes = Record<string, string>;
function walk(xml: Uint8Array, on: { open?: (name: string, a: Attributes) => void; text?: (t: string) => void; close?: (name: string) => void }) {
  const parser = new SaxesParser();
  const local = (name: string) => name.slice(name.indexOf(':') + 1);
  let depth = 0;
  parser.on('opentag', (tag) => {
    if (++depth > MAX_DEPTH) throw new FileError('The workbook is nested too deeply to be a spreadsheet');
    on.open?.(local(tag.name), tag.attributes);
  });
  parser.on('text', (t) => on.text?.(t));
  parser.on('closetag', (tag) => {
    depth--;
    on.close?.(local(tag.name));
  });
  parser.on('doctype', () => {
    throw new FileError('The workbook contains a document type declaration');
  });
  const decoder = new TextDecoder();
  for (let at = 0; at < xml.length; at += 65_536) parser.write(decoder.decode(xml.subarray(at, at + 65_536), { stream: true }));
  parser.close();
}

const columnOf = (reference: string) => reference.replace(/\d+$/, '').split('').reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** Excel's day number as an ISO date (with time only when there is one). */
function serialDate(serial: number, from1904: boolean) {
  const ms = Math.round((serial + (from1904 ? 1462 : 0) - 25_569) * 86_400_000);
  const iso = new Date(ms).toISOString();
  return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.slice(0, 19);
}

/** Calls `onRow` with each non-empty row of the first sheet and its line number. */
export function readXlsx(bytes: Uint8Array, onRow: (cells: string[], line: number) => void, expandedBytes = DEFAULT_EXPANDED_BYTES) {
  // Everything that can be judged from the directory is judged before anything is unpacked.
  const parts = zipEntries(bytes, { entries: MAX_PARTS, expandedBytes });
  const names = [...parts.keys()];
  if (names.some((n) => n.endsWith('vbaproject.bin') || n.startsWith('xl/macrosheets/'))) throw new FileError('Workbooks with macros are not accepted');
  if (names.filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).length > MAX_SHEETS) throw new FileError(`Workbooks may have at most ${MAX_SHEETS} sheets`);
  const part = (name: string) => parts.get(name.toLowerCase())?.read();
  const workbook = part('xl/workbook.xml');
  if (!workbook) throw new FileError('The file is not an XLSX workbook');

  try {
    const types = part('[Content_Types].xml');
    if (types) {
      walk(types, {
        open: (_name, a) => {
          if (/macroEnabled|ms-excel\.sheet\.macro/i.test(a.ContentType ?? '')) throw new FileError('Workbooks with macros are not accepted');
        },
      });
    }
    let from1904 = false;
    let firstSheet: string | undefined;
    let sheets = 0;
    walk(workbook, {
      open: (name, a) => {
        if (name === 'workbookPr') from1904 = a.date1904 === '1' || a.date1904 === 'true';
        if (name === 'sheet') {
          if (++sheets > MAX_SHEETS) throw new FileError(`Workbooks may have at most ${MAX_SHEETS} sheets`);
          firstSheet ??= a['r:id'];
        }
      },
    });
    let path = 'xl/worksheets/sheet1.xml';
    const rels = part('xl/_rels/workbook.xml.rels');
    if (rels) {
      walk(rels, {
        open: (name, a) => {
          if (name !== 'Relationship' || a.Id !== firstSheet) return;
          if (a.TargetMode === 'External') throw new FileError('The first sheet of the workbook is outside the file');
          path = a.Target.startsWith('/') ? a.Target.slice(1) : `xl/${a.Target}`;
        },
      });
    }
    const sheet = /^xl\/worksheets\/[^/]+\.xml$/i.test(path) ? part(path) : undefined;
    if (!sheet) throw new FileError('The workbook has no readable first sheet');

    const shared: string[] = [];
    const strings = part('xl/sharedStrings.xml');
    if (strings) {
      let current = '';
      let inText = false;
      let phonetic = false;
      walk(strings, {
        open: (name) => {
          if (name === 'si') current = '';
          if (name === 'rPh') phonetic = true;
          if (name === 't') inText = !phonetic;
        },
        // Cut just past the cell limit: enough for a cell that uses it to be refused, without keeping the rest.
        text: (t) => inText && current.length <= MAX_CELL_LENGTH && (current += t.slice(0, MAX_CELL_LENGTH + 1)),
        close: (name) => {
          if (name === 't') inText = false;
          if (name === 'rPh') phonetic = false;
          if (name === 'si' && shared.push(current) > MAX_SHARED_STRINGS) throw new FileError('The workbook holds more distinct text than can be imported');
        },
      });
    }

    // Which cell styles show a number as a date.
    const dateStyles = new Set<number>();
    const styles = part('xl/styles.xml');
    if (styles) {
      const custom = new Set<number>();
      let inCellXfs = false;
      let index = 0;
      walk(styles, {
        open: (name, a) => {
          if (name === 'numFmt' && /[dmy]/i.test(a.formatCode.replace(/"[^"]*"|\[[^\]]*\]/g, ''))) custom.add(Number(a.numFmtId));
          if (name === 'cellXfs') inCellXfs = true;
          if (name === 'xf' && inCellXfs) {
            const id = Number(a.numFmtId ?? 0);
            if ((id >= 14 && id <= 17) || id === 22 || custom.has(id)) dateStyles.add(index);
            index++;
          }
        },
        close: (name) => name === 'cellXfs' && (inCellXfs = false),
      });
    }

    let cells: string[] = [];
    let line = 0;
    let column = -1;
    let type = '';
    let style = 0;
    let value = '';
    let reading = false;
    // Many cells may point at one long string: what they add up to is limited too.
    let characters = 0;
    walk(sheet, {
      open: (name, a) => {
        if (name === 'row') {
          cells = [];
          line = a.r ? Number(a.r) : line + 1;
          column = -1;
        }
        if (name === 'c') {
          column = a.r ? columnOf(a.r) : column + 1;
          type = a.t ?? 'n';
          style = Number(a.s ?? 0);
          value = '';
          if (column >= MAX_COLUMNS) throw new FileError(`Sheets may have at most ${MAX_COLUMNS} columns`);
        }
        if (name === 'v' || name === 't') reading = true;
      },
      text: (t) => {
        if (!reading) return;
        value += t;
        if (value.length > MAX_CELL_LENGTH) throw new FileError(`Line ${line} has a value longer than ${MAX_CELL_LENGTH} characters`);
      },
      close: (name) => {
        if (name === 'v' || name === 't') reading = false;
        if (name === 'c' && value !== '') {
          let text = value;
          if (type === 's') text = shared[Number(value)] ?? '';
          else if (type === 'b') text = value === '1' ? 'true' : 'false';
          else if (type === 'e') text = '';
          else if (type === 'n') text = dateStyles.has(style) ? serialDate(Number(value), from1904) : plainNumber(value);
          if (text.length > MAX_CELL_LENGTH) throw new FileError(`Line ${line} has a value longer than ${MAX_CELL_LENGTH} characters`);
          characters += text.length;
          if (characters > expandedBytes) throw new FileError('The workbook holds more data than can be imported');
          while (cells.length < column) cells.push('');
          cells[column] = text;
        }
        if (name === 'row' && cells.some((c) => c.trim() !== '')) onRow(cells, line);
      },
    });
  } catch (error) {
    if (error instanceof FileError) throw error;
    throw new FileError('The workbook is damaged and could not be read');
  }
}

/** Spreadsheets store 0.1+0.2 artefacts ("1500.5000000000002"); 15 significant digits is what they show. */
function plainNumber(value: string) {
  if (!/[.eE]/.test(value)) return value;
  const number = Number(value);
  return Number.isFinite(number) ? String(Number(number.toPrecision(15))) : value;
}

const escapeXml = (text: string) =>
  // oxlint-disable-next-line no-control-regex -- characters XML cannot carry are dropped
  text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const nameOfColumn = (i: number): string => (i < 26 ? '' : nameOfColumn(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const SHEET_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const FIXED_PARTS = {
  '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
  '_rels/.rels': `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELATIONSHIPS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${SHEET_NS}" xmlns:r="${RELATIONSHIPS}"><sheets><sheet name="Export" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELATIONSHIPS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
};
const SHEET_PATH = 'xl/worksheets/sheet1.xml';
const SHEET_OPEN = `${XML_HEAD}<worksheet xmlns="${SHEET_NS}"><sheetData>`;
const SHEET_CLOSE = '</sheetData></worksheet>';
/** Rows compressed together: enough to compress well, small enough not to matter in memory. */
const ROWS_PER_CHUNK = 500;

function rowXml(row: unknown[], line: number) {
  const cells = row
    .map((value, i) => {
      if (value === null || value === undefined || value === '') return '';
      return `<c r="${nameOfColumn(i)}${line}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value as string | number | boolean))}</t></is></c>`;
    })
    .join('');
  return `<row r="${line}">${cells}</row>`;
}

/** The sheet's XML, a chunk of rows at a time. */
function* sheetChunks(rows: Iterable<unknown[]>) {
  let chunk = [SHEET_OPEN];
  let line = 0;
  for (const row of rows) {
    chunk.push(rowXml(row, ++line));
    if (line % ROWS_PER_CHUNK === 0) {
      yield chunk.join('');
      chunk = [];
    }
  }
  chunk.push(SHEET_CLOSE);
  yield chunk.join('');
}

/** One sheet of text cells. Inline strings are never run as formulas, whatever they start with. */
export function writeXlsx(rows: Iterable<unknown[]>) {
  return Buffer.from(
    zipSync({
      ...Object.fromEntries(Object.entries(FIXED_PARTS).map(([path, xml]) => [path, strToU8(xml)])),
      [SHEET_PATH]: strToU8([...sheetChunks(rows)].join('')),
    }),
  );
}

/** The same workbook written to a new file as it is compressed, so it is never whole in memory. */
export function writeXlsxFile(path: string, rows: Iterable<unknown[]>) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    let failure: Error | undefined;
    const zip = new Zip((error, chunk) => {
      if (error) failure ??= error;
      if (failure) return;
      for (let at = 0; at < chunk.length; ) at += writeSync(fd, chunk, at);
    });
    const part = (name: string) => {
      const file = new ZipDeflate(name, { level: 6 });
      zip.add(file);
      return file;
    };
    for (const [name, xml] of Object.entries(FIXED_PARTS)) part(name).push(strToU8(xml), true);
    const sheet = part(SHEET_PATH);
    for (const chunk of sheetChunks(rows)) sheet.push(strToU8(chunk));
    sheet.push(new Uint8Array(0), true);
    zip.end();
    if (failure) throw failure;
  } finally {
    closeSync(fd);
  }
}
