import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { nextSort, sortRows, type SortValue } from './sort.js';

export interface Column<Row> {
  readonly key: string;
  readonly header: string;
  readonly cell: (row: Row) => ReactNode;
  /** Money: right-aligned, tabular figures (docs/05 §2). Format with formatNaira. */
  readonly money?: boolean;
  /** The column's name is a button that sorts by it (needs the table's onSort). */
  readonly sortable?: boolean;
  /**
   * What the column sorts by. Given this, the table sorts its rows itself when the column's
   * name is pressed (John, 2 Jan 2027: every list can be sorted). Money sorts largest first.
   */
  readonly sortValue?: (row: Row) => SortValue;
  /** Which way a first press sorts; dates use 'desc' so the newest comes first. */
  readonly sortFirst?: 'asc' | 'desc';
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
  sort: sortGiven,
  onSort: onSortGiven,
}: TableProps<Row>) {
  // A screen that sorts for itself (Debtors keeps its sort in the address) passes sort and
  // onSort; otherwise the table sorts by any column that says what it sorts by.
  const [own, setOwn] = useState<TableSort | undefined>(undefined);
  const selfSorting = onSortGiven === undefined;
  const sort = selfSorting ? own : sortGiven;
  const onSort = selfSorting
    ? (key: string) => {
        const column = columns.find((item) => item.key === key);
        setOwn((now) => nextSort(now, key, column?.sortFirst ?? (column?.money ? 'desc' : 'asc')));
      }
    : onSortGiven;
  const shown = useMemo(() => {
    const value = selfSorting
      ? columns.find((item) => item.key === own?.key)?.sortValue
      : undefined;
    return value === undefined || own === undefined ? rows : sortRows(rows, value, own.direction);
  }, [rows, columns, own, selfSorting]);
  const canSort = (column: Column<Row>) =>
    selfSorting ? column.sortValue !== undefined : column.sortable === true;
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
              const Arrow =
                sorted === 'asc' ? ArrowUp : sorted === 'desc' ? ArrowDown : ArrowUpDown;
              return (
                <th
                  key={column.key}
                  scope="col"
                  className={align(column)}
                  aria-sort={
                    sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined
                  }
                >
                  {canSort(column) ? (
                    <button type="button" className="th-sort" onClick={() => onSort(column.key)}>
                      {column.header}
                      {/* Up and down until sorted, then the way it sorts; aria-sort says it in words. */}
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
          {shown.length === 0 && empty !== undefined && (
            <tr>
              <td colSpan={columns.length} className="table__empty">
                {empty}
              </td>
            </tr>
          )}
          {shown.map((row) => (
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
