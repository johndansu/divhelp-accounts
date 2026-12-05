import type { ReactNode } from 'react';

export interface Column<Row> {
  readonly key: string;
  readonly header: string;
  readonly cell: (row: Row) => ReactNode;
  /** Money: right-aligned, tabular figures (docs/05 §2). Format with formatNaira. */
  readonly money?: boolean;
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
            {columns.map((column) => (
              <th key={column.key} scope="col" className={align(column)}>
                {column.header}
              </th>
            ))}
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
