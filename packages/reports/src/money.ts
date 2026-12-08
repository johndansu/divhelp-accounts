import {
  accountBalance,
  addDays,
  incomeAndExpenditure as incomeAndExpenditureFigures,
  monthBounds,
  monthSalaries,
  monthSpending,
  moneyInOut,
  sumKobo,
  type CashMovement,
  type MovementSource,
  type PayrollStatus,
} from '@divhelp/accounting';
import type { ReportParams } from './catalogue.js';
import type { RunContext } from './fees.js';
import { noTerms } from './fees.js';
import { loadTerms, pickTerm } from './facts.js';
import { big, text, textOrNull, type ReportSource } from './source.js';
import { countRows, type Cell, type ReportTable, type ReportView } from './view.js';
import { lagosDate, monthWords, rangeWords, shortMonthWords } from './words.js';

const RUN_WORDS: Readonly<Record<PayrollStatus, string>> = {
  draft: 'Draft',
  submitted: 'Waiting for the Proprietor',
  approved: 'Approved',
  paid: 'Paid',
};

const thisMonth = (context: RunContext) => context.today.slice(0, 7);

/** docs/09 2.6, rules §15 "Salaries (month)": a month's payslips, never private details. */
export async function payroll(
  source: ReportSource,
  params: ReportParams,
  context: RunContext,
): Promise<ReportView> {
  const month = params.month ?? thisMonth(context);
  const [run] = await source.all(`SELECT id, status FROM payroll_runs WHERE month = ?`, [
    `${month}-01`,
  ]);
  const status = run === undefined ? null : (text(run.status) as PayrollStatus);
  const slips =
    run === undefined
      ? []
      : await source.all(
          `SELECT p.id, p.gross_kobo, p.total_deductions_kobo, p.net_kobo, s.staff_no, s.full_name, s.role_title
             FROM payslips p JOIN staff s ON s.id = p.staff_id
            WHERE p.payroll_run_id = ? ORDER BY s.full_name`,
          [text(run.id)],
        );
  const figure = monthSalaries(
    status === null ? null : { status },
    slips.map((slip) => big(slip.gross_kobo)),
  );
  const shown = figure.grossKobo === null ? [] : slips;
  const lines =
    shown.length === 0
      ? []
      : await source.all(
          `SELECT pl.payslip_id, pl.description, pl.amount_kobo, pc.kind
             FROM payslip_lines pl JOIN payslips p ON p.id = pl.payslip_id
             LEFT JOIN pay_components pc ON pc.id = pl.pay_component_id
            WHERE p.payroll_run_id = ?`,
          [text(run?.id)],
        );
  const deductionLines = lines.filter((line) => text(line.kind) === 'deduction');
  const deductionNames = [...new Set(deductionLines.map((line) => text(line.description)))].sort();
  const deductionOf = (slipId: string, name: string) =>
    sumKobo(
      deductionLines
        .filter((line) => text(line.payslip_id) === slipId && text(line.description) === name)
        .map((line) => big(line.amount_kobo)),
    );
  const rows: Cell[][] = shown.map((slip) => [
    text(slip.staff_no),
    text(slip.full_name),
    text(slip.role_title),
    big(slip.gross_kobo),
    ...deductionNames.map((name) => deductionOf(text(slip.id), name)),
    big(slip.total_deductions_kobo),
    big(slip.net_kobo),
  ]);
  const column = (index: number) => sumKobo(rows.map((row) => row[index] as bigint));
  const tables: ReportTable[] = [
    {
      columns: [
        { label: 'Staff number', kind: 'code' },
        { label: 'Name', kind: 'text' },
        { label: 'Role', kind: 'text' },
        { label: 'Gross pay', kind: 'money' },
        ...deductionNames.map((name) => ({ label: name, kind: 'money' as const })),
        { label: 'Total deductions', kind: 'money' },
        { label: 'Net pay', kind: 'money' },
      ],
      rows,
      totals:
        rows.length === 0
          ? []
          : [
              [
                'Total',
                null,
                `${rows.length} ${rows.length === 1 ? 'payslip' : 'payslips'}`,
                ...rows[0]!.slice(3).map((_, index) => column(index + 3)),
              ],
            ],
      empty:
        status === null
          ? `${monthWords(month)} has not been started.`
          : 'No figures yet: payslips are stored once the month is submitted.',
      note: 'Bank details, pension PINs and tax IDs are never on this report.',
    },
  ];
  return {
    report: 'payroll',
    title: 'Payroll summary',
    period: monthWords(month),
    filters: [status === null ? 'Not started' : RUN_WORDS[status]],
    tables,
    headlineKobo: figure.grossKobo ?? 0n,
    rowCount: countRows(tables),
  };
}

