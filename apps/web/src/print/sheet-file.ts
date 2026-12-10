import { cellText, parseCsv, type Cell } from '@divhelp/shared';

// Reading a spreadsheet the school chose: Setup, Import and Add from a sheet (docs/04 A1, A11).

/** The rows of one file as text. The old system's .xls files are web pages, read as such. */
export async function readSheet(file: File): Promise<string[][]> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.csv')) return parseCsv(await file.text());
  if (name.endsWith('.xlsx')) {
    const { readSheet: read } = await import('read-excel-file/browser');
    // Numbers come as the text in the cell, so no amount passes through a float.
    const rows = (await read(file, { parseNumber: (text: string) => text })) as Cell[][];
    return rows.map((row) => row.map((cell) => cellText(cell)));
  }
  if (name.endsWith('.xls') || name.endsWith('.htm') || name.endsWith('.html')) {
    const text = await file.text();
    const table = new DOMParser().parseFromString(text, 'text/html').querySelector('table');
    if (table === null) {
      throw new Error(
        `${file.name} is an old Excel file. Open it in Excel, choose Save As, Excel Workbook (.xlsx), then add that file.`,
      );
    }
    return [...table.rows].map((row) =>
      [...row.cells].map((cell) => (cell.textContent ?? '').trim()),
    );
  }
  throw new Error(`${file.name}: choose an Excel (.xlsx or .xls) or CSV file.`);
}
