import type { ReportView } from '@divhelp/reports';
import type { School } from '../local/receipts.js';
import { formatMoment } from '../ui/dates.js';
import { alignsRight, cellText } from './report-cells.js';
import { Letterhead } from './sheets.js';

/**
 * A report on paper (docs/09 §1): the letterhead, the report's name and period, the filters
 * chosen, who printed it and when, then each table with its totals. Wide reports print on a
 * landscape page.
 */
export function ReportSheet({
  view,
  school,
  printedBy,
}: {
  view: ReportView;
  school: School;
  printedBy: string;
}) {
  const wide = view.tables.some((table) => table.columns.length > 6);
  return (
    <article className={wide ? 'sheet sheet--landscape' : 'sheet'} aria-label={view.title}>
      <Letterhead school={school} />
      <div className="sheet__title">
        <span>{view.title}</span>
        <span>{view.period}</span>
      </div>
      {view.filters.length > 0 && (
        <p className="sheet__grey">Showing: {view.filters.join(' · ')}</p>
      )}
      {view.tables.map((table, index) => (
        <section key={index} className="sheet__section">
          {table.heading !== undefined && <h2 className="sheet__heading">{table.heading}</h2>}
          {table.rows.length === 0 && (table.totals?.length ?? 0) === 0 ? (
            <p>{table.empty ?? 'Nothing to show.'}</p>
          ) : (
            <table className="sheet__table sheet__table--small">
              <thead>
                <tr>
                  {table.columns.map((column, at) => (
                    <th
                      key={at}
                      scope="col"
                      className={alignsRight(column.kind) ? 'money' : undefined}
                    >
                      {column.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, at) => (
                  <tr key={at}>
                    {row.map((cell, column) => {
                      const kind = table.columns[column]?.kind ?? 'text';
                      return (
                        <td key={column} className={alignsRight(kind) ? 'money' : undefined}>
                          {cellText(cell, kind)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
              {(table.totals?.length ?? 0) > 0 && (
                <tfoot>
                  {table.totals?.map((row, at) => (
                    <tr key={at}>
                      {row.map((cell, column) => {
                        const kind = table.columns[column]?.kind ?? 'text';
                        return column === 0 ? (
                          <th key={column} scope="row">
                            {cellText(cell, 'text')}
                          </th>
                        ) : (
                          <td key={column} className={alignsRight(kind) ? 'money' : undefined}>
                            {cellText(cell, kind)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tfoot>
              )}
            </table>
          )}
          {table.note !== undefined && <p className="sheet__grey">{table.note}</p>}
        </section>
      ))}
      <p className="sheet__grey">
        Printed on {formatMoment(new Date().toISOString())} by {printedBy}
      </p>
    </article>
  );
}
