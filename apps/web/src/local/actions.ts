/** The money queue actions (docs/06 §3): a refused one is undone on this PC (§4). */
export const MONEY_ACTIONS: ReadonlySet<string> = new Set([
  'expense.record',
  'income.record',
  'transfer.record',
  'statement.import',
  'statement.match',
  'statement.skip',
  'reconciliation.save',
]);

/** The bill actions (step 09): a refused one is undone on this PC too (docs/06 §4). */
export const BILL_ACTIONS: ReadonlySet<string> = new Set([
  'discount.apply',
  'optional_item.add',
  'student.withdraw',
]);

/** A write-off request (step 10): a refused one is taken back on this PC (docs/06 §4). */
export const DEBT_ACTIONS: ReadonlySet<string> = new Set(['write_off.request']);

/** An export logged on the server (rule 13): a refused one changed nothing on this PC. */
export const LOG_ACTIONS: ReadonlySet<string> = new Set(['export.record']);

/** Salaries saved on this PC (step 11): a refused one is taken back here (docs/06 §4). */
export const PAYROLL_ACTIONS: ReadonlySet<string> = new Set([
  'payroll.start',
  'payroll.adjust',
  'payroll.adjustment_remove',
  'payroll.submit',
  'payroll.mark_paid',
  'staff_loan.add',
]);

/**
 * Start new term made on an Admin's office PC offline (John, 7 Dec 2026): refused, or started
 * on the server with different bills, it is taken back here (docs/06 §4).
 */
export const TERM_ACTIONS: ReadonlySet<string> = new Set(['term.start']);

/** Stock and assets saved on this PC (step 12): a refused one is taken back here (docs/06 §4). */
export const STOCK_ACTIONS: ReadonlySet<string> = new Set([
  'stock.purchase',
  'stock.issue',
  'stock.sell',
  'stock.adjust',
  'stock_count.start',
  'stock_count.save',
  'stock_count.post',
  'asset.add',
  'asset.edit',
  'asset.dispose',
]);
