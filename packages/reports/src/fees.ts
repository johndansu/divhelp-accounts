import {
  collectedAgainstOldBalance,
  collectedAgainstTermByFeeItem,
  collectedLines,
  collectionRateBp,
  debtSummary,
  discountsGiven,
  expectedByFeeItem,
  expectedFees,
  sumKobo,
  type LedgerEntry,
} from '@divhelp/accounting';
import type { ReportParams } from './catalogue.js';
import {
  feeItemPriority,
  ledgerByStudent,
  loadClasses,
  loadStudents,
  loadTerms,
  namesById,
  pickTerm,
  toEntry,
  ENTRY_COLUMNS,
} from './facts.js';
import { big, marks, text, textOrNull, type ReportSource } from './source.js';
import { countRows, type Cell, type ReportTable, type ReportView } from './view.js';
import { dayWords, lagosTime, METHOD_WORDS, rangeWords } from './words.js';

export interface RunContext {
  /** Today in Lagos. */
  readonly today: string;
}

const METHODS = ['cash', 'pos', 'bank_transfer'] as const;

/** docs/09 2.1, rules §15 "Daily collections, by accountant" (John, 8 Dec 2026). */
export async function dailyCollections(
  source: ReportSource,
  params: ReportParams,
  context: RunContext,
): Promise<ReportView> {
  const from = params.from ?? context.today;
  const to = params.to ?? from;
  const inPeriod = await source.all(
    `SELECT ${ENTRY_COLUMNS} FROM ledger_entries
      WHERE entry_type IN ('payment', 'reversal') AND posted_on >= ? AND posted_on <= ?
      ORDER BY id`,
    [from, to],
  );
  const originalIds = [
    ...new Set(
      inPeriod.map((row) => textOrNull(row.reverses_entry_id)).filter((id) => id !== null),
    ),
  ];
  const originals =
    originalIds.length === 0
      ? []
      : await source.all(
          `SELECT ${ENTRY_COLUMNS} FROM ledger_entries WHERE id IN (${marks(originalIds)})`,
          originalIds,
        );
  const rowsById = new Map([...originals, ...inPeriod].map((row) => [text(row.id), row]));
  const entries = [...rowsById.values()].map(toEntry);
  const lines = collectedLines(entries, from, to);

  const paymentIds = [...new Set(lines.map((line) => line.paymentEntryId))];
  const payments =
    paymentIds.length === 0
      ? []
      : await source.all(
          `SELECT p.ledger_entry_id, p.receipt_no, p.method, p.money_account_id, p.reference,
                  p.created_by, s.first_name, s.last_name, s.admission_no
             FROM payments p JOIN students s ON s.id = p.student_id
            WHERE p.ledger_entry_id IN (${marks(paymentIds)})`,
          paymentIds,
        );
  const paymentOf = new Map(payments.map((row) => [text(row.ledger_entry_id), row]));
  const users = await namesById(source, 'users');
  const accounts = await namesById(source, 'money_accounts');

  type Line = {
    accountantId: string;
    accountant: string;
    method: string;
    stamp: string;
    cells: Cell[];
    amountKobo: bigint;
  };
  const shown: Line[] = [];
  for (const line of lines) {
    const payment = paymentOf.get(line.paymentEntryId);
    const accountantId = text(payment?.created_by);
    const method = text(payment?.method);
    if (params.accountantId !== undefined && accountantId !== params.accountantId) continue;
    if (params.method !== undefined && method !== params.method) continue;
    const entryRow = rowsById.get(line.entryId);
    const isReversal = line.entryId !== line.paymentEntryId;
    shown.push({
      accountantId,
      accountant: users.get(accountantId) ?? 'Unknown',
      method,
      stamp: text(entryRow?.created_at),
      amountKobo: line.amountKobo,
      cells: [
        users.get(accountantId) ?? 'Unknown',
        from === to ? lagosTime(text(entryRow?.created_at)) : line.postedOn,
        isReversal ? `Reversal of ${text(payment?.receipt_no)}` : text(payment?.receipt_no),
        [payment?.first_name, payment?.last_name].map(text).filter(Boolean).join(' '),
        text(payment?.admission_no),
        METHOD_WORDS[method] ?? method,
        accounts.get(text(payment?.money_account_id)) ?? '',
        text(payment?.reference),
        line.amountKobo,
      ],
    });
  }
  shown.sort((a, b) => a.accountant.localeCompare(b.accountant) || a.stamp.localeCompare(b.stamp));

  const byPerson = new Map<string, Line[]>();
  for (const line of shown)
    byPerson.set(line.accountant, [...(byPerson.get(line.accountant) ?? []), line]);
  const methodTotals = (list: readonly Line[]) => [
    ...METHODS.map((method) =>
      sumKobo(list.filter((line) => line.method === method).map((line) => line.amountKobo)),
    ),
    sumKobo(list.map((line) => line.amountKobo)),
  ];
  const total = sumKobo(shown.map((line) => line.amountKobo));
  const tables: ReportTable[] = [
    {
      heading: 'By accountant',
      columns: [
        { label: 'Accountant', kind: 'text' },
        { label: 'Cash', kind: 'money' },
        { label: 'POS', kind: 'money' },
        { label: 'Transfer', kind: 'money' },
        { label: 'Total', kind: 'money' },
      ],
      rows: [...byPerson].map(([name, list]) => [name, ...methodTotals(list)]),
      totals: shown.length === 0 ? [] : [['Everyone', ...methodTotals(shown)]],
      empty: `No payments recorded ${from === to ? 'on' : 'from'} ${rangeWords(from, to)}.`,
    },
    {
      heading: 'Payments',
      columns: [
        { label: 'Accountant', kind: 'text' },
        { label: from === to ? 'Time' : 'Date', kind: from === to ? 'time' : 'date' },
        { label: 'Receipt', kind: 'code' },
        { label: 'Student', kind: 'text' },
        { label: 'Admission number', kind: 'code' },
        { label: 'Method', kind: 'text' },
        { label: 'Paid into', kind: 'text' },
        { label: 'Reference', kind: 'code' },
        { label: 'Amount', kind: 'money' },
      ],
      rows: shown.map((line) => line.cells),
      totals:
        shown.length === 0 ? [] : [['Total', null, null, null, null, null, null, null, total]],
      note: 'A reversal counts against the accountant who recorded the payment.',
    },
  ];
  return {
    report: 'daily-collections',
    title: 'Daily collections',
    period: rangeWords(from, to),
    filters: [
      params.accountantId === undefined
        ? 'Every accountant'
        : (users.get(params.accountantId) ?? ''),
      params.method === undefined ? 'Every method' : (METHOD_WORDS[params.method] ?? params.method),
    ],
    tables,
    headlineKobo: total < 0n ? -total : total,
    rowCount: countRows(tables),
  };
}

