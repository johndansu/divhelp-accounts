import { REPORTS, runReport, type ReportParams, type ReportView } from '@divhelp/reports';
import { MISCELLANEOUS } from '@divhelp/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LocalDb } from './db.js';
import { localReportSource } from './reports.js';
import { insertRow } from './schema.js';
import { memoryDb } from './test-support.js';

// Step 14 on the office PC: every report runs on the PC's own copy (docs/09 §1), and a
// closed term's reports do not move when a payment from it is reversed later; the
// adjustment shows in the period it was posted (prompt 14, docs/11 F5 and R4).

let db: LocalDb;
const id = (n: number) => `0190a000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const N = 100n;
const FIRST = id(2);
const SECOND = id(3);
const PAYMENT = id(40);

beforeEach(async () => {
  db = await memoryDb();
  await db.batch([
    insertRow('users', { id: id(1), full_name: 'Ada Obi', role: 'accountant', is_active: 1 }),
    insertRow('academic_sessions', { id: id(9), name: '2026/2027' }),
    insertRow('terms', {
      id: FIRST,
      session_id: id(9),
      name: 'first',
      status: 'closed',
      starts_on: '2026-09-07',
    }),
    insertRow('terms', {
      id: SECOND,
      session_id: id(9),
      name: 'second',
      status: 'open',
      starts_on: '2027-01-05',
    }),
    insertRow('classes', { id: id(10), name: 'Grade 3', level_order: 5 }),
    insertRow('fee_items', { id: id(11), name: 'Tuition', priority: 1 }),
    insertRow('money_accounts', {
      id: id(12),
      name: 'Cash box',
      kind: 'cash',
      opening_balance_kobo: '0',
      opening_on: '2026-09-01',
    }),
    insertRow('students', {
      id: id(20),
      first_name: 'Bayo',
      last_name: 'Ade',
      admission_no: 'DHS/2026/0001',
      class_id: id(10),
      status: 'active',
    }),
    insertRow('bills', {
      id: id(30),
      student_id: id(20),
      term_id: FIRST,
      class_id: id(10),
      net_kobo: (100_000n * N).toString(),
      brought_forward_kobo: '0',
    }),
    insertRow('bill_lines', {
      id: id(31),
      bill_id: id(30),
      fee_item_id: id(11),
      line_kind: 'charge',
      amount_kobo: (100_000n * N).toString(),
    }),
    insertRow('ledger_entries', {
      id: id(32),
      student_id: id(20),
      term_id: FIRST,
      entry_type: 'charge',
      amount_kobo: (100_000n * N).toString(),
      posted_on: '2026-09-07',
      fee_item_id: id(11),
    }),
    insertRow('ledger_entries', {
      id: PAYMENT,
      student_id: id(20),
      term_id: FIRST,
      entry_type: 'payment',
      amount_kobo: (-50_000n * N).toString(),
      posted_on: '2026-09-20',
      created_by: id(1),
      created_at: '2026-09-20T09:30:00.000Z',
    }),
    insertRow('payments', {
      id: id(41),
      student_id: id(20),
      ledger_entry_id: PAYMENT,
      amount_kobo: (50_000n * N).toString(),
      posted_on: '2026-09-20',
      method: 'cash',
      money_account_id: id(12),
      receipt_no: 'A-000001',
      created_by: id(1),
    }),
    insertRow('cash_movements', {
      id: id(42),
      money_account_id: id(12),
      direction: 'in',
      amount_kobo: (50_000n * N).toString(),
      posted_on: '2026-09-20',
      source_type: 'payment',
    }),
  ]);
});

const run = (params: ReportParams, today = '2027-01-20') =>
  runReport(localReportSource(db), params, { today, role: 'admin', onServer: false });

function cell(view: ReportView, table: number, label: string, column: string): bigint {
  const shown = view.tables[table]!;
  const row = [...shown.rows, ...(shown.totals ?? [])].find((cells) =>
    String(cells[0]).startsWith(label),
  );
  return row![shown.columns.findIndex((item) => item.label === column)] as bigint;
}

async function reverseInSecondTerm() {
  await db.batch([
    insertRow('ledger_entries', {
      id: id(50),
      student_id: id(20),
      term_id: SECOND,
      entry_type: 'reversal',
      amount_kobo: (50_000n * N).toString(),
      posted_on: '2027-01-15',
      reverses_entry_id: PAYMENT,
      created_by: id(1),
      created_at: '2027-01-15T10:00:00.000Z',
    }),
    insertRow('cash_movements', {
      id: id(51),
      money_account_id: id(12),
      direction: 'out',
      amount_kobo: (50_000n * N).toString(),
      posted_on: '2027-01-15',
      source_type: 'payment',
      reverses_movement_id: id(42),
    }),
  ]);
}

describe('a closed term does not change after a prior-term adjustment', () => {
  it('First Term’s fees report stays the same; the reversal shows in January', async () => {
    const before = await run({ report: 'term-fees', termId: FIRST });
    expect(cell(before, 0, 'Total', 'Collected')).toBe(50_000n * N);
    const firstTermIe = await run({ report: 'income-expenditure', termId: FIRST });

    await reverseInSecondTerm();

    const after = await run({ report: 'term-fees', termId: FIRST });
    expect(after.tables).toEqual(before.tables);
    expect(await run({ report: 'income-expenditure', termId: FIRST })).toEqual(firstTermIe);

    const january = await run({
      report: 'daily-collections',
      from: '2027-01-15',
      to: '2027-01-15',
    });
    expect(cell(january, 0, 'Everyone', 'Cash')).toBe(-50_000n * N);
    expect(january.tables[1]!.rows[0]![2]).toBe('Reversal of A-000001');
    const secondTermIe = await run({ report: 'income-expenditure', termId: SECOND });
    expect(cell(secondTermIe, 0, 'Fees collected', 'Term')).toBe(-50_000n * N);
  });
});

describe('every report opens on the office PC’s own copy', () => {
  it('runs each one, and refuses the audit log, which is kept on the server', async () => {
    for (const report of REPORTS) {
      if (report.serverOnly) {
        await expect(run({ report: report.id })).rejects.toThrow(/kept on the server/);
        continue;
      }
      const view = await run({ report: report.id });
      expect(view.title, report.id).toBe(report.title);
      expect(view.tables.length, report.id).toBeGreaterThan(0);
    }
  });

  it('debtors on the PC: Bayo owes the rest of his bill', async () => {
    const view = await run({ report: 'debtors', asOf: '2026-12-01' });
    expect(view.headlineKobo).toBe(50_000n * N);
    expect(view.tables[0]!.rows[0]![0]).toBe('Bayo Ade');
  });
});

describe('Miscellaneous (docs/09 2.14, John, 10 Dec 2026)', () => {
  const misc = (n: number, row: Record<string, string | number>) => ({ id: id(n), ...row });

  beforeEach(async () => {
    await db.batch([
      insertRow('fee_items', {
        id: MISCELLANEOUS.feeItemId,
        name: 'Miscellaneous',
        kind: 'optional',
        priority: 5,
      }),
      insertRow('expense_categories', {
        id: MISCELLANEOUS.expenseCategoryId,
        name: 'Miscellaneous',
      }),
      insertRow('expense_categories', { id: id(60), name: 'Diesel' }),
      insertRow('income_categories', { id: MISCELLANEOUS.incomeCategoryId, name: 'Miscellaneous' }),
      // Bayo signed up for it: ₦5,000 on his First Term bill, paid after tuition (rules §6).
      insertRow('bill_lines', {
        id: id(61),
        bill_id: id(30),
        fee_item_id: MISCELLANEOUS.feeItemId,
        line_kind: 'charge',
        amount_kobo: (5_000n * N).toString(),
      }),
      insertRow('ledger_entries', {
        id: id(62),
        student_id: id(20),
        term_id: FIRST,
        entry_type: 'charge',
        amount_kobo: (5_000n * N).toString(),
        posted_on: '2026-09-07',
        fee_item_id: MISCELLANEOUS.feeItemId,
      }),
      // ₦52,000 more: ₦50,000 finishes tuition, ₦2,000 goes to Miscellaneous.
      insertRow('ledger_entries', {
        id: id(63),
        student_id: id(20),
        term_id: FIRST,
        entry_type: 'payment',
        amount_kobo: (-52_000n * N).toString(),
        posted_on: '2026-10-05',
      }),
      ...[
        misc(64, {
          category_id: MISCELLANEOUS.expenseCategoryId,
          posted_on: '2026-10-01',
          amount_kobo: (3_500n * N).toString(),
          payee: 'Mama Tola',
          description: 'Sports day drinks',
        }),
        // Not Miscellaneous, and Miscellaneous but in Second Term: neither is in First Term's.
        misc(65, {
          category_id: id(60),
          posted_on: '2026-10-02',
          amount_kobo: (9_000n * N).toString(),
          payee: 'Total',
          description: 'Diesel',
        }),
        misc(66, {
          category_id: MISCELLANEOUS.expenseCategoryId,
          posted_on: '2027-01-10',
          amount_kobo: (700n * N).toString(),
          payee: 'Shop',
          description: 'Chalk',
        }),
      ].map((row) => insertRow('expenses', { ...row, money_account_id: id(12) })),
      insertRow(
        'other_income',
        misc(67, {
          category_id: MISCELLANEOUS.incomeCategoryId,
          posted_on: '2026-11-01',
          amount_kobo: (1_000n * N).toString(),
          payer: 'PTA',
          description: 'Raffle',
          money_account_id: id(12),
        }),
      ),
    ]);
  });

  it('puts the fee, the expenses and the income of one term in one view', async () => {
    const view = await run({ report: 'miscellaneous', termId: FIRST });
    expect(view.period).toBe('First Term 2026/2027');
    expect(view.tables.map((table) => table.heading)).toEqual([
      'In and out',
      'Miscellaneous fee',
      'Miscellaneous expenses',
      'Miscellaneous income',
    ]);
    expect(cell(view, 0, 'Miscellaneous fee paid', 'Amount')).toBe(2_000n * N);
    expect(cell(view, 0, 'Miscellaneous income', 'Amount')).toBe(1_000n * N);
    expect(cell(view, 0, 'Miscellaneous expenses', 'Amount')).toBe(3_500n * N);
    expect(cell(view, 0, 'Money in less money out', 'Amount')).toBe(-500n * N);
    expect(view.tables[1]!.rows).toEqual([
      ['Bayo Ade', 'DHS/2026/0001', 'Grade 3', 5_000n * N, 2_000n * N, 3_000n * N],
    ]);
    expect(view.tables[2]!.rows).toEqual([
      ['2026-10-01', 'Mama Tola', 'Sports day drinks', 'Cash box', 3_500n * N],
    ]);
    expect(view.tables[3]!.rows).toEqual([['2026-11-01', 'PTA', 'Raffle', 'Cash box', 1_000n * N]]);
    expect(view.headlineKobo).toBe(3_000n * N);
  });

  it('finds them by their ids, so a renamed one is still there', async () => {
    await db.batch([
      {
        sql: `UPDATE expense_categories SET name = 'Sundries' WHERE id = ?`,
        params: [MISCELLANEOUS.expenseCategoryId],
      },
    ]);
    const view = await run({ report: 'miscellaneous', termId: FIRST });
    expect(cell(view, 0, 'Miscellaneous expenses', 'Amount')).toBe(3_500n * N);
  });

  it('says so when a term has none', async () => {
    const view = await run({ report: 'miscellaneous', termId: SECOND });
    expect(view.tables[1]!.rows).toEqual([]);
    expect(view.tables[1]!.empty).toBe(
      'No student was charged the Miscellaneous fee in Second Term 2026/2027.',
    );
    expect(cell(view, 0, 'Miscellaneous expenses', 'Amount')).toBe(700n * N);
  });
});
