import type { Cell, ColumnKind } from '@divhelp/reports';
import { formatNaira, kobo } from '@divhelp/shared';
import { formatDay } from '../ui/dates.js';

/** One cell in words, for the screen, the printout and the PDF (CLAUDE.md rule 3). */
export function cellText(cell: Cell, kind: ColumnKind): string {
  if (cell === null) return '';
  if (kind === 'money' && typeof cell === 'bigint') return formatNaira(kobo(cell));
  if (kind === 'percent' && typeof cell === 'bigint') return percentText(cell);
  if (kind === 'count' && typeof cell === 'number') return cell.toLocaleString('en-NG');
  if (kind === 'date' && typeof cell === 'string' && /^\d{4}-\d{2}-\d{2}/.test(cell)) {
    return formatDay(cell.slice(0, 10));
  }
  return String(cell);
}

/** 4494 basis points as "44.9%", half up to one decimal, as on the dashboard. */
export function percentText(bp: bigint): string {
  const tenths = (bp + 5n) / 10n;
  const whole = tenths / 10n;
  const rest = tenths % 10n;
  return rest === 0n ? `${whole}%` : `${whole}.${rest}%`;
}

/** Money and figures line up on the right (CLAUDE.md UI rules). */
export const alignsRight = (kind: ColumnKind) =>
  kind === 'money' || kind === 'count' || kind === 'percent';
