/**
 * Who can do what: docs/03-roles-permissions.md as one map. The API checks every request
 * against it; the web app reads it only to hide buttons (CLAUDE.md rule 12).
 *
 * Each role gets one grant per action:
 * - yes: does it directly.
 * - request: asks, and someone with approve decides.
 * - approve: decides other people's requests, but cannot start one (the Proprietor
 *   "changes nothing directly").
 * - request_and_approve: an Admin "A". Can ask, and can decide anyone else's request.
 * - no: neither.
 */
export const ROLES = ['accountant', 'admin', 'proprietor'] as const;
export type Role = (typeof ROLES)[number];

export type Grant = 'yes' | 'request' | 'approve' | 'request_and_approve' | 'no';

export type ApprovalKind =
  | 'reversal'
  | 'discount'
  | 'credit_transfer'
  | 'refund'
  | 'write_off'
  | 'payroll'
  | 'stock_adjustment'
  | 'student_withdrawal'
  | 'staff_loan'
  | 'asset_disposal'
  | 'optional_item_removal';

export interface ActionRule {
  /** The row in docs/03, in its words. */
  readonly label: string;
  readonly accountant: Grant;
  readonly admin: Grant;
  readonly proprietor: Grant;
  /** For actions that can be requested: the kind of approval it creates. */
  readonly approval?: ApprovalKind;
  /** Every use is written to the audit log, even a view. */
  readonly logged?: true;
}

const rule = (
  label: string,
  [accountant, admin, proprietor]: readonly [Grant, Grant, Grant],
  extra: Pick<ActionRule, 'approval' | 'logged'> = {},
): ActionRule => ({ label, accountant, admin, proprietor, ...extra });

const YES_YES_NO = ['yes', 'yes', 'no'] as const;
const YES_YES_YES = ['yes', 'yes', 'yes'] as const;
const NO_YES_NO = ['no', 'yes', 'no'] as const;
// "R | A | A" and "R | R | A" in docs/03.
const ADMIN_OR_PROPRIETOR = ['request', 'request_and_approve', 'approve'] as const;
const PROPRIETOR_ONLY = ['request', 'request', 'approve'] as const;

