/** CSV as spreadsheets expect it: quoted where needed, and no cell that would run as a formula. */
export function csvCell(value: unknown) {
  let text = value === null || value === undefined ? '' : value instanceof Date ? value.toISOString().slice(0, 10) : String(value as string | number | boolean);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const csvLine = (cells: unknown[]) => cells.map(csvCell).join(',') + '\r\n';

/** Undoes the apostrophe `csvCell` adds, so an exported phone number can be imported again. */
export const unguard = (text: string) => (/^'[=+\-@]/.test(text) ? text.slice(1) : text);
