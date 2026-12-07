/**
 * A CSV body for the report downloads. One header row, one row per record, CRLF endings and a UTF-8 BOM so
 * Excel opens the Arabic site names in the right encoding instead of mojibake.
 */
export interface CsvColumn<T> {
  key: string;
  header: string;
  value: (row: T) => unknown;
}

const FORMULA_PREFIX = /^(?:[=+\-@\t\r]|[\t\r\n ]+[=+\-@])/;

function cell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v);
  if (FORMULA_PREFIX.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv<T>(columns: readonly CsvColumn<T>[], rows: readonly T[]): string {
  const lines = [columns.map((c) => cell(c.header)).join(',')];
  for (const row of rows) lines.push(columns.map((c) => cell(c.value(row))).join(','));
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}