export const POLICY = {
  // Students and bills
  'student.view': rule('Search and view students, balances, history', YES_YES_YES),
  'student.add': rule('Add a new student', YES_YES_NO),
  'student.edit': rule('Edit student details (name, class, guardian, phone)', YES_YES_NO),
  'student.withdraw': rule('Withdraw a student', ['request', 'yes', 'no'], {
    approval: 'student_withdrawal',
  }),
  'student.optional_items': rule('Sign a student up for optional items (bus)', YES_YES_NO),
  // John, 1 Jan 2027: approved like a payment reversal.
  'student.optional_item_remove': rule(
    'Remove an optional item sign-up (open term)',
    ADMIN_OR_PROPRIETOR,
    { approval: 'optional_item_removal' },
  ),
  'bill.print': rule('Print or share a bill', YES_YES_YES),
  'bill.generate': rule('Generate bills for a term', NO_YES_NO),

  // Payments and credit
  'payment.record': rule('Record a payment', YES_YES_NO),
  'receipt.print': rule('Print or reprint a receipt', YES_YES_YES),
  'payment.duplicate_override': rule(
    'Save despite the duplicate-reference warning (with a reason)',
    YES_YES_NO,
  ),
  'payment.reverse': rule('Reverse a payment (open term)', ADMIN_OR_PROPRIETOR, {
    approval: 'reversal',
  }),
  // docs/06 (John, 4 Dec 2026): an Admin deals with what sync could not take or flagged.
  'receipt.cancel_refused': rule(
    'Cancel a payment the server refused at sync (its receipt number is kept)',
    NO_YES_NO,
  ),
  'sync_flag.resolve': rule(
    'Resolve a sync flag (the same reference entered on two PCs)',
    NO_YES_NO,
  ),
  'entry.reverse_closed_term': rule('Reverse any entry in a closed term', PROPRIETOR_ONLY, {
    approval: 'reversal',
  }),
  'credit.move': rule('Move credit to a sibling', ADMIN_OR_PROPRIETOR, {
    approval: 'credit_transfer',
  }),
  'credit.refund': rule('Refund credit', PROPRIETOR_ONLY, { approval: 'refund' }),
  'debt.write_off': rule('Write off a debt', PROPRIETOR_ONLY, { approval: 'write_off' }),

  // Discounts
  'discount.apply_small': rule('Apply a discount below the approval threshold', YES_YES_NO),
  'discount.apply_large': rule(
    'Apply a discount above the threshold, or a one-off waiver',
    ADMIN_OR_PROPRIETOR,
    { approval: 'discount' },
  ),
  'discount_type.manage': rule('Create or change discount types', NO_YES_NO),

  // Expenses, income and banks
  'expense.record': rule('Record an expense or other income', YES_YES_NO),
  'expense.reverse': rule('Reverse an expense or other income', ADMIN_OR_PROPRIETOR, {
    approval: 'reversal',
  }),
  'transfer.record': rule(
    'Record a transfer between accounts (cash deposited at bank)',
    YES_YES_NO,
  ),
  'reconciliation.save': rule('Save a monthly bank reconciliation', NO_YES_NO),
  'statement.import': rule('Import a bank statement, match or skip its lines', NO_YES_NO),
  'money_account.manage': rule('Add or change money accounts', NO_YES_NO),

  // Salaries
  'payroll.prepare': rule('Prepare a payroll draft (new month, adjustments)', YES_YES_NO),
  'payroll.submit': rule('Submit payroll for approval', YES_YES_NO),
  'payroll.approve': rule('Approve payroll', ['no', 'no', 'approve'], { approval: 'payroll' }),
  'payroll.mark_paid': rule('Mark payroll as paid', NO_YES_NO),
  'payslip.print': rule('Print payslips', YES_YES_YES),
  'payroll.export_bank_schedule': rule('Export the bank payment schedule', ['no', 'yes', 'yes'], {
    logged: true,
  }),
  'staff.manage': rule('Add or change staff, pay components, deductions and tax bands', NO_YES_NO),
  'staff.view_private': rule(
    'View staff bank details, pension PIN and tax ID',
    ['no', 'yes', 'yes'],
    { logged: true },
  ),
  'staff_loan.add': rule('Add a staff loan or salary advance', ['request', 'yes', 'approve'], {
    approval: 'staff_loan',
  }),

  // Inventory and assets
  'stock.sell': rule('Sell or issue stock', YES_YES_NO),
  'stock.purchase': rule('Record a stock purchase', YES_YES_NO),
  'stock.adjust_small': rule('Stock adjustment below the threshold', YES_YES_NO),
  'stock.adjust_large': rule('Stock adjustment above the threshold', ADMIN_OR_PROPRIETOR, {
    approval: 'stock_adjustment',
  }),
  'stock.count': rule('Run and post a stock count', YES_YES_NO),
  'stock_item.manage': rule('Add or edit stock items and selling prices', NO_YES_NO),
  'asset.edit': rule('Add or edit assets', YES_YES_NO),
  'asset.dispose': rule('Dispose of an asset', PROPRIETOR_ONLY, { approval: 'asset_disposal' }),
  'asset_category.manage': rule('Change asset categories and useful lives', NO_YES_NO),

  // Setup, reports and system
  // An accountant sees only their own day's summary; the screen applies that scope.
  'dashboard.view': rule('View the dashboard', YES_YES_YES),
  'report.view': rule('View and export reports', YES_YES_YES, { logged: true }),
  'audit_log.view': rule('View the audit log', ['no', 'yes', 'yes']),
  // docs/14 §2 (John, 1 Jan 2027): every record in one file, online, each export logged.
  'records.export': rule('Export all records (Excel or CSV)', ['no', 'yes', 'yes'], {
    logged: true,
  }),
  'fee_item.manage': rule('Fee items, amounts and priorities', NO_YES_NO),
  // John, 10 Dec 2026: Miscellaneous is in both lists from the start.
  'category.manage': rule('Expense and income categories', NO_YES_NO),
  // John, 9 Dec 2026: rename and add classes, and move students between them.
  'class.manage': rule('Classes, promotion order, and moving students between classes', NO_YES_NO),
  'term.manage': rule('Start a new term, promote students, close a term', NO_YES_NO),
  'settings.school': rule('School settings (letterhead, bank details on bills)', NO_YES_NO),
  'settings.approval_thresholds': rule('Approval thresholds', ['no', 'no', 'yes']),
  'user.manage': rule('Create users, reset passwords, deactivate users', NO_YES_NO),
  'device.manage': rule('Register or remove an accountant PC', NO_YES_NO),
  // docs/07: the Admin runs it and signs first, then the Proprietor confirms (John, 9 Dec 2026).
  'import.run': rule('Import from the old system: files, checks, sign-off', NO_YES_NO, {
    logged: true,
  }),
  'import.confirm': rule('Confirm the import from the old system', ['no', 'no', 'yes'], {
    logged: true,
  }),
} as const satisfies Record<string, ActionRule>;

export type Action = keyof typeof POLICY;

export function grantFor(role: Role, action: Action): Grant {
  return POLICY[action][role];
}

/** May this role start the action at all, either directly or as a request? */
export function canStart(role: Role, action: Action): boolean {
  const grant = grantFor(role, action);
  return grant === 'yes' || grant === 'request' || grant === 'request_and_approve';
}

/** Does starting the action create a request instead of doing it? */
export function needsApproval(role: Role, action: Action): boolean {
  const grant = grantFor(role, action);
  return grant === 'request' || grant === 'request_and_approve';
}

/**
 * The roles that decide requests for an action: those with an "A" in docs/03. Where nobody
 * has an "A" (withdrawing a student: "R | ✓ | ✗"), the roles that can do it directly decide.
 */
export function approversFor(action: Action): Role[] {
  const approvers = ROLES.filter((role) => {
    const grant = grantFor(role, action);
    return grant === 'approve' || grant === 'request_and_approve';
  });
  return approvers.length > 0
    ? approvers
    : ROLES.filter((role) => grantFor(role, action) === 'yes');
}

export function canApprove(role: Role, action: Action): boolean {
  return approversFor(action).includes(role);
}

export function isAction(value: string): value is Action {
  return Object.hasOwn(POLICY, value);
}

/** The policy action stored with a request. One that is not in the map can be decided by nobody. */
export function actionIn(payload: unknown): Action | null {
  const action = (payload as { action?: unknown } | null)?.action;
  return typeof action === 'string' && isAction(action) ? action : null;
}

/**
 * Is this pending request waiting for this person? Their role can decide it and they did not
 * ask for it (docs/03: nobody decides their own request). The API's list and the office PCs'
 * offline Approvals count both use this.
 */
export function waitsFor(
  person: { readonly userId: string; readonly role: Role },
  request: { readonly requestedBy: string; readonly payload: unknown },
): boolean {
  const action = actionIn(request.payload);
  return (
    request.requestedBy !== person.userId && action !== null && canApprove(person.role, action)
  );
}