/** docs/09 2.2: expected, collected and outstanding for a term, by class or fee item. */
export async function termFees(source: ReportSource, params: ReportParams): Promise<ReportView> {
  const terms = await loadTerms(source);
  const term = pickTerm(terms, params.termId);
  const view = params.view ?? 'class';
  if (term === null) return noTerms('term-fees', 'Term fees');
  const [bills, lines, ledgers, priority, classes, feeItems] = await Promise.all([
    source.all(`SELECT id, student_id, class_id, net_kobo FROM bills WHERE term_id = ?`, [term.id]),
    source.all(
      // A line reversed in the bill's own term is off the bill (an optional item removed).
      `SELECT bl.fee_item_id, bl.line_kind, bl.amount_kobo, b.class_id
         FROM bill_lines bl JOIN bills b ON b.id = bl.bill_id
        WHERE b.term_id = ?
          AND NOT EXISTS (SELECT 1 FROM ledger_entries r
                           WHERE r.reverses_entry_id = bl.ledger_entry_id AND r.term_id = b.term_id)`,
      [term.id],
    ),
    ledgerByStudent(source),
    feeItemPriority(source),
    loadClasses(source),
    source.all(`SELECT id, name, priority FROM fee_items`),
  ]);
  const inClass = (classId: unknown) =>
    params.classId === undefined || text(classId) === params.classId;
  const billed = bills.filter((bill) => inClass(bill.class_id));
  const classOf = new Map(billed.map((bill) => [text(bill.student_id), text(bill.class_id)]));
  const studentIds = [...classOf.keys()];
  const termRank = new Map(terms.map((item, index) => [item.id, index]));
  const collected = collectedAgainstTermByFeeItem({
    students: studentIds.map((id) => ledgers.get(id) ?? []),
    termId: term.id,
    termRank,
    feeItemPriority: priority,
  });
  // Rules §15 "Old system balance": every student, or the class's billed students when a
  // class is chosen (a student who left owing can still pay it off).
  const oldBalanceLedgers =
    params.classId === undefined
      ? [...ledgers.values()]
      : studentIds.map((id) => ledgers.get(id) ?? []);
  const hasOldBalances = oldBalanceLedgers.some((entries) =>
    entries.some((entry) => entry.entryType === 'opening_balance'),
  );
  const expected = expectedFees(billed.map((bill) => ({ netKobo: big(bill.net_kobo) })));
  const collectedTotal = sumKobo(collected.map((row) => row.amountKobo));
  const row = (
    label: string,
    students: number | null,
    expectedKobo: bigint,
    collectedKobo: bigint,
  ): Cell[] => [
    label,
    ...(view === 'class' ? [students] : []),
    expectedKobo,
    collectedKobo,
    expectedKobo - collectedKobo,
    collectionRateBp(collectedKobo, expectedKobo),
  ];

  let rows: Cell[][];
  if (view === 'class') {
    rows = classes
      .filter((klass) => billed.some((bill) => text(bill.class_id) === klass.id))
      .map((klass) => {
        const ofClass = billed.filter((bill) => text(bill.class_id) === klass.id);
        return row(
          klass.name,
          ofClass.length,
          expectedFees(ofClass.map((bill) => ({ netKobo: big(bill.net_kobo) }))),
          sumKobo(
            collected
              .filter((item) => classOf.get(studentIds[item.studentIndex] as string) === klass.id)
              .map((item) => item.amountKobo),
          ),
        );
      });
  } else {
    const byItem = expectedByFeeItem(
      lines
        .filter((line) => inClass(line.class_id))
        .map((line) => ({
          feeItemId: textOrNull(line.fee_item_id),
          lineKind: text(line.line_kind),
          amountKobo: big(line.amount_kobo),
        })),
    );
    const names = new Map(feeItems.map((item) => [text(item.id), text(item.name)]));
    const ids = [...new Set([...byItem.keys(), ...collected.map((item) => item.feeItemId)])].sort(
      (a, b) =>
        (priority.get(a ?? '') ?? 999) - (priority.get(b ?? '') ?? 999) ||
        text(names.get(a ?? '')).localeCompare(text(names.get(b ?? ''))),
    );
    rows = ids.map((id) =>
      row(
        id === null ? 'Other charges' : (names.get(id) ?? 'Fee item'),
        null,
        byItem.get(id) ?? 0n,
        sumKobo(collected.filter((item) => item.feeItemId === id).map((item) => item.amountKobo)),
      ),
    );
  }
  const className = classes.find((klass) => klass.id === params.classId)?.name;
  const tables: ReportTable[] = [
    {
      columns: [
        { label: view === 'class' ? 'Class' : 'Fee item', kind: 'text' },
        ...(view === 'class' ? [{ label: 'Students', kind: 'count' as const }] : []),
        { label: 'Expected', kind: 'money' },
        { label: 'Collected', kind: 'money' },
        { label: 'Outstanding', kind: 'money' },
        { label: 'Collection rate', kind: 'percent' },
      ],
      rows,
      totals:
        rows.length === 0
          ? []
          : [row('Total', view === 'class' ? billed.length : null, expected, collectedTotal)],
      empty: `No bills for ${term.label} yet.`,
      note: 'Collected counts what was paid against this term’s charges, worked out from entries up to the end of the term. Brought forward is not part of expected.',
    },
    ...(hasOldBalances
      ? [
          {
            heading: 'Old system balance',
            columns: [
              { label: 'What', kind: 'text' as const },
              { label: 'Collected', kind: 'money' as const },
            ],
            rows: [
              [
                'Paid towards balances owed in the old system',
                collectedAgainstOldBalance({
                  students: oldBalanceLedgers,
                  termId: term.id,
                  termRank,
                  feeItemPriority: priority,
                }),
              ],
            ],
            note: 'Money that came in this term and paid off what students owed when the app started. It is not part of this term’s fees, so it is not in Collected above.',
          },
        ]
      : []),
  ];
  return {
    report: 'term-fees',
    title: 'Term fees',
    period: term.label,
    filters: [view === 'class' ? 'By class' : 'By fee item', className ?? 'Every class'],
    tables,
    headlineKobo: expected,
    rowCount: countRows(tables),
  };
}