function daysPeriod(params: ReportParams, context: RunContext): { from: string; to: string } {
  const { first, last } = monthBounds(thisMonth(context));
  return { from: params.from ?? first, to: params.to ?? last };
}

/** docs/09 2.7: running costs by category, then assets bought, then all expenses. */
export async function expenses(
  source: ReportSource,
  params: ReportParams,
  context: RunContext,
): Promise<ReportView> {
  const { from, to } = daysPeriod(params, context);
  const rows = await source.all(
    `SELECT e.posted_on, e.payee, e.description, e.amount_kobo, e.asset_id, e.category_id,
            c.name AS category, a.name AS account, u.full_name AS recorded_by
       FROM expenses e
       JOIN expense_categories c ON c.id = e.category_id
       LEFT JOIN money_accounts a ON a.id = e.money_account_id
       LEFT JOIN users u ON u.id = e.created_by
      WHERE e.posted_on >= ? AND e.posted_on <= ?
      ORDER BY c.name, e.posted_on`,
    [from, to],
  );
  const chosen = rows.filter(
    (row) => params.categoryId === undefined || text(row.category_id) === params.categoryId,
  );
  const inputs = chosen.map((row) => ({
    amountKobo: big(row.amount_kobo),
    postedOn: text(row.posted_on).slice(0, 10),
    assetId: textOrNull(row.asset_id),
  }));
  const figures = monthSpending(inputs, from, to);
  const categories = [...new Set(chosen.map((row) => text(row.category)))];
  const tables: ReportTable[] = [
    {
      heading: 'By category',
      columns: [
        { label: 'Category', kind: 'text' },
        { label: 'Payments', kind: 'count' },
        { label: 'Amount', kind: 'money' },
      ],
      rows: categories.map((name) => {
        const list = chosen.filter((row) => text(row.category) === name);
        return [
          list.some((row) => textOrNull(row.asset_id) !== null) ? `${name} (assets bought)` : name,
          list.length,
          sumKobo(list.map((row) => big(row.amount_kobo))),
        ];
      }),
      totals:
        chosen.length === 0
          ? []
          : [
              ['Running costs', null, figures.runningCostsKobo],
              ['Assets bought through Expenses', null, figures.assetPurchasesKobo],
              ['All expenses', chosen.length, figures.totalKobo],
            ],
      empty: `No expenses from ${rangeWords(from, to)}.`,
      note: 'Running costs leave out assets bought. All expenses is the figure on the Proprietor’s phone.',
    },
    {
      heading: 'Each expense',
      columns: [
        { label: 'Date', kind: 'date' },
        { label: 'Category', kind: 'text' },
        { label: 'Payee', kind: 'text' },
        { label: 'Description', kind: 'text' },
        { label: 'Paid from', kind: 'text' },
        { label: 'Recorded by', kind: 'text' },
        { label: 'Amount', kind: 'money' },
      ],
      rows: chosen.map((row) => [
        text(row.posted_on).slice(0, 10),
        text(row.category),
        text(row.payee),
        text(row.description),
        text(row.account),
        text(row.recorded_by),
        big(row.amount_kobo),
      ]),
    },
  ];
  const categoryName = rows.find((row) => text(row.category_id) === params.categoryId);
  return {
    report: 'expenses',
    title: 'Expenses by category',
    period: rangeWords(from, to),
    filters: [params.categoryId === undefined ? 'Every category' : text(categoryName?.category)],
    tables,
    headlineKobo: figures.totalKobo,
    rowCount: countRows(tables),
  };
}

