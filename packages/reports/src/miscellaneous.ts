import { collectedAgainstTermByFeeItem, expectedByFeeItem, sumKobo } from '@divhelp/accounting';
import { MISCELLANEOUS } from '@divhelp/shared';
import type { ReportParams } from './catalogue.js';
import { noTerms } from './fees.js';
import { feeItemPriority, ledgerByStudent, loadStudents, loadTerms, pickTerm } from './facts.js';
import { big, text, textOrNull, type ReportSource } from './source.js';
import { countRows, type Cell, type ReportTable, type ReportView } from './view.js';

/**
 * docs/09 2.14 Miscellaneous (John, 10 Dec 2026): everything filed as Miscellaneous in one
 * term, as the Miscellaneous section of the menu shows it. The Miscellaneous fee charged to the
 * students signed up for it and what they paid against it; then the expenses and other income
 * in the Miscellaneous categories dated within the term. The three are found by their fixed ids
 * (packages/shared miscellaneous.ts), so a renamed one is still found.
 */
export async function miscellaneous(
  source: ReportSource,
  params: ReportParams,
): Promise<ReportView> {
  const terms = await loadTerms(source);
  const term = pickTerm(terms, params.termId);
  if (term === null) return noTerms('miscellaneous', 'Miscellaneous');
  const [lines, ledgers, priority, students, spent, received] = await Promise.all([
    source.all(
      `SELECT b.student_id, bl.fee_item_id, bl.line_kind, bl.amount_kobo
         FROM bill_lines bl JOIN bills b ON b.id = bl.bill_id
        WHERE b.term_id = ? AND bl.fee_item_id = ?
          AND NOT EXISTS (SELECT 1 FROM ledger_entries r
                           WHERE r.reverses_entry_id = bl.ledger_entry_id AND r.term_id = b.term_id)`,
      [term.id, MISCELLANEOUS.feeItemId],
    ),
    ledgerByStudent(source),
    feeItemPriority(source),
    loadStudents(source),
    source.all(
      `SELECT e.posted_on, e.payee, e.description, e.amount_kobo, a.name AS account
         FROM expenses e LEFT JOIN money_accounts a ON a.id = e.money_account_id
        WHERE e.category_id = ? AND e.posted_on >= ? AND e.posted_on <= ?
        ORDER BY e.posted_on, e.id`,
      [MISCELLANEOUS.expenseCategoryId, term.startsOn, term.windowTo],
    ),
    source.all(
      `SELECT i.posted_on, i.payer, i.description, i.amount_kobo, a.name AS account
         FROM other_income i LEFT JOIN money_accounts a ON a.id = i.money_account_id
        WHERE i.category_id = ? AND i.posted_on >= ? AND i.posted_on <= ?
        ORDER BY i.posted_on, i.id`,
      [MISCELLANEOUS.incomeCategoryId, term.startsOn, term.windowTo],
    ),
  ]);

  // The fee: one row per student charged it this term, by class then name.
  const studentIds = [...new Set(lines.map((line) => text(line.student_id)))];
  const collected = collectedAgainstTermByFeeItem({
    students: studentIds.map((id) => ledgers.get(id) ?? []),
    termId: term.id,
    termRank: new Map(terms.map((item, index) => [item.id, index])),
    feeItemPriority: priority,
  }).filter((row) => row.feeItemId === MISCELLANEOUS.feeItemId);
  const feeRows = studentIds
    .map((id, index) => {
      const charged =
        expectedByFeeItem(
          lines
            .filter((line) => text(line.student_id) === id)
            .map((line) => ({
              feeItemId: textOrNull(line.fee_item_id),
              lineKind: text(line.line_kind),
              amountKobo: big(line.amount_kobo),
            })),
        ).get(MISCELLANEOUS.feeItemId) ?? 0n;
      const paid = sumKobo(
        collected.filter((row) => row.studentIndex === index).map((row) => row.amountKobo),
      );
      return { student: students.get(id), charged, paid };
    })
    .sort(
      (a, b) =>
        (a.student?.levelOrder ?? 0) - (b.student?.levelOrder ?? 0) ||
        text(a.student?.className).localeCompare(text(b.student?.className)) ||
        text(a.student?.name).localeCompare(text(b.student?.name)),
    );
  const chargedTotal = sumKobo(feeRows.map((row) => row.charged));
  const paidTotal = sumKobo(feeRows.map((row) => row.paid));
  const spentTotal = sumKobo(spent.map((row) => big(row.amount_kobo)));
  const receivedTotal = sumKobo(received.map((row) => big(row.amount_kobo)));
  const moneyIn = paidTotal + receivedTotal;

  const entryRows = (rows: readonly Readonly<Record<string, unknown>>[], who: string): Cell[][] =>
    rows.map((row) => [
      text(row.posted_on).slice(0, 10),
      text(row[who]),
      text(row.description),
      text(row.account),
      big(row.amount_kobo),
    ]);
  const entryColumns = (who: string, account: string) =>
    [
      { label: 'Date', kind: 'date' },
      { label: who, kind: 'text' },
      { label: 'Description', kind: 'text' },
      { label: account, kind: 'text' },
      { label: 'Amount', kind: 'money' },
    ] as const;

  const tables: ReportTable[] = [
    {
      heading: 'In and out',
      columns: [
        { label: 'What', kind: 'text' },
        { label: 'Amount', kind: 'money' },
      ],
      rows: [
        ['Miscellaneous fee paid', paidTotal],
        ['Miscellaneous income', receivedTotal],
        ['Miscellaneous expenses', spentTotal],
      ],
      totals: [['Money in less money out', moneyIn - spentTotal]],
    },
    {
      heading: 'Miscellaneous fee',
      columns: [
        { label: 'Student', kind: 'text' },
        { label: 'Admission number', kind: 'code' },
        { label: 'Class', kind: 'text' },
        { label: 'Charged', kind: 'money' },
        { label: 'Paid', kind: 'money' },
        { label: 'Still owed', kind: 'money' },
      ],
      rows: feeRows.map((row) => [
        text(row.student?.name),
        text(row.student?.admissionNo),
        text(row.student?.className),
        row.charged,
        row.paid,
        row.charged - row.paid,
      ]),
      totals:
        feeRows.length === 0
          ? []
          : [['Total', null, null, chargedTotal, paidTotal, chargedTotal - paidTotal]],
      empty: `No student was charged the Miscellaneous fee in ${term.label}.`,
      note:
        feeRows.length === 0
          ? undefined
          : 'Paid counts what was paid against this term’s Miscellaneous charges, after the fees that come before it.',
    },
    {
      heading: 'Miscellaneous expenses',
      columns: entryColumns('Payee', 'Paid from'),
      rows: entryRows(spent, 'payee'),
      totals: spent.length === 0 ? [] : [['Total', null, null, null, spentTotal]],
      empty: `No Miscellaneous expenses in ${term.label}.`,
    },
    {
      heading: 'Miscellaneous income',
      columns: entryColumns('From', 'Received into'),
      rows: entryRows(received, 'payer'),
      totals: received.length === 0 ? [] : [['Total', null, null, null, receivedTotal]],
      empty: `No Miscellaneous income in ${term.label}.`,
    },
  ];
  return {
    report: 'miscellaneous',
    title: 'Miscellaneous',
    period: term.label,
    filters: [],
    tables,
    headlineKobo: moneyIn,
    // The summary's three lines are not records of their own.
    rowCount: countRows(tables.slice(1)),
  };
}
