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
