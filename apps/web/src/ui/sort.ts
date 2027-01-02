/** What a column sorts by: text, a number, money in kobo or a date as yyyy-mm-dd. */
export type SortValue = string | number | bigint | null | undefined;

export interface SortState {
  readonly key: string;
  readonly direction: 'asc' | 'desc';
}

// Admission numbers and "Grade 10" sort as people read them: 2 before 10.
const words = new Intl.Collator('en-GB', { numeric: true, sensitivity: 'base' });

/** Compares two values, ascending. Blanks ("No bill yet") go last whichever way it sorts. */
function compare(a: SortValue, b: SortValue): number {
  if (typeof a === 'string' && typeof b === 'string') return words.compare(a, b);
  if (typeof a === 'bigint' && typeof b === 'bigint') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return words.compare(String(a), String(b));
}

/**
 * The rows in the order a column asks for. The sort is stable, so rows that tie keep the
 * order the screen gave them (usually the one its caption names).
 */
export function sortRows<Row>(
  rows: readonly Row[],
  value: (row: Row) => SortValue,
  direction: 'asc' | 'desc',
): Row[] {
  const sign = direction === 'asc' ? 1 : -1;
  return [...rows].sort((left, right) => {
    const a = value(left);
    const b = value(right);
    const blankA = a === null || a === undefined || a === '';
    const blankB = b === null || b === undefined || b === '';
    if (blankA || blankB) return blankA === blankB ? 0 : blankA ? 1 : -1;
    return sign * compare(a, b);
  });
}

/** Pressing a column: the same one turns round; a new one starts from `first`. */
export function nextSort(
  now: SortState | undefined,
  key: string,
  first: 'asc' | 'desc',
): SortState {
  if (now?.key === key) return { key, direction: now.direction === 'asc' ? 'desc' : 'asc' };
  return { key, direction: first };
}
