import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterAll, describe, expect, it } from 'vitest';
import { csvCell, csvLine, unguard } from './csv.js';
import { PackageLimitError, PackageWriter, sha256, verifyPackage } from './export/package.js';
import { mappingProblems, normalize, parseDate, parseDecimal, suggestMapping, type Field } from './import/fields.js';
import { readTable } from './table-reader.js';
import { writeXlsx } from './xlsx.js';

const read = (text: string | Uint8Array, max = 100) => readTable(typeof text === 'string' ? Buffer.from(text) : text, max);
const workbook = (sheet: string, extra: Record<string, string> = {}) => {
  const parts: Record<string, Uint8Array> = {
    'xl/workbook.xml': strToU8('<workbook xmlns:r="r"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${sheet}</sheetData></worksheet>`),
  };
  for (const [name, content] of Object.entries(extra)) parts[name] = strToU8(content);
  return zipSync(parts);
};
const inline = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;

describe('reading CSV', () => {
  it('handles quotes, separators, multi-line values and blank lines, keeping line numbers', () => {
    const table = read('Name,Address,Note\r\n"Mensah, Ama","12 High St\nAccra","said ""hi"""\r\n\r\nKofi,Tema,\r\n');
    expect(table.headers).toEqual(['Name', 'Address', 'Note']);
    expect(table.rows).toEqual([{ line: 2, cells: ['Mensah, Ama', '12 High St\nAccra', 'said "hi"'] }, { line: 5, cells: ['Kofi', 'Tema', ''] }]);
    expect(read('a;b\n1;2').rows[0].cells).toEqual(['1', '2']);
    expect(read('a\tb\n1\t2').rows[0].cells).toEqual(['1', '2']);
  });

  it('reads UTF-8 with or without a mark, UTF-16 and Windows-1252', () => {
    expect(read('\uFEFFName\nEsi').headers).toEqual(['Name']);
    expect(read(Buffer.from('\uFEFFName\nÉsi', 'utf16le'))).toMatchObject({ encoding: 'UTF-16LE', rows: [{ cells: ['Ési'] }] });
    expect(read(Buffer.from([0x4e, 0x0a, 0xc9, 0x73, 0x69]))).toMatchObject({ encoding: 'Windows-1252', rows: [{ cells: ['Ési'] }] });
  });

  it('refuses what it cannot read faithfully, saying why', () => {
    const fails = (input: string | Uint8Array, message: RegExp, max?: number) => expect(() => read(input, max)).toThrow(message);
    fails('', /empty/);
    fails('a,b\n', /no rows/);
    fails('a,a\n1,2', /twice/);
    fails('a,,c\n1,2,3', /no heading/);
    fails('a,b\n1,2,3', /more values/);
    fails('a,b\n"1,2', /malformed/);
    fails(Buffer.from('%PDF-1.7'), /not a spreadsheet/);
    fails(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]), /not a spreadsheet/);
    fails(Buffer.from([0x61, 0x00, 0x62]), /not a spreadsheet/);
    fails(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1]), /xls/);
    fails('a\n1\n2\n3', /at most 2 rows/, 2);
    expect(read('a\n1\n2', 2).rows).toHaveLength(2);
    fails(`a\n${'x'.repeat(2001)}`, /longer than 2000/);
  });
});

