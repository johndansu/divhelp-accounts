import type { Role } from '@divhelp/shared';
import { z } from 'zod';

/** The reports (docs/09 §2), grouped as docs/04 A9 lists them. */
export const REPORT_IDS = [
  'daily-collections',
  'term-fees',
  'debtors',
  'discounts',
  'credit',
  'payroll',
  'expenses',
  'other-income',
  'bank-cash',
  'stock',
  'assets',
  'income-expenditure',
  'miscellaneous',
  'audit-log',
] as const;

export type ReportId = (typeof REPORT_IDS)[number];

/** What the period picker asks for. */
export type PeriodKind = 'days' | 'term' | 'month' | 'as-of';

export interface ReportInfo {
  readonly id: ReportId;
  readonly title: string;
  readonly group: 'Fees' | 'Salaries' | 'Money' | 'Stock and assets' | 'Overall' | 'System';
  /** One line under its name in the list. */
  readonly about: string;
  readonly period: PeriodKind;
  /** docs/09 §1: who may open it. */
  readonly roles: readonly Role[];
  /** The audit log lives only on the server (docs/06 §2): it needs a connection. */
  readonly serverOnly: boolean;
}

const EVERYONE: readonly Role[] = ['accountant', 'admin', 'proprietor'];
const ADMIN_AND_PROPRIETOR: readonly Role[] = ['admin', 'proprietor'];

const report = (
  id: ReportId,
  title: string,
  group: ReportInfo['group'],
  about: string,
  period: PeriodKind,
  roles = EVERYONE,
  serverOnly = false,
): ReportInfo => ({ id, title, group, about, period, roles, serverOnly });

export const REPORTS: readonly ReportInfo[] = [
  report(
    'daily-collections',
    'Daily collections',
    'Fees',
    'Each accountant’s payments by cash, POS and transfer, for the end-of-day handover.',
    'days',
  ),
  report(
    'term-fees',
    'Term fees',
    'Fees',
    'Expected, collected and outstanding for a term, by class or by fee item.',
    'term',
  ),
  report(
    'debtors',
    'Debtors',
    'Fees',
    'Every student who owes, largest first, with the parent’s phone.',
    'as-of',
  ),
  report(
    'discounts',
    'Discounts given',
    'Fees',
    'Every discount on a bill, by discount type.',
    'term',
  ),
  report(
    'credit',
    'Credit held',
    'Fees',
    'Students who have paid ahead, largest credit first.',
    'as-of',
  ),
  report(
    'payroll',
    'Payroll summary',
    'Salaries',
    'A month’s payslips: gross pay, each deduction and net pay.',
    'month',
  ),
  report(
    'expenses',
    'Expenses by category',
    'Money',
    'Running costs by category, and assets bought through Expenses.',
    'days',
  ),
  report(
    'other-income',
    'Other income',
    'Money',
    'Money in that is not fees, by category.',
    'days',
  ),
  report(
    'bank-cash',
    'Bank and cash',
    'Money',
    'Each account’s month, and every reconciliation saved. Needs internet.',
    'month',
    ADMIN_AND_PROPRIETOR,
    // Reconciliations are kept on the server only (security review S5).
    true,
  ),
  report(
    'stock',
    'Stock',
    'Stock and assets',
    'Quantity, average cost and value of every stock item.',
    'as-of',
  ),
  report(
    'assets',
    'Asset register',
    'Stock and assets',
    'Every asset with its cost and what it is worth on the date.',
    'as-of',
  ),
  report(
    'income-expenditure',
    'Income and expenditure',
    'Overall',
    'Money received and paid, month by month, and the surplus.',
    'term',
  ),
  report(
    'miscellaneous',
    'Miscellaneous',
    'Overall',
    'The Miscellaneous fee, expenses and income for a term, in one place.',
    'term',
  ),
  report(
    'audit-log',
    'Audit log',
    'System',
    'Who did what and when. Needs internet.',
    'days',
    ADMIN_AND_PROPRIETOR,
    true,
  ),
];

export function reportInfo(id: ReportId): ReportInfo {
  return REPORTS.find((item) => item.id === id) as ReportInfo;
}

export function canOpenReport(role: Role, id: ReportId): boolean {
  return reportInfo(id).roles.includes(role);
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date.');
const optionalId = z.string().uuid().optional();

/** What a report is asked for. Only the fields its period and filters use are read. */
export const reportParams = z.object({
  report: z.enum(REPORT_IDS),
  from: isoDate.optional(),
  to: isoDate.optional(),
  termId: optionalId,
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/, 'Choose a month.')
    .optional(),
  asOf: isoDate.optional(),
  view: z.enum(['class', 'fee-item']).optional(),
  accountantId: optionalId,
  method: z.enum(['cash', 'pos', 'bank_transfer']).optional(),
  classId: optionalId,
  categoryId: optionalId,
  userId: optionalId,
  includeDisposed: z.boolean().optional(),
});

export type ReportParams = z.infer<typeof reportParams>;
