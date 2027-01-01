import { describe, expect, it } from 'vitest';
import {
  actionIn,
  approversFor,
  canApprove,
  canStart,
  isAction,
  needsApproval,
  POLICY,
  type Action,
  type Grant,
  type Role,
  waitsFor,
} from './permissions.js';

// Every row of the tables in docs/03-roles-permissions.md, copied in its own symbols:
// ✓ can do · ✗ cannot · R request only · A can approve. Columns: Accountant, Admin, Proprietor.
const DOC: readonly [Action, string, string, string][] = [
  ['student.view', '✓', '✓', '✓'],
  ['student.add', '✓', '✓', '✗'],
  ['student.edit', '✓', '✓', '✗'],
  ['student.withdraw', 'R', '✓', '✗'],
  ['student.optional_items', '✓', '✓', '✗'],
  ['student.optional_item_remove', 'R', 'A', 'A'],
  ['bill.print', '✓', '✓', '✓'],
  ['bill.generate', '✗', '✓', '✗'],
  ['payment.record', '✓', '✓', '✗'],
  ['receipt.print', '✓', '✓', '✓'],
  ['payment.duplicate_override', '✓', '✓', '✗'],
  ['payment.reverse', 'R', 'A', 'A'],
  ['receipt.cancel_refused', '✗', '✓', '✗'],
  ['sync_flag.resolve', '✗', '✓', '✗'],
  ['entry.reverse_closed_term', 'R', 'R', 'A'],
  ['credit.move', 'R', 'A', 'A'],
  ['credit.refund', 'R', 'R', 'A'],
  ['debt.write_off', 'R', 'R', 'A'],
  ['discount.apply_small', '✓', '✓', '✗'],
  ['discount.apply_large', 'R', 'A', 'A'],
  ['discount_type.manage', '✗', '✓', '✗'],
  ['expense.record', '✓', '✓', '✗'],
  ['expense.reverse', 'R', 'A', 'A'],
  ['transfer.record', '✓', '✓', '✗'],
  ['reconciliation.save', '✗', '✓', '✗'],
  ['statement.import', '✗', '✓', '✗'],
  ['money_account.manage', '✗', '✓', '✗'],
  ['payroll.prepare', '✓', '✓', '✗'],
  ['payroll.submit', '✓', '✓', '✗'],
  ['payroll.approve', '✗', '✗', 'A'],
  ['payroll.mark_paid', '✗', '✓', '✗'],
  ['payslip.print', '✓', '✓', '✓'],
  ['payroll.export_bank_schedule', '✗', '✓', '✓'],
  ['staff.manage', '✗', '✓', '✗'],
  ['staff.view_private', '✗', '✓', '✓'],
  ['staff_loan.add', 'R', '✓', 'A'],
  ['stock.sell', '✓', '✓', '✗'],
  ['stock.purchase', '✓', '✓', '✗'],
  ['stock.adjust_small', '✓', '✓', '✗'],
  ['stock.adjust_large', 'R', 'A', 'A'],
  ['stock.count', '✓', '✓', '✗'],
  ['stock_item.manage', '✗', '✓', '✗'],
  ['asset.edit', '✓', '✓', '✗'],
  ['asset.dispose', 'R', 'R', 'A'],
  ['asset_category.manage', '✗', '✓', '✗'],
  ['dashboard.view', '✓', '✓', '✓'],
  ['report.view', '✓', '✓', '✓'],
  ['audit_log.view', '✗', '✓', '✓'],
  ['records.export', '✗', '✓', '✓'],
  ['fee_item.manage', '✗', '✓', '✗'],
  ['category.manage', '✗', '✓', '✗'],
  ['term.manage', '✗', '✓', '✗'],
  ['settings.school', '✗', '✓', '✗'],
  ['settings.approval_thresholds', '✗', '✗', '✓'],
  ['user.manage', '✗', '✓', '✗'],
  ['device.manage', '✗', '✓', '✗'],
  ['class.manage', '✗', '✓', '✗'],
  ['import.run', '✗', '✓', '✗'],
  ['import.confirm', '✗', '✗', '✓'],
];