describe('reading XLSX', () => {
  it('reads shared and inline text, numbers, dates by style, booleans, and gaps', () => {
    const table = read(
      workbook(`<row r="1">${inline('A1', 'Name')}${inline('B1', 'Born')}${inline('C1', 'Amount')}${inline('D1', 'Boards')}</row><row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" s="1"><v>45901</v></c><c r="C3"><v>1500.5000000000002</v></c><c r="D3" t="b"><v>1</v></c></row>`, {
        'xl/sharedStrings.xml': '<sst><si><r><t>Ama </t></r><r><t>Mensah</t></r></si></sst>',
        'xl/styles.xml': '<styleSheet><cellStyleXfs><xf numFmtId="0"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
      }),
    );
    expect(table).toMatchObject({ format: 'XLSX', headers: ['Name', 'Born', 'Amount', 'Boards'], rows: [{ line: 3, cells: ['Ama Mensah', '2025-09-01', '1500.5', 'true'] }] });
  });

  it('uses the saved value of a formula and never evaluates it', () => {
    const table = read(workbook(`<row r="1">${inline('A1', 'Total')}</row><row r="2"><c r="A2"><f>HYPERLINK("http://evil","x")</f><v>7</v></c></row>`));
    expect(table.rows[0].cells).toEqual(['7']);
  });

  it('refuses macros, other archives, document types and damage', () => {
    expect(() => read(workbook(`<row r="1">${inline('A1', 'a')}</row>`, { 'xl/vbaProject.bin': 'x' }))).toThrow(/macros/);
    expect(() => read(zipSync({ 'hello.txt': strToU8('hi') }))).toThrow(/not an XLSX/);
    expect(() => read(Buffer.from([0x50, 0x4b, 0x03, 0x04, 9, 9, 9]))).toThrow(/readable/);
    expect(() => read(zipSync({ 'xl/workbook.xml': strToU8('<!DOCTYPE x [<!ENTITY a "b">]><workbook/>') }))).toThrow(/XLSX|damaged|document type/);
  });

  it('reads back what it writes, text unchanged, never as a formula', () => {
    const rows = [['Name', 'Formula', 'Phone'], ['A & <B>', '=1+1', '+233200000000'], ['', 'x', null]];
    const bytes = writeXlsx(rows);
    expect(new TextDecoder().decode(unzipSync(bytes)['xl/worksheets/sheet1.xml'])).not.toContain('<f>');
    expect(read(bytes).rows.map((r) => r.cells)).toEqual([['A & <B>', '=1+1', '+233200000000'], ['', 'x', '']]);
  });
});

describe('XLSX resource limits', () => {
  const header = `<row r="1">${inline('A1', 'a')}</row><row r="2">${inline('A2', 'b')}</row>`;
  const small = () => workbook(header);
  const fails = (bytes: Uint8Array, message: RegExp, max = 100, expanded?: number) => expect(() => readTable(bytes, max, expanded)).toThrow(message);
  /** Rewrites the sizes the directory declares for one part. */
  const lie = (bytes: Uint8Array, name: string, size: number) => {
    const copy = Buffer.from(bytes);
    for (let at = 0; at < copy.length - 46; at++) {
      if (copy.readUInt32LE(at) === 0x02014b50 && copy.toString('utf8', at + 46, at + 46 + copy.readUInt16LE(at + 28)) === name) copy.writeUInt32LE(size, at + 24);
    }
    return copy;
  };
  const sheetPath = 'xl/worksheets/sheet1.xml';

  it('refuses a small file that unpacks far past the limit, before unpacking it', () => {
    const bomb = workbook(header, { 'xl/sharedStrings.xml': `<sst>${' '.repeat(5_000_000)}</sst>` });
    expect(bomb.length).toBeLessThan(20_000);
    fails(bomb, /expands to more data/, 100, 1_000_000);
    // Parts the importer never reads count as well.
    fails(workbook(header, { 'xl/media/big.bin': '0'.repeat(2_000_000) }), /expands to more data/, 100, 1_000_000);
    expect(readTable(bomb, 100, 6_000_000).rows).toHaveLength(1);
  });

  it('refuses parts that are not the size they declare, or are damaged', () => {
    const big = workbook(`${header}<!--${'x'.repeat(100_000)}-->`);
    fails(lie(big, sheetPath, 100), /readable XLSX/);
    fails(lie(small(), sheetPath, 9_000), /readable XLSX/);
    const cut = Buffer.from(small());
    fails(cut.subarray(0, cut.length - 30), /readable XLSX/);
    const scrambled = Buffer.from(big);
    scrambled.fill(0xab, 200, 260);
    fails(scrambled, /readable XLSX|damaged|not an XLSX/);
  });

  it('refuses too many sheets and too many parts', () => {
    const sheets = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`xl/worksheets/sheet${i + 2}.xml`, '<worksheet/>']));
    fails(workbook(header, sheets), /at most 50 sheets/);
    const listed = `<workbook xmlns:r="r"><sheets>${'<sheet name="S" r:id="rId1"/>'.repeat(51)}</sheets></workbook>`;
    fails(zipSync({ 'xl/workbook.xml': strToU8(listed) }), /at most 50 sheets/);
    fails(workbook(header, Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`xl/media/${i}.bin`, 'x']))), /more than 1000 parts/);
  });

  it('refuses too many rows or columns and oversized content', () => {
    const rows = (count: number) => workbook(`<row r="1">${inline('A1', 'a')}</row>${Array.from({ length: count }, (_, i) => `<row r="${i + 2}">${inline(`A${i + 2}`, 'v')}</row>`).join('')}`);
    fails(rows(5000), /at most 10 rows/, 10);
    fails(workbook(`<row r="1">${inline('CW1', 'x')}</row>`), /at most 100 columns/);
    fails(workbook(`<row r="1">${inline('ZZZZZZZ1', 'x')}</row>`), /at most 100 columns/);
    fails(workbook(`${header}<row r="3">${inline('A3', 'x'.repeat(3000))}</row>`), /longer than 2000/);
    const shared = { 'xl/sharedStrings.xml': `<sst><si><t>${'y'.repeat(1900)}</t></si><si><t>${'z'.repeat(9000)}</t></si></sst>` };
    fails(workbook(`${header}<row r="3"><c r="A3" t="s"><v>1</v></c></row>`, shared), /longer than 2000/);
    // One string used by very many cells.
    const repeated = Array.from({ length: 60 }, (_, i) => `<row r="${i + 2}"><c r="A${i + 2}" t="s"><v>0</v></c></row>`).join('');
    fails(workbook(`<row r="1">${inline('A1', 'a')}</row>${repeated}`, shared), /more data than can be imported/, 100, 100_000);
  });

  it('refuses suspicious structures', () => {
    const rels = (target: string, mode = '') => `<Relationships><Relationship Id="rId1" Target="${target}"${mode}/></Relationships>`;
    fails(workbook(header, { 'xl/_rels/workbook.xml.rels': rels('http://example.test/s.xml', ' TargetMode="External"') }), /outside the file/);
    fails(workbook(header, { 'xl/_rels/workbook.xml.rels': rels('../secret.xml') }), /no readable first sheet/);
    fails(workbook(header, { '../evil.xml': 'x' }), /unsafe name/);
    fails(workbook(header, { 'XL/workbook.xml': '<workbook/>' }), /same part twice/);
    fails(workbook(header, { 'xl/macrosheets/sheet1.xml': '<x/>' }), /macros/);
    fails(workbook(header, { '[Content_Types].xml': '<Types><Override ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>' }), /macros/);
    fails(workbook(`${'<a>'.repeat(100)}${'</a>'.repeat(100)}`), /nested too deeply/);
    const encrypted = Buffer.from(small());
    for (let at = 0; at < encrypted.length - 46; at++) if (encrypted.readUInt32LE(at) === 0x02014b50) encrypted.writeUInt16LE(1, at + 8);
    fails(encrypted, /Password-protected/);
  });
});