function balancesAsOf(ledgers: Map<string, LedgerEntry[]>, asOf: string): Map<string, bigint> {
  return new Map(
    [...ledgers].map(([id, entries]) => [
      id,
      sumKobo(entries.filter((entry) => entry.postedOn <= asOf).map((entry) => entry.amountKobo)),
    ]),
  );
}

/** docs/09 2.3: every student who owes on the date, largest first. */
export async function debtors(
  source: ReportSource,
  params: ReportParams,
  context: RunContext,
): Promise<ReportView> {
  const asOf = params.asOf ?? context.today;
  const [ledgers, students] = await Promise.all([ledgerByStudent(source), loadStudents(source)]);
  const balances = balancesAsOf(ledgers, asOf);
  const summary = debtSummary([...balances.values()]);
  const owing = [...balances]
    .filter(([, balance]) => balance > 0n)
    .filter(([id]) => params.classId === undefined || students.get(id)?.classId === params.classId)
    .sort((a, b) => (a[1] === b[1] ? 0 : a[1] > b[1] ? -1 : 1));
  const shownTotal = sumKobo(owing.map(([, balance]) => balance));
  const tables: ReportTable[] = [
    {
      columns: [
        { label: 'Student', kind: 'text' },
        { label: 'Admission number', kind: 'code' },
        { label: 'Class', kind: 'text' },
        { label: 'Parent or guardian', kind: 'text' },
        { label: 'Phone', kind: 'code' },
        { label: 'Owes', kind: 'money' },
      ],
      rows: owing.map(([id, balance]) => {
        const student = students.get(id);
        return [
          student?.name ?? '',
          student?.admissionNo ?? '',
          student?.className ?? '',
          student?.guardian ?? '',
          student?.phone ?? '',
          balance,
        ];
      }),
      totals:
        owing.length === 0
          ? []
          : [
              [
                `Total, ${owing.length} ${owing.length === 1 ? 'student' : 'students'}`,
                null,
                null,
                null,
                null,
                shownTotal,
              ],
            ],
      empty: `Nobody owed anything on ${dayWords(asOf)}.`,
    },
  ];
  return {
    report: 'debtors',
    title: 'Debtors',
    period: `As of ${dayWords(asOf)}`,
    filters: [
      params.classId === undefined
        ? 'Every class'
        : ([...students.values()].find((s) => s.classId === params.classId)?.className ?? ''),
    ],
    tables,
    headlineKobo: params.classId === undefined ? summary.totalOwedKobo : shownTotal,
    rowCount: countRows(tables),
  };
}