/** docs/09 2.8: other income by category. */
export async function otherIncome(
  source: ReportSource,
  params: ReportParams,
  context: RunContext,
): Promise<ReportView> {
  const { from, to } = daysPeriod(params, context);
  const rows = await source.all(
    `SELECT i.posted_on, i.payer, i.description, i.amount_kobo, c.name AS category, a.name AS account
       FROM other_income i
       JOIN income_categories c ON c.id = i.category_id
       LEFT JOIN money_accounts a ON a.id = i.money_account_id
      WHERE i.posted_on >= ? AND i.posted_on <= ?
      ORDER BY c.name, i.posted_on`,
    [from, to],
  );
  const total = sumKobo(rows.map((row) => big(row.amount_kobo)));
  const categories = [...new Set(rows.map((row) => text(row.category)))];
  const tables: ReportTable[] = [
    {
      heading: 'By category',
      columns: [
        { label: 'Category', kind: 'text' },
        { label: 'Amount', kind: 'money' },
      ],
      rows: categories.map((name) => [
        name,
        sumKobo(
          rows.filter((row) => text(row.category) === name).map((row) => big(row.amount_kobo)),
        ),
      ]),
      totals: rows.length === 0 ? [] : [['Total', total]],
      empty: `No other income from ${rangeWords(from, to)}.`,
    },
    {
      heading: 'Each entry',
      columns: [
        { label: 'Date', kind: 'date' },
        { label: 'Category', kind: 'text' },
        { label: 'From', kind: 'text' },
        { label: 'Description', kind: 'text' },
        { label: 'Received into', kind: 'text' },
        { label: 'Amount', kind: 'money' },
      ],
      rows: rows.map((row) => [
        text(row.posted_on).slice(0, 10),
        text(row.category),
        text(row.payer),
        text(row.description),
        text(row.account),
        big(row.amount_kobo),
      ]),
    },
  ];
  return {
    report: 'other-income',
    title: 'Other income',
    period: rangeWords(from, to),
    filters: [],
    tables,
    headlineKobo: total,
    rowCount: countRows(tables),
  };
}

const toMovement = (row: Readonly<Record<string, unknown>>): CashMovement => ({
  moneyAccountId: text(row.money_account_id),
  direction: text(row.direction) as CashMovement['direction'],
  amountKobo: big(row.amount_kobo),
  postedOn: text(row.posted_on).slice(0, 10),
  sourceType: text(row.source_type) as MovementSource,
  transferId: textOrNull(row.transfer_id),
});

/** docs/09 2.9, rules §10: each account's month, and the reconciliation history. */
export async function bankCash(
  source: ReportSource,
  params: ReportParams,
  context: RunContext,
): Promise<ReportView> {
  const month = params.month ?? thisMonth(context);
  const { first, last } = monthBounds(month);
  const [accounts, movementRows, reconciliations] = await Promise.all([
    source.all(
      `SELECT id, name, kind, opening_balance_kobo, opening_on FROM money_accounts ORDER BY kind, name`,
    ),
    source.all(
      `SELECT money_account_id, direction, amount_kobo, posted_on, source_type, transfer_id
         FROM cash_movements WHERE posted_on <= ?`,
      [last],
    ),
    source.all(
      `SELECT r.month, r.statement_balance_kobo, r.app_balance_kobo, r.difference_kobo, r.note,
              r.locked_at, a.name AS account, u.full_name AS saved_by
         FROM reconciliations r
         JOIN money_accounts a ON a.id = r.money_account_id
         LEFT JOIN users u ON u.id = r.created_by
        ORDER BY r.month DESC, a.name`,
    ),
  ]);
  const movements = movementRows.map(toMovement);
  const open = accounts.filter((account) => text(account.opening_on).slice(0, 10) <= last);
  const lines = open.map((account) => {
    const id = text(account.id);
    const own = movements.filter((movement) => movement.moneyAccountId === id);
    const input = {
      openingKobo: big(account.opening_balance_kobo),
      openingOn: text(account.opening_on).slice(0, 10),
      movements: own,
    };
    const startsAfterOpening = input.openingOn >= first;
    const opening = startsAfterOpening
      ? input.openingKobo
      : accountBalance({ ...input, asOf: addDays(first, -1) });
    const inMonth = own.filter(
      (movement) =>
        movement.postedOn >= first &&
        movement.postedOn <= last &&
        movement.postedOn >= input.openingOn,
    );
    const total = (direction: 'in' | 'out') =>
      sumKobo(inMonth.filter((m) => m.direction === direction).map((m) => m.amountKobo));
    return {
      name: text(account.name),
      opening,
      in: total('in'),
      out: total('out'),
      closing: accountBalance({ ...input, asOf: last }),
    };
  });
  const across = moneyInOut(movements, first, last);
  const tables: ReportTable[] = [
    {
      heading: `Balances, ${monthWords(month)}`,
      columns: [
        { label: 'Account', kind: 'text' },
        { label: 'Opening balance', kind: 'money' },
        { label: 'Money in', kind: 'money' },
        { label: 'Money out', kind: 'money' },
        { label: 'Closing balance', kind: 'money' },
      ],
      rows: lines.map((line) => [line.name, line.opening, line.in, line.out, line.closing]),
      totals:
        lines.length === 0
          ? []
          : [
              [
                'All accounts',
                sumKobo(lines.map((line) => line.opening)),
                across.inKobo,
                across.outKobo,
                sumKobo(lines.map((line) => line.closing)),
              ],
            ],
      note: 'Each account’s money in and out includes transfers between the school’s own accounts; the total leaves them out.',
      empty: 'No money accounts yet.',
    },
    {
      heading: 'Reconciliation history',
      columns: [
        { label: 'Month', kind: 'text' },
        { label: 'Account', kind: 'text' },
        { label: 'Bank statement', kind: 'money' },
        { label: 'In the app', kind: 'money' },
        { label: 'Difference', kind: 'money' },
        { label: 'Note', kind: 'text' },
        { label: 'Saved by', kind: 'text' },
        { label: 'Locked', kind: 'date' },
      ],
      rows: reconciliations.map((row) => [
        monthWords(text(row.month)),
        text(row.account),
        big(row.statement_balance_kobo),
        big(row.app_balance_kobo),
        big(row.difference_kobo),
        text(row.note),
        text(row.saved_by),
        textOrNull(row.locked_at) === null ? null : lagosDate(text(row.locked_at)),
      ]),
      note: 'Difference is the bank statement less the app.',
      empty: 'No month has been reconciled yet.',
    },
  ];
  return {
    report: 'bank-cash',
    title: 'Bank and cash',
    period: monthWords(month),
    filters: [],
    tables,
    headlineKobo: (() => {
      const closing = sumKobo(lines.map((line) => line.closing));
      return closing < 0n ? -closing : closing;
    })(),
    rowCount: countRows(tables),
  };
}