describe('CSV output', () => {
  it('neutralizes anything a spreadsheet would run, and an import undoes it', () => {
    for (const value of ['=1+1', '+233', '-5', '@SUM(A1)', '\tx']) expect(csvCell(value).startsWith("'")).toBe(true);
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvLine(['a,b', null, 2])).toBe('"a,b",,2\r\n');
    expect(unguard("'+233")).toBe('+233');
    expect(unguard("'tis")).toBe("'tis");
  });
});

describe('normalizing values', () => {
  it('reads dates without guessing impossible ones', () => {
    expect(parseDate('2026-09-01')).toBe('2026-09-01');
    expect(parseDate('03/04/2026')).toBe('2026-04-03');
    expect(parseDate('03/04/2026', 'MDY')).toBe('2026-03-04');
    expect(parseDate('1 Sept 2026')).toBe('2026-09-01');
    for (const bad of ['31/02/2026', '2026-13-01', '01/02/26', 'yesterday', '45901']) expect(parseDate(bad), bad).toBeNull();
  });

  it('keeps money as decimal text and refuses to round', () => {
    expect(parseDecimal('1,234,567.50')).toBe('1234567.5');
    expect(parseDecimal('0100.00')).toBe('100');
    expect(parseDecimal('1500.000')).toBe('1500');
    for (const bad of ['1.005', '1,5', '-4', '1e3', '12.3.4', '1234567890123']) expect(parseDecimal(bad), bad).toBeNull();
  });

  const fields: Field[] = [
    { key: 'name', label: 'Name', type: 'text', required: true, aliases: ['Full name'] },
    { key: 'amount', label: 'Amount', type: 'money', aliases: ['Amount paid', 'Balance'] },
    { key: 'sex', label: 'Gender', type: 'enum', values: ['FEMALE', 'MALE'], aliases: ['Sex'] },
    { key: 'boarder', label: 'Boarder', type: 'boolean' },
  ];

  it('suggests columns from other headings but never a balance for money', () => {
    expect(suggestMapping(fields, ['FULL NAME', 'sex', 'Balance']).fields).toEqual({ name: 'FULL NAME', sex: 'sex' });
    expect(mappingProblems(fields, ['Balance b/f'], { fields: { amount: 'Balance b/f' } }, false).join()).toMatch(/balance.*Choose the column for Name|looks like a balance/);
    expect(mappingProblems(fields, ['a'], { fields: { name: 'b', other: 'a' }, extra: ['a'] }, false)).toHaveLength(3);
  });

  it('applies the school’s own words and reports each unreadable value', () => {
    const headers = ['n', 'a', 's', 'b'];
    const mapping = { fields: { name: 'n', amount: 'a', sex: 's', boarder: 'b' }, values: { sex: { F: 'FEMALE' } } };
    expect(normalize(fields, headers, ['Ama', 'GHS 1,000.50', 'f', 'Yes'], mapping, {}, 'GHS')).toEqual({ values: { name: 'Ama', amount: '1000.5', sex: 'FEMALE', boarder: true }, problems: [] });
    expect(normalize(fields, headers, ['', 'ten', 'x', 'maybe'], mapping, {}, 'GHS').problems).toHaveLength(4);
    expect(normalize(fields, headers, ['Ama', 'USD 5', '', ''], mapping, {}, 'GHS').problems[0]).toMatch(/amount in GHS/);
  });
});

