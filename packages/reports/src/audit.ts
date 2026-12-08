import { addDays } from '@divhelp/accounting';
import type { ReportParams } from './catalogue.js';
import type { RunContext } from './fees.js';
import { text, type ReportSource } from './source.js';
import { countRows, type ReportTable, type ReportView } from './view.js';
import { lagosDate, lagosTime, rangeWords } from './words.js';

const ACTION_WORDS: Readonly<Record<string, string>> = {
  create: 'Created',
  approve: 'Approved',
  reject: 'Rejected',
  reverse: 'Reversed',
  update_setup: 'Changed setup',
  login: 'Signed in',
  export: 'Exported',
  view_private: 'Opened private details',
  edit: 'Edited',
};

/** At most this many rows, newest first, so a long range still opens on a phone. */
export const AUDIT_ROWS = 2000;

/** docs/09 2.13: who did what and when. On the server only (docs/06 §2). */
export async function auditLog(
  source: ReportSource,
  params: ReportParams,
  context: RunContext,
): Promise<ReportView> {
  const to = params.to ?? context.today;
  const from = params.from ?? addDays(to, -6);
  // Lagos is an hour ahead of UTC all year.
  const rows = await source.all(
    `SELECT a.created_at, a.action, a.entity_type, a.reason, u.full_name AS who, d.name AS pc
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.user_id
       LEFT JOIN devices d ON d.id = a.device_id
      WHERE a.created_at >= ? AND a.created_at < ?${params.userId === undefined ? '' : ' AND a.user_id = ?'}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT ${AUDIT_ROWS}`,
    [
      `${from}T00:00:00+01:00`,
      `${addDays(to, 1)}T00:00:00+01:00`,
      ...(params.userId === undefined ? [] : [params.userId]),
    ],
  );
  const tables: ReportTable[] = [
    {
      columns: [
        { label: 'Date', kind: 'date' },
        { label: 'Time', kind: 'time' },
        { label: 'Who', kind: 'text' },
        { label: 'PC', kind: 'text' },
        { label: 'What', kind: 'text' },
        { label: 'Record', kind: 'text' },
        { label: 'Reason', kind: 'text' },
      ],
      rows: rows.map((row) => [
        lagosDate(text(row.created_at)),
        lagosTime(text(row.created_at)),
        text(row.who) || 'The server',
        text(row.pc),
        ACTION_WORDS[text(row.action)] ?? text(row.action),
        text(row.entity_type).replace(/_/g, ' '),
        text(row.reason),
      ]),
      empty: `Nothing was recorded from ${rangeWords(from, to)}.`,
      note:
        rows.length === AUDIT_ROWS
          ? `The newest ${AUDIT_ROWS} entries are shown. Choose fewer days to see the rest.`
          : undefined,
    },
  ];
  return {
    report: 'audit-log',
    title: 'Audit log',
    period: rangeWords(from, to),
    filters: [],
    tables,
    headlineKobo: 0n,
    rowCount: countRows(tables),
  };
}