/** An "A" for an Admin means they can also ask; the Proprietor "changes nothing directly". */
function grantOf(symbol: string, role: Role): Grant {
  switch (symbol) {
    case '✓':
      return 'yes';
    case '✗':
      return 'no';
    case 'R':
      return 'request';
    case 'A':
      return role === 'proprietor' ? 'approve' : 'request_and_approve';
    default:
      throw new Error(`Unknown symbol ${symbol}`);
  }
}

describe('the permissions map matches docs/03', () => {
  it('has exactly the rows of the doc', () => {
    expect(Object.keys(POLICY).sort()).toEqual(DOC.map(([action]) => action).sort());
  });

  it.each(DOC)('%s: accountant %s, admin %s, proprietor %s', (action, acc, admin, prop) => {
    expect(POLICY[action]).toMatchObject({
      accountant: grantOf(acc, 'accountant'),
      admin: grantOf(admin, 'admin'),
      proprietor: grantOf(prop, 'proprietor'),
    });
  });

  it('gives every action that can be requested an approval kind', () => {
    for (const [action, rule] of Object.entries(POLICY)) {
      const requested = [rule.accountant, rule.admin, rule.proprietor].some(
        (grant) => grant !== 'yes' && grant !== 'no',
      );
      expect('approval' in rule, action).toBe(requested);
    }
  });
});

describe('reading the map', () => {
  it('lets a role start what it can do or ask for, and nothing else', () => {
    expect(canStart('accountant', 'payment.record')).toBe(true);
    expect(canStart('accountant', 'payment.reverse')).toBe(true);
    expect(canStart('admin', 'payment.reverse')).toBe(true);
    // The Proprietor approves reversals but never starts one.
    expect(canStart('proprietor', 'payment.reverse')).toBe(false);
    expect(canStart('accountant', 'user.manage')).toBe(false);
  });

  it('says when starting an action makes a request', () => {
    expect(needsApproval('accountant', 'payment.reverse')).toBe(true);
    expect(needsApproval('admin', 'payment.reverse')).toBe(true);
    expect(needsApproval('admin', 'student.withdraw')).toBe(false);
    expect(needsApproval('admin', 'payment.record')).toBe(false);
  });

  it('finds who decides each request', () => {
    expect(approversFor('payment.reverse')).toEqual(['admin', 'proprietor']);
    expect(approversFor('entry.reverse_closed_term')).toEqual(['proprietor']);
    expect(approversFor('payroll.approve')).toEqual(['proprietor']);
    expect(approversFor('staff_loan.add')).toEqual(['proprietor']);
    // Nobody has an "A" for withdrawing a student, so the Admin, who can do it, decides.
    expect(approversFor('student.withdraw')).toEqual(['admin']);
    expect(canApprove('accountant', 'payment.reverse')).toBe(false);
  });

  it('knows its own action names', () => {
    expect(isAction('payment.reverse')).toBe(true);
    expect(isAction('toString')).toBe(false);
  });
});

describe('a request waiting for someone', () => {
  const refund = { requestedBy: 'ada', payload: { action: 'credit.refund' } };

  it('waits for a role that decides it, unless they asked for it themselves', () => {
    expect(waitsFor({ userId: 'pops', role: 'proprietor' }, refund)).toBe(true);
    expect(waitsFor({ userId: 'funmi', role: 'admin' }, refund)).toBe(false);
    const reversal = { requestedBy: 'funmi', payload: { action: 'payment.reverse' } };
    expect(waitsFor({ userId: 'funmi', role: 'admin' }, reversal)).toBe(false);
    expect(waitsFor({ userId: 'john', role: 'admin' }, reversal)).toBe(true);
  });

  it('waits for nobody when it does not say what it is for', () => {
    expect(actionIn({ action: 'nonsense' })).toBeNull();
    expect(actionIn(null)).toBeNull();
    expect(
      waitsFor({ userId: 'pops', role: 'proprietor' }, { requestedBy: 'ada', payload: {} }),
    ).toBe(false);
  });
});