describe('school export package', () => {
  const data = strToU8('{"id":1}\n{"id":2}\n');
  const file = { path: 'data/a/a.jsonl', module: 'a', records: 2, bytes: data.length, sha256: sha256(data) };
  const dir = mkdtempSync(join(tmpdir(), 'package-spec-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  let n = 0;
  const build = (files = [file], content = data, maxBytes = 1_000_000) => {
    const path = join(dir, `p${n++}.zip`);
    const writer = new PackageWriter(path, maxBytes);
    try {
      const entry = writer.entry('data/a/a.jsonl');
      entry.write(content);
      entry.end();
      writer.finish({ school: { id: 's', name: 'S' }, exportedAt: 'now', recordCounts: { a: 2 }, files, documents: [], notIncluded: [] });
    } finally {
      writer.close();
    }
    return readFileSync(path);
  };

  it('writes a package of exactly the size limit and not one byte more', () => {
    const noise = randomBytes(300_000);
    const size = build([], noise).length;
    expect(build([], noise, size)).toHaveLength(size);
    expect(() => build([], noise, size - 1)).toThrow(PackageLimitError);
    expect(() => build([], noise, 1000)).toThrow(/larger than/);
  });

  it('verifies a whole package and catches alteration, omission and unknown versions', async () => {
    const verify = (bytes: Uint8Array) => {
      const path = join(dir, `v${n++}.zip`);
      writeFileSync(path, bytes);
      return verifyPackage(path);
    };
    expect(await verify(build())).toMatchObject({ ok: true, problems: [] });
    expect((await verify(build([file], strToU8('{"id":1}\n{"id":3}\n')))).problems.join()).toMatch(/checksum/);
    expect((await verify(build([{ ...file, records: 3 }]))).problems.join()).toMatch(/3 records/);
    expect((await verify(build([{ ...file, dependsOn: ['data/b.jsonl'] } as typeof file]))).problems.join()).toMatch(/depends on/);
    expect((await verify(build([]))).problems.join()).toMatch(/not listed/);
    const entries = unzipSync(build());
    const manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json']));
    expect((await verify(zipSync({ ...entries, 'manifest.json': strToU8(JSON.stringify({ ...manifest, formatVersion: 2 })) }))).problems.join()).toMatch(/version 2/);
    expect((await verify(zipSync({ 'manifest.json': entries['manifest.json'] }))).problems.join()).toMatch(/missing/);
    expect((await verify(Buffer.from('nope'))).ok).toBe(false);
    // A damaged compressed stream is reported, not thrown.
    const damaged = Buffer.from(build());
    damaged.fill(0xff, 30 + 'data/a/a.jsonl'.length, 30 + 'data/a/a.jsonl'.length + 4);
    expect((await verify(damaged)).problems.join()).toMatch(/damaged|checksum/);
  });
});
