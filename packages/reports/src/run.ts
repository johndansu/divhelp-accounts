import type { Role } from '@divhelp/shared';
import { auditLog } from './audit.js';
import { canOpenReport, reportInfo, type ReportId, type ReportParams } from './catalogue.js';
import { loadClasses, loadTerms, namesById } from './facts.js';
import { credit, dailyCollections, debtors, discounts, termFees, type RunContext } from './fees.js';
import { miscellaneous } from './miscellaneous.js';
import { bankCash, expenses, incomeExpenditure, otherIncome, payroll } from './money.js';
import { text, type ReportSource } from './source.js';
import { assets, stock } from './stock.js';
import type { ReportView } from './view.js';

export class ReportRefused extends Error {}

const RUNNERS: Readonly<
  Record<
    ReportId,
    (source: ReportSource, params: ReportParams, context: RunContext) => Promise<ReportView>
  >
> = {
  'daily-collections': dailyCollections,
  'term-fees': termFees,
  debtors,
  discounts,
  credit,
  payroll,
  expenses,
  'other-income': otherIncome,
  'bank-cash': bankCash,
  stock,
  assets,
  'income-expenditure': incomeExpenditure,
  miscellaneous,
  'audit-log': auditLog,
};

/**
 * One report, worked out from the source with the rules in packages/accounting. The same
 * code runs on the office PC and on the server (docs/09 §1). The caller has checked the
 * permission too; this refuses a report the role may not open, as a second line.
 */
export async function runReport(
  source: ReportSource,
  params: ReportParams,
  context: RunContext & { readonly role: Role; readonly onServer: boolean },
): Promise<ReportView> {
  if (!canOpenReport(context.role, params.report)) {
    throw new ReportRefused('Only Admins and the Proprietor can open this report.');
  }
  if (reportInfo(params.report).serverOnly && !context.onServer) {
    throw new ReportRefused(
      'The audit log is kept on the server. Connect to the internet to open it.',
    );
  }
  return RUNNERS[params.report](source, params, context);
}

export interface ReportOptions {
  readonly terms: readonly { id: string; label: string; status: string }[];
  readonly classes: readonly { id: string; label: string }[];
  readonly accountants: readonly { id: string; label: string }[];
  readonly expenseCategories: readonly { id: string; label: string }[];
  readonly assetCategories: readonly { id: string; label: string }[];
  /** The office letterhead (Setup, school settings), for school-wide papers. */
  readonly school: { name: string; address: string; phone: string; email: string };
}

/** The choices for the pickers and filters, from the same source as the report. */
export async function reportOptions(source: ReportSource): Promise<ReportOptions> {
  const [terms, classes, users, expenseCategories, assetCategories, settings] = await Promise.all([
    loadTerms(source),
    loadClasses(source),
    source.all(`SELECT id, full_name, role FROM users ORDER BY full_name`),
    namesById(source, 'expense_categories'),
    namesById(source, 'asset_categories'),
    source.all(`SELECT school_name, address, phone, email FROM school_settings`),
  ]);
  const [office] = settings;
  const sorted = (map: Map<string, string>) =>
    [...map].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label));
  return {
    terms: terms.map((term) => ({ id: term.id, label: term.label, status: term.status })).reverse(),
    classes: classes.map((klass) => ({ id: klass.id, label: klass.name })),
    accountants: users
      .filter((user) => text(user.role) !== 'proprietor')
      .map((user) => ({ id: text(user.id), label: text(user.full_name) })),
    expenseCategories: sorted(expenseCategories),
    assetCategories: sorted(assetCategories),
    school: {
      name: text(office?.school_name) || 'Divhelp',
      address: text(office?.address),
      phone: text(office?.phone),
      email: text(office?.email),
    },
  };
}