/** docs/09 2.4, rules §15 "Discounts given", by discount type. */
export async function discounts(source: ReportSource, params: ReportParams): Promise<ReportView> {
  const terms = await loadTerms(source);
  const term = pickTerm(terms, params.termId);
  if (term === null) return noTerms('discounts', 'Discounts given');
  const from = term.startsOn;
  const to = term.windowTo;
  const rows = await source.all(
    `SELECT e.id, e.student_id, e.term_id, e.entry_type, e.amount_kobo, e.posted_on, e.fee_item_id,
            e.reverses_entry_id, bl.discount_type_id
       FROM ledger_entries e LEFT JOIN bill_lines bl ON bl.ledger_entry_id = e.id
      WHERE (e.entry_type = 'discount' AND e.posted_on >= ? AND e.posted_on <= ?)
         OR (e.entry_type = 'reversal' AND e.posted_on >= ? AND e.posted_on <= ?)`,
    [from, to, from, to],
  );
  const originalIds = rows
    .map((row) => textOrNull(row.reverses_entry_id))
    .filter((id) => id !== null);
  const originals =
    originalIds.length === 0
      ? []
      : await source.all(
          `SELECT e.id, e.student_id, e.term_id, e.entry_type, e.amount_kobo, e.posted_on, e.fee_item_id,
                  e.reverses_entry_id, bl.discount_type_id
             FROM ledger_entries e LEFT JOIN bill_lines bl ON bl.ledger_entry_id = e.id
            WHERE e.id IN (${marks(originalIds)})`,
          originalIds,
        );
  const all = new Map([...originals, ...rows].map((row) => [text(row.id), row]));
  const entries: LedgerEntry[] = [...all.values()].map((row) => ({
    ...toEntry(row),
    discountTypeId: textOrNull(row.discount_type_id) ?? 'none',
  }));
  const totals = discountsGiven(entries, from, to);
  const [students, types, items] = await Promise.all([
    loadStudents(source),
    namesById(source, 'discount_types'),
    namesById(source, 'fee_items'),
  ]);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const lines = entries
    .filter((entry) => entry.postedOn >= from && entry.postedOn <= to)
    .flatMap((entry) => {
      if (entry.entryType === 'discount')
        return [{ entry, typed: entry, amountKobo: -entry.amountKobo, reversal: false }];
      const original = byId.get(entry.reversesEntryId ?? '');
      return original?.entryType === 'discount'
        ? [{ entry, typed: original, amountKobo: -entry.amountKobo, reversal: true }]
        : [];
    });
  const studentOf = new Map([...all.values()].map((row) => [text(row.id), text(row.student_id)]));
  const typeName = (id: string | null | undefined) =>
    id === 'none' ? 'Other' : (types.get(id ?? '') ?? 'Other');
  const tables: ReportTable[] = [
    {
      heading: 'By discount type',
      columns: [
        { label: 'Discount type', kind: 'text' },
        { label: 'Given', kind: 'money' },
      ],
      rows: [...totals]
        .map(([id, amount]) => [typeName(id), amount])
        .sort((a, b) => text(a[0]).localeCompare(text(b[0]))),
      totals: totals.size === 0 ? [] : [['Total', sumKobo(totals.values())]],
      empty: `No discounts in ${term.label}.`,
    },
    {
      heading: 'Each discount',
      columns: [
        { label: 'Discount type', kind: 'text' },
        { label: 'Class', kind: 'text' },
        { label: 'Student', kind: 'text' },
        { label: 'Fee item', kind: 'text' },
        { label: 'Date', kind: 'date' },
        { label: 'Amount', kind: 'money' },
      ],
      rows: lines
        .map(({ entry, typed, amountKobo, reversal }) => {
          const student = students.get(studentOf.get(entry.id) ?? '');
          return [
            typeName(typed.discountTypeId),
            student?.className ?? '',
            `${student?.name ?? ''}${reversal ? ' (reversed)' : ''}`,
            items.get(typed.feeItemId ?? '') ?? 'Whole bill',
            entry.postedOn,
            amountKobo,
          ] as Cell[];
        })
        .sort(
          (a, b) =>
            text(a[0]).localeCompare(text(b[0])) ||
            text(a[1]).localeCompare(text(b[1])) ||
            text(a[2]).localeCompare(text(b[2])),
        ),
    },
  ];
  const total = sumKobo(totals.values());
  return {
    report: 'discounts',
    title: 'Discounts given',
    period: term.label,
    filters: [],
    tables,
    headlineKobo: total < 0n ? -total : total,
    rowCount: countRows(tables),
  };
}

