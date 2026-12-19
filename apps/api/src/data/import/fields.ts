import { nameKeyOf } from '../../registrations/registration-catalogue.js';
import { unguard } from '../csv.js';

export type FieldType = 'text' | 'date' | 'money' | 'decimal' | 'boolean' | 'enum' | 'list';

export interface Field {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  /** Other headings schools use for this. */
  aliases?: string[];
  /** For `enum`: the accepted values. */
  values?: readonly string[];
  /** For `enum`: other common spellings of a value, understood without the school saying so. */
  synonyms?: Record<string, string>;
  /** The school can say which of its words mean which value (for values it names itself, too). */
  mappable?: boolean;
}

export interface Mapping {
  /** field key → source heading. */
  fields: Record<string, string>;
  /** field key → { the source's word → the value it means }. */
  values?: Record<string, Record<string, string>>;
  /** Headings kept as school-defined extra fields. */
  extra?: string[];
}

export interface ImportOptions {
  /** How dates like 03/04/2026 are read. ISO dates are always accepted. */
  dateFormat?: 'DMY' | 'MDY';
  /** Attendance: submit registers in which everyone ends up marked. */
  submitRegisters?: boolean;
}

export type Values = Record<string, unknown> & { extra?: Record<string, string> };

/** A heading that names money still owed is not money charged or paid. */
const BALANCE_HEADING = /balance|arrear|outstanding|owing|b\/f|brought forward/i;

export function suggestMapping(fields: Field[], headers: string[]): Mapping {
  const free = new Map(headers.map((h) => [nameKeyOf(h), h]));
  const mapped: Record<string, string> = {};
  for (const field of fields) {
    for (const candidate of [field.label, field.key, ...(field.aliases ?? [])]) {
      const header = free.get(nameKeyOf(candidate));
      if (header === undefined || (field.type === 'money' && BALANCE_HEADING.test(header))) continue;
      mapped[field.key] = header;
      free.delete(nameKeyOf(candidate));
      break;
    }
  }
  return { fields: mapped };
}

/** What is wrong with a mapping itself, before any row is looked at. */
export function mappingProblems(fields: Field[], headers: string[], mapping: Mapping, extraAllowed: boolean) {
  const problems: string[] = [];
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const used = new Set<string>();
  for (const [key, header] of Object.entries(mapping.fields)) {
    const field = byKey.get(key);
    if (!field) problems.push(`"${key}" is not a field of this import`);
    else if (!headers.includes(header)) problems.push(`${field.label}: the file has no column "${header}"`);
    else if (field.type === 'money' && BALANCE_HEADING.test(header)) {
      problems.push(`"${header}" looks like a balance. A balance is not a charge or a payment, and cannot be imported as ${field.label.toLowerCase()}.`);
    }
    used.add(header);
  }
  for (const field of fields) if (field.required && !mapping.fields[field.key]) problems.push(`Choose the column for ${field.label}`);
  for (const header of mapping.extra ?? []) {
    if (!extraAllowed) problems.push('This import has no extra fields');
    else if (!headers.includes(header) || used.has(header)) problems.push(`"${header}" cannot be an extra field`);
    else if (header.length > 40) problems.push(`Extra field headings may have at most 40 characters: "${header}"`);
  }
  return [...new Set(problems)];
}

const TRUE = new Set(['yes', 'y', 'true', '1']);
const FALSE = new Set(['no', 'n', 'false', '0']);
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function parseDate(text: string, format: 'DMY' | 'MDY' = 'DMY'): string | null {
  let y: number, m: number, d: number;
  let match: RegExpExecArray | null;
  if ((match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:T00:00:00)?$/.exec(text))) [y, m, d] = [+match[1], +match[2], +match[3]];
  else if ((match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text))) {
    [d, m, y] = [+match[1], +match[2], +match[3]];
    if (format === 'MDY') [d, m] = [m, d];
  } else if ((match = /^(\d{1,2})[ -]([A-Za-z]{3,9})[ -,]+(\d{4})$/.exec(text))) {
    [d, m, y] = [+match[1], MONTHS.indexOf(match[2].slice(0, 3).toLowerCase()) + 1, +match[3]];
  } else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (y < 1900 || y > 2200 || date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

/** Decimal text in, decimal text out: no number type ever holds an amount. */
export function parseDecimal(text: string): string | null {
  let value = text.replace(/\s/g, '');
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(value)) value = value.replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(value)) return null;
  value = value.replace(/^0+(?=\d)/, '');
  if (value.includes('.')) value = value.replace(/0+$/, '').replace(/\.$/, '');
  return /^\d{1,12}(\.\d{1,2})?$/.test(value) ? value : null;
}

/** One source row as typed values by field, with everything that could not be read. */
export function normalize(fields: Field[], headers: string[], cells: string[], mapping: Mapping, options: ImportOptions, currency: string) {
  const values: Values = {};
  const problems: string[] = [];
  const cell = (header: string) => unguard((cells[headers.indexOf(header)] ?? '').trim());
  for (const field of fields) {
    const header = mapping.fields[field.key];
    let text = header === undefined ? '' : cell(header);
    if (text === '') {
      if (field.required) problems.push(`${field.label} is missing`);
      continue;
    }
    const own = mapping.values?.[field.key];
    if (own) text = Object.entries(own).find(([from]) => from.toLowerCase() === text.toLowerCase())?.[1] ?? text;
    let value: unknown = text;
    if (field.type === 'date') {
      value = parseDate(text, options.dateFormat);
      if (value === null) problems.push(`${field.label}: "${text}" is not a date (use 2026-09-01 or ${options.dateFormat === 'MDY' ? '09/01/2026' : '01/09/2026'})`);
    } else if (field.type === 'money' || field.type === 'decimal') {
      const bare = field.type === 'money' ? text.replace(new RegExp(`^(${currency}|GH₵|GH¢|₵)\\s*`, 'i'), '') : text;
      value = parseDecimal(bare);
      if (value === null) problems.push(`${field.label}: "${text}" is not ${field.type === 'money' ? `an amount in ${currency} with at most two decimals` : 'a number with at most two decimals'}`);
    } else if (field.type === 'boolean') {
      const word = text.toLowerCase();
      value = TRUE.has(word) ? true : FALSE.has(word) ? false : null;
      if (value === null) problems.push(`${field.label}: "${text}" should be yes or no`);
    } else if (field.type === 'enum') {
      const key = nameKeyOf(field.synonyms?.[text.toLowerCase()] ?? text);
      value = field.values!.find((v) => nameKeyOf(v) === key) ?? null;
      if (value === null) problems.push(`${field.label}: "${text}" is not one of ${field.values!.join(', ').toLowerCase().replace(/_/g, ' ')}`);
    } else if (field.type === 'list') {
      value = text.split(';').map((v) => v.trim()).filter(Boolean);
    }
    if (value !== null) values[field.key] = value;
  }
  if (mapping.extra?.length) {
    const extra = Object.fromEntries(mapping.extra.map((h) => [h, cell(h)]).filter(([, v]) => v !== ''));
    if (Object.keys(extra).length) values.extra = extra;
  }
  return { values, problems };
}
