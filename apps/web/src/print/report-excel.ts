import type { Cell as ReportCell, ColumnKind, ReportView } from '@divhelp/reports';
import { kobo, nairaForSpreadsheet } from '@divhelp/shared';
import type { Cell, SheetData } from 'write-excel-file/browser';

// docs/09 §1: one sheet with a title, the filters, a header row, the lines and the totals.
// Money is a number in naira with two decimals, so the file adds up in Excel; dates are
// dates; codes (receipt and admission numbers, phones) stay text.

const NAIRA_FORMAT = '#,##0.00';
const DATE_FORMAT = 'd mmm yyyy';

function excelCell(cell: ReportCell, kind: ColumnKind, bold = false): Cell {
  const weight = bold ? { fontWeight: 'bold' as const } : {};
  if (cell === null) return { value: undefined };
  if (kind === 'money' && typeof cell === 'bigint') {
    return {
      value: nairaForSpreadsheet(kobo(cell)),
      type: Number,
      format: NAIRA_FORMAT,
      ...weight,
    };
  }
  if (kind === 'percent' && typeof cell === 'bigint') {
    // Basis points to a fraction Excel shows as a percentage: 4494 is 0.4494.
    return { value: Number(cell) / 10_000, type: Number, format: '0.0%', ...weight };
  }
  if (kind === 'count' && typeof cell === 'number') return { value: cell, type: Number, ...weight };
  if (kind === 'date' && typeof cell === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(cell)) {
    return { value: new Date(`${cell}T00:00:00Z`), type: Date, format: DATE_FORMAT, ...weight };
  }
  return { value: String(cell), type: String, ...weight };
}

export function reportSheet(view: ReportView): SheetData {
  const rows: SheetData = [
    [{ value: view.title, fontWeight: 'bold' }],
    [{ value: view.period, type: String }],
  ];
  if (view.filters.length > 0)
    rows.push([{ value: `Showing: ${view.filters.join(' · ')}`, type: String }]);
  for (const table of view.tables) {
    rows.push([]);
    if (table.heading !== undefined) rows.push([{ value: table.heading, fontWeight: 'bold' }]);
    rows.push(table.columns.map((column) => ({ value: column.label, fontWeight: 'bold' })));
    for (const row of table.rows) {
      rows.push(row.map((cell, index) => excelCell(cell, table.columns[index]?.kind ?? 'text')));
    }
    for (const row of table.totals ?? []) {
      rows.push(
        row.map((cell, index) => excelCell(cell, table.columns[index]?.kind ?? 'text', true)),
      );
    }
    if (table.rows.length === 0 && (table.totals?.length ?? 0) === 0) {
      rows.push([{ value: table.empty ?? 'Nothing to show.', type: String }]);
    }
  }
  return rows;
}

/** Builds the file in the browser and downloads it: "Term fees 2026-12-08.xlsx". */
export async function downloadReport(view: ReportView, today: string): Promise<void> {
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  const widest = Math.max(1, ...view.tables.map((table) => table.columns.length));
  await writeXlsxFile(reportSheet(view), {
    sheet: view.title.slice(0, 31),
    columns: Array.from({ length: widest }, (_, index) => ({ width: index === 0 ? 30 : 18 })),
  }).toFile(`${view.title} ${today}.xlsx`);
}
