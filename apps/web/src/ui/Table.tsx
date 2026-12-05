import { ArrowDown, ArrowUp } from 'lucide-react';
import type { ReactNode } from 'react';

export interface Column<Row> {
  readonly key: string;
  readonly header: string;
  readonly cell: (row: Row) => ReactNode;
  /** Money: right-aligned, tabular figures (docs/05 §2). Format with formatNaira. */
  readonly money?: boolean;
  /** The column's name is a button that sorts by it (needs the table's onSort). */
  readonly sortable?: boolean;
}

export interface TableSort {
  readonly key: string;
  readonly direction: 'asc' | 'desc';
}

export interface TableProps<Row> {
  /** Says what the table is; shown above it. */
  readonly caption: string;
  readonly columns: readonly Column<Row>[];
  readonly rows: readonly Row[];
  readonly rowKey: (row: Row) => string;
  /** The totals row, under a double rule: one cell per column key, blank where omitted. */
  readonly totals?: Readonly<Record<string, ReactNode>>;
  /** The first column's label in the totals row. */
  readonly totalsLabel?: string;
  readonly dense?: boolean;
  /** Reversed entries are struck through (docs/04 A2). */
  readonly isReversed?: (row: Row) => boolean;
  /** On phones, each row becomes a stack: the label on the left, the value on the right. */
  readonly stackOnPhone?: boolean;
  /** Shown instead of the table body when there are no rows. */
  readonly empty?: ReactNode;
  /** When the section heading right above already says what the table is, the caption
   * stays for screen readers only, so the page does not say it twice. */
  readonly hideCaption?: boolean;
  /** Which column the rows are sorted by. The caller sorts; the table shows it. */
  readonly sort?: TableSort;
  /** A sortable column's name was pressed. */
  readonly onSort?: (key: string) => void;
}

export function Table<Row>({
  caption,
  columns,
  rows,
  rowKey,
  totals,
  totalsLabel = 'Total',
  dense = false,
  isReversed,
  stackOnPhone = false,
  empty,
  hideCaption = false,
  sort,
  onSort,
}: TableProps<Row>) {
  const align = (column: Column<Row>) => (column.money ? 'money' : undefined);
  return (
    // A table wider than a phone scrolls sideways, so it must take keyboard focus to scroll.
    <div className="table-wrap" role="region" aria-label={caption} tabIndex={0}>
      <table
        className={['table', dense && 'table--dense', stackOnPhone && 'table--stack']
          .filter(Boolean)
          .join(' ')}
      >
        <caption className={hideCaption ? 'visually-hidden' : undefined}>{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => {
              const sorted = sort?.key === column.key ? sort.direction : null;
              const Arrow = sorted === 'asc' ? ArrowUp : ArrowDown;
              return (
                <th
                  key={column.key}
                  scope="col"
                  className={align(column)}
                  aria-sort={
                    sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined
                  }
                >
                  {column.sortable && onSort ? (
                    <button type="button" className="th-sort" onClick={() => onSort(column.key)}>
                      {column.header}
                      {/* The arrow shows only on the sorted column; aria-sort says it in words. */}
                      <Arrow
                        className={sorted === null ? 'icon th-sort__idle' : 'icon'}
                        strokeWidth={1.5}
                        aria-hidden
                      />
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && empty !== undefined && (
            <tr>
              <td colSpan={columns.length} className="table__empty">
                {empty}
              </td>
            </tr>
          )}
          {rows.map((row) => (
            <tr key={rowKey(row)} className={isReversed?.(row) ? 'is-reversed' : undefined}>
              {columns.map((column) => (
                <td key={column.key} className={align(column)} data-label={column.header}>
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {totals && (
          <tfoot>
            <tr>
              {columns.map((column, index) =>
                index === 0 && totals[column.key] === undefined ? (
                  <th key={column.key} scope="row">
                    {totalsLabel}
                  </th>
                ) : (
                  <td key={column.key} className={align(column)} data-label={column.header}>
                    {totals[column.key]}
                  </td>
                ),
              )}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
