// CSV downloads beside every Excel one (John, 9 Dec 2026). The file is plain text: the same
// title, filters, header row, lines and totals as the Excel file, for programs that read CSV.

/** The byte order mark, by its code: it cannot be seen in the source. */
const BOM = String.fromCharCode(0xfeff);

/** A cell of a CSV line: text as written, or an amount or count that must stay a number. */
export type CsvCell = string | { readonly number: string };

/** An amount or count, written as it is: never guarded like text. */
export const csvNumber = (text: string): CsvCell => ({ number: text });

/**
 * A text cell that starts with = + - @ is read as a formula by Excel and others, so a name
 * or note could run as one (CSV injection). A leading apostrophe keeps it as text.
 */
function guarded(text: string): string {
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

/** RFC 4180: a field with a comma, quote or line break is quoted, quotes doubled. */
function field(cell: CsvCell): string {
  const text = typeof cell === 'string' ? guarded(cell) : cell.number;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * The whole file. It starts with a byte order mark so Excel reads it as UTF-8 and shows ₦
 * and accented names properly; lines end in CRLF.
 */
export function csvText(lines: readonly (readonly CsvCell[])[]): string {
  return `${BOM}${lines.map((line) => line.map(field).join(',')).join('\r\n')}\r\n`;
}

/** Downloads text the browser has made, with no trip to the server, so it works offline. */
export function downloadText(text: string, fileName: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadCsv(lines: readonly (readonly CsvCell[])[], fileName: string): void {
  downloadText(csvText(lines), fileName, 'text/csv;charset=utf-8');
}
