import type { Cell as ReportCell, ColumnKind, ReportView } from '@divhelp/reports';
import { kobo, nairaPlain } from '@divhelp/shared';
import { csvNumber, downloadCsv, type CsvCell } from './csv.js';

// docs/09 §1, as the Excel file lays it out: a title, the period, the filters, then each
// table with its header row, lines and totals. Money is naira with two decimals and no
// commas ("45000.00"), worked out from the kobo; dates are 2026-10-01, which every
// spreadsheet reads as a date; percentages keep their sign ("44.94%").

/** Basis points as a percentage with two decimals, from the integer: 4494 is "44.94%". */
function percentText(basisPoints: bigint): string {
  const negative = basisPoints < 0n;
  const abs = negative ? -basisPoints : basisPoints;
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}%`;
}

function csvCell(cell: ReportCell, kind: ColumnKind): CsvCell {
  if (cell === null) return '';
  if (kind === 'money' && typeof cell === 'bigint') return csvNumber(nairaPlain(kobo(cell)));
  if (kind === 'percent' && typeof cell === 'bigint') return csvNumber(percentText(cell));
  if (kind === 'count' && typeof cell === 'number') return csvNumber(String(cell));
  return String(cell);
}

export function reportCsv(view: ReportView): CsvCell[][] {
  const lines: CsvCell[][] = [[view.title], [view.period]];
  if (view.filters.length > 0) lines.push([`Showing: ${view.filters.join(' · ')}`]);
  for (const table of view.tables) {
    lines.push([]);
    if (table.heading !== undefined) lines.push([table.heading]);
    lines.push(table.columns.map((column) => column.label));
    for (const row of [...table.rows, ...(table.totals ?? [])]) {
      lines.push(row.map((cell, index) => csvCell(cell, table.columns[index]?.kind ?? 'text')));
    }
    if (table.rows.length === 0 && (table.totals?.length ?? 0) === 0) {
      lines.push([table.empty ?? 'Nothing to show.']);
    }
  }
  return lines;
}

/** Builds the file in the browser and downloads it: "Term fees 2026-12-08.csv". */
export function downloadReportCsv(view: ReportView, today: string): void {
  downloadCsv(reportCsv(view), `${view.title} ${today}.csv`);
}