/** docs/09 2.12, rules §15 "Income and expenditure (cash basis)" (John, 8 Dec 2026). */
export async function incomeExpenditure(
  source: ReportSource,
  params: ReportParams,
  context: RunContext,
): Promise<ReportView> {
  const terms = await loadTerms(source);
  const term = pickTerm(terms, params.termId);
  if (term === null) return noTerms('income-expenditure', 'Income and expenditure');
  const from = term.startsOn;
  const to = term.windowTo < context.today ? term.windowTo : context.today;
  const movements = (
    await source.all(
      `SELECT money_account_id, direction, amount_kobo, posted_on, source_type, transfer_id
         FROM cash_movements WHERE posted_on >= ? AND posted_on <= ?`,
      [from, to],
    )
  ).map(toMovement);
  const months: string[] = [];
  for (let month = from.slice(0, 7); month <= to.slice(0, 7);) {
    months.push(month);
    month = addDays(monthBounds(month).last, 1).slice(0, 7);
  }
  const periods = [
    ...months.map((month) => {
      const { first, last } = monthBounds(month);
      return {
        label: shortMonthWords(month),
        from: first < from ? from : first,
        to: last > to ? to : last,
      };
    }),
    { label: 'Term', from, to },
  ];
  const figures = periods.map((period) =>
    incomeAndExpenditureFigures(movements, period.from, period.to),
  );
  const line = (label: string, pick: (f: (typeof figures)[number]) => bigint): Cell[] => [
    label,
    ...figures.map(pick),
  ];
  const columns = [
    { label: 'Item', kind: 'text' as const },
    ...periods.map((period) => ({ label: period.label, kind: 'money' as const })),
  ];
  const tables: ReportTable[] = [
    {
      heading: 'Income',
      columns,
      rows: [
        line('Fees collected', (f) => f.income.feesKobo),
        line('Other income', (f) => f.income.otherIncomeKobo),
        line('Assets sold', (f) => f.income.assetSalesKobo),
      ],
      totals: [line('Total income', (f) => f.income.totalKobo)],
    },
    {
      heading: 'Expenditure',
      columns,
      rows: [
        line('Running costs', (f) => f.expenditure.runningCostsKobo),
        line('Salaries paid', (f) => f.expenditure.salariesKobo),
        line('Stock bought', (f) => f.expenditure.stockKobo),
        line('Refunds to parents', (f) => f.expenditure.refundsKobo),
      ],
      totals: [
        line('Total expenditure', (f) => f.expenditure.totalKobo),
        line('Surplus or deficit', (f) => f.surplusKobo),
      ],
    },
    {
      heading: 'Below the line',
      columns,
      rows: [line('Assets bought', (f) => f.assetsBoughtKobo)],
      note: 'Money actually received and paid. Transfers between the school’s own accounts are left out. Surplus less assets bought is money in less money out.',
    },
  ];
  const termFigure = figures[figures.length - 1]!;
  return {
    report: 'income-expenditure',
    title: 'Income and expenditure',
    period: `${term.label}, ${rangeWords(from, to)}`,
    filters: [],
    tables,
    headlineKobo: termFigure.income.totalKobo,
    rowCount: countRows(tables),
  };
}
