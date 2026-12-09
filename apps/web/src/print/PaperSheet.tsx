import { Fragment } from 'react';
import type { Paper, PaperPart, PaperRow } from './paper.js';
import { Letterhead } from './sheets.js';

// The printed side of the shared template (docs/10 §1). paper-pdf.ts draws the same parts.

const isHeading = (row: PaperRow): row is { readonly heading: string } => !Array.isArray(row);

function Part({ part }: { part: PaperPart }) {
  if (part.kind === 'facts') {
    return (
      <dl className="sheet__facts">
        {part.pairs.map(([label, value]) => (
          <Fragment key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </Fragment>
        ))}
      </dl>
    );
  }
  if (part.kind === 'amount') {
    return (
      <div className="stack stack--tight">
        <div className={part.grey === true ? 'sheet__amount sheet__grey' : 'sheet__amount'}>
          <span>{part.label}</span>
          <span className="money">{part.amount}</span>
        </div>
        {part.words !== undefined && <p className="sheet__words">{part.words}</p>}
      </div>
    );
  }
  if (part.kind === 'text') {
    return <p className={part.grey === true ? 'sheet__grey' : undefined}>{part.text}</p>;
  }
  const cellClass = (index: number) => {
    const column = part.columns[index];
    if (column?.box === true) return 'box';
    return column?.right === true ? 'money' : undefined;
  };
  if (part.rows.length === 0 && (part.totals?.length ?? 0) === 0) {
    return <p>{part.empty ?? 'Nothing to show.'}</p>;
  }
  return (
    <table className={part.small === true ? 'sheet__table sheet__table--small' : 'sheet__table'}>
      {part.caption !== undefined && <caption className="sheet__caption">{part.caption}</caption>}
      <thead>
        <tr>
          {part.columns.map((column, index) => (
            <th key={index} scope="col" className={cellClass(index)}>
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {part.rows.map((row, at) =>
          isHeading(row) ? (
            <tr key={at} className="sheet__group">
              <th scope="colgroup" colSpan={part.columns.length}>
                {row.heading}
              </th>
            </tr>
          ) : (
            <tr key={at}>
              {row.map((cell, index) => (
                <td key={index} className={cellClass(index)}>
                  {cell}
                </td>
              ))}
            </tr>
          ),
        )}
        {part.subtotals?.map((row, at) => (
          <tr key={`s${at}`} className="subtotal">
            {row.map((cell, index) =>
              index === 0 ? (
                <th key={index} scope="row">
                  {cell}
                </th>
              ) : (
                <td key={index} className={cellClass(index)}>
                  {cell}
                </td>
              ),
            )}
          </tr>
        ))}
      </tbody>
      {(part.totals?.length ?? 0) > 0 && (
        <tfoot>
          {part.totals?.map((row, at) => (
            <tr key={at}>
              {row.map((cell, index) =>
                index === 0 ? (
                  <th key={index} scope="row">
                    {cell}
                  </th>
                ) : (
                  <td key={index} className={cellClass(index)}>
                    {cell}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tfoot>
      )}
    </table>
  );
}

export function PaperSheet({ paper }: { paper: Paper }) {
  return (
    <article
      className={paper.landscape === true ? 'sheet sheet--landscape' : 'sheet'}
      aria-label={paper.label}
    >
      <Letterhead school={paper.school} />
      <div className="sheet__title">
        <span>{paper.title}</span>
        <span className={paper.rightIsCode === true ? 'code' : undefined}>{paper.right}</span>
      </div>
      {paper.parts.map((part, index) => (
        <Part key={index} part={part} />
      ))}
      <p className="sheet__grey">{paper.printed}</p>
      {paper.voided != null && (
        <div className="sheet__void" aria-label={`Void: ${paper.voided}`}>
          VOID
        </div>
      )}
    </article>
  );
}