/** docs/09 2.5, rules §15 "Total credit held". */
export async function credit(
  source: ReportSource,
  params: ReportParams,
  context: RunContext,
): Promise<ReportView> {
  const asOf = params.asOf ?? context.today;
  const [ledgers, students] = await Promise.all([ledgerByStudent(source), loadStudents(source)]);
  const balances = balancesAsOf(ledgers, asOf);
  const summary = debtSummary([...balances.values()]);
  const holding = [...balances]
    .filter(([, balance]) => balance < 0n)
    .sort((a, b) => (a[1] === b[1] ? 0 : a[1] < b[1] ? -1 : 1));
  const lastPaid = (id: string) =>
    (ledgers.get(id) ?? [])
      .filter((entry) => entry.entryType === 'payment' && entry.postedOn <= asOf)
      .map((entry) => entry.postedOn)
      .sort()
      .at(-1) ?? null;
  const tables: ReportTable[] = [
    {
      columns: [
        { label: 'Student', kind: 'text' },
        { label: 'Class', kind: 'text' },
        { label: 'Parent or guardian', kind: 'text' },
        { label: 'Phone', kind: 'code' },
        { label: 'Last payment', kind: 'date' },
        { label: 'Credit', kind: 'money' },
      ],
      rows: holding.map(([id, balance]) => {
        const student = students.get(id);
        return [
          student?.name ?? '',
          student?.className ?? '',
          student?.guardian ?? '',
          student?.phone ?? '',
          lastPaid(id),
          -balance,
        ];
      }),
      totals:
        holding.length === 0
          ? []
          : [
              [
                `Total, ${summary.creditCount} ${summary.creditCount === 1 ? 'student' : 'students'}`,
                null,
                null,
                null,
                null,
                summary.totalCreditKobo,
              ],
            ],
      empty: `No student held credit on ${dayWords(asOf)}.`,
    },
  ];
  return {
    report: 'credit',
    title: 'Credit held',
    period: `As of ${dayWords(asOf)}`,
    filters: [],
    tables,
    headlineKobo: summary.totalCreditKobo,
    rowCount: countRows(tables),
  };
}

export function noTerms(report: ReportView['report'], title: string): ReportView {
  return {
    report,
    title,
    period: 'No terms yet',
    filters: [],
    tables: [{ columns: [], rows: [], empty: 'Add a session and its terms in Setup first.' }],
    headlineKobo: 0n,
    rowCount: 0,
  };
}
