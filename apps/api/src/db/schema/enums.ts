import { pgEnum } from 'drizzle-orm/pg-core';

// Every enum in docs/02-data-model.md. Values are stored as written there.

export const userRole = pgEnum('user_role', ['proprietor', 'admin', 'accountant']);

export const auditAction = pgEnum('audit_action', [
  'create',
  'approve',
  'reject',
  'reverse',
  'update_setup',
  'login',
  'export',
  // Opening a staff member's bank details, pension PIN or tax ID (John, 4 Dec 2026).
  'view_private',
  // An offline edit to a record such as a student's details, with the fields before and
  // after (John, 5 Dec 2026; docs/06 §8).
  'edit',
]);

export const sessionStage = pgEnum('session_stage', ['awaiting_code', 'active']);

export const approvalKind = pgEnum('approval_kind', [
  'reversal',
  'discount',
  'credit_transfer',
  'refund',
  'write_off',
  'payroll',
  'stock_adjustment',
  // Added for rows in docs/03 that had no kind (John, 4 Dec 2026).
  'student_withdrawal',
  'staff_loan',
  'asset_disposal',
  // Rules §4 (John, 1 Jan 2027): removing an optional item sign-up.
  'optional_item_removal',
]);

export const approvalStatus = pgEnum('approval_status', ['pending', 'approved', 'rejected']);

export const termName = pgEnum('term_name', ['first', 'second', 'third']);

export const termStatus = pgEnum('term_status', ['planned', 'open', 'closed']);

export const studentStatus = pgEnum('student_status', ['active', 'withdrawn', 'graduated']);

export const gender = pgEnum('gender', ['female', 'male']);

export const feeItemKind = pgEnum('fee_item_kind', ['compulsory', 'optional', 'one_off', 'stock']);

export const discountValueKind = pgEnum('discount_value_kind', ['percent', 'fixed']);

export const discountScope = pgEnum('discount_scope', ['bill', 'item']);

export const discountSplit = pgEnum('discount_split', ['by_size', 'priority_first']);

export const billLineKind = pgEnum('bill_line_kind', ['charge', 'discount']);

export const entryType = pgEnum('entry_type', [
  'charge',
  'discount',
  'payment',
  'credit_transfer_out',
  'credit_transfer_in',
  'refund',
  'write_off',
  'reversal',
  // What a student owed or had as credit in the old system (rules §2, John, 9 Dec 2026).
  'opening_balance',
]);

/** docs/02 §12: the import from the old system. */
export const importRunStatus = pgEnum('import_run_status', [
  'staging',
  'admin_signed',
  'signed_off',
  'discarded',
]);
export const importFileKind = pgEnum('import_file_kind', ['students', 'discounts', 'balances']);

export const paymentMethod = pgEnum('payment_method', ['bank_transfer', 'cash', 'pos']);

export const moneyAccountKind = pgEnum('money_account_kind', ['bank', 'cash']);

export const movementDirection = pgEnum('movement_direction', ['in', 'out']);

export const cashSource = pgEnum('cash_source', [
  'payment',
  'other_income',
  'expense',
  'payroll',
  'refund',
  'transfer',
  'asset_purchase',
  // A stock purchase paid from an account, and money from an asset sold (John, 6 Dec 2026).
  'stock_purchase',
  'asset_disposal',
]);

export const statementLineStatus = pgEnum('statement_line_status', [
  'unmatched',
  'matched',
  'skipped',
]);

export const matchSource = pgEnum('match_source', [
  'payment',
  'other_income',
  'expense',
  'transfer',
  'payroll',
  'refund',
]);

export const staffType = pgEnum('staff_type', ['teaching', 'non_teaching']);

export const staffStatus = pgEnum('staff_status', ['active', 'left']);

export const payComponentKind = pgEnum('pay_component_kind', [
  'earning',
  'deduction',
  'employer_contribution',
]);

export const payCalc = pgEnum('pay_calc', ['fixed', 'percent_of', 'band_table', 'loan']);

export const loanStatus = pgEnum('loan_status', ['active', 'cleared']);

export const loanKind = pgEnum('loan_kind', ['loan', 'advance']);

export const payrollStatus = pgEnum('payroll_status', ['draft', 'submitted', 'approved', 'paid']);

export const stockMovementType = pgEnum('stock_movement_type', [
  'purchase',
  'sale',
  'issue',
  'adjustment',
  'count_adjustment',
  'opening',
]);

export const stockCountStatus = pgEnum('stock_count_status', ['open', 'posted']);

export const assetStatus = pgEnum('asset_status', ['in_use', 'disposed']);

export const disposalKind = pgEnum('disposal_kind', ['sold', 'scrapped', 'stolen', 'donated']);
