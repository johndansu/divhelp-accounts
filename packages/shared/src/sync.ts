import { z } from 'zod';
import type { Action } from './permissions.js';
import { expenseAssetPart } from './stock.js';

// What an office PC sends when it syncs (docs/06-offline-sync.md §4), shared so the PC builds
// exactly what the API checks. Kobo travel as text, never as a JSON number.

const id = z.uuid({ message: 'Not a valid id.' });
const koboText = z.string().regex(/^[1-9]\d*$/, 'Enter an amount above ₦0, in whole kobo.');
const isoDate = z.iso.date({ message: 'Enter a date like 2026-09-14.' });

/** A payment saved on the PC: every id, and the receipt number, were chosen there. */
export const recordPaymentPayload = z.object({
  paymentId: id,
  ledgerEntryId: id,
  cashMovementId: id,
  studentId: id,
  termId: id,
  moneyAccountId: id,
  amountKobo: koboText,
  postedOn: isoDate,
  method: z.enum(['bank_transfer', 'cash', 'pos']),
  reference: z.string().trim().max(100).default(''),
  payerName: z.string().trim().max(120).nullable().default(null),
  receiptNo: z.string().max(20),
  // Set when the accountant saved despite a duplicate or a likely repeat on the PC (rules §6).
  overrideReason: z.string().trim().max(500).nullable().default(null),
  overrodePaymentIds: z.array(id).max(20).default([]),
});

/** An Admin cancels a payment the server refused; its receipt number is kept (docs/06 §4). */
export const cancelRefusedPaymentPayload = z.object({
  paymentId: id,
  receiptNo: z.string().max(20),
  reason: z.string().trim().min(1, 'Say why the payment is cancelled.').max(500),
});

/** An Admin records what they found about a sync flag (docs/06 §7). */
export const resolveFlagRequest = z.object({
  resolution: z.string().trim().min(1, 'Say what you found.').max(500),
});

const signedKoboText = z.string().regex(/^-?(0|[1-9]\d*)$/, 'Enter the amount in whole kobo.');
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `At most ${max} characters.`)
    .nullable()
    .default(null)
    .transform((value) => (value === '' ? null : value));

/** An expense saved on the PC (rules §10): the record and its money out. */
export const recordExpensePayload = z.object({
  expenseId: id,
  cashMovementId: id,
  categoryId: id,
  moneyAccountId: id,
  amountKobo: koboText,
  postedOn: isoDate,
  payee: optionalText(120),
  description: optionalText(500),
  // "This is an asset" (rules §12): the asset it creates, and the money goes out as an asset
  // purchase, not a running cost.
  asset: expenseAssetPart.nullable().default(null),
});

/** Other income saved on the PC: the record and its money in. */
export const recordIncomePayload = z.object({
  incomeId: id,
  cashMovementId: id,
  categoryId: id,
  moneyAccountId: id,
  amountKobo: koboText,
  postedOn: isoDate,
  payer: optionalText(120),
  description: optionalText(500),
});

/** Money moved between two of the school's accounts: one movement out, one in (rules §10). */
export const recordTransferPayload = z
  .object({
    transferId: id,
    outMovementId: id,
    inMovementId: id,
    fromAccountId: id,
    toAccountId: id,
    amountKobo: koboText,
    postedOn: isoDate,
  })
  .refine((transfer) => transfer.fromAccountId !== transfer.toAccountId, {
    message: 'Choose two different accounts.',
    path: ['toAccountId'],
  });

export const STATEMENT_LINES_MAX = 5000;

/**
 * A bank statement read on the PC and sent to POST /bank/statements (online only, security
 * review S5). Its lines are a checklist: they change no balance.
 */
export const importStatementPayload = z.object({
  importId: id,
  moneyAccountId: id,
  fileName: z.string().trim().min(1).max(200),
  lines: z
    .array(
      z.object({
        lineId: id,
        postedOn: isoDate,
        narration: z.string().max(500),
        reference: z.string().max(100),
        direction: z.enum(['in', 'out']),
        amountKobo: koboText,
      }),
    )
    .min(1, 'The statement has no lines to import.')
    .max(STATEMENT_LINES_MAX, `A statement can have at most ${STATEMENT_LINES_MAX} lines.`),
});

export const MATCH_SOURCES = [
  'payment',
  'other_income',
  'expense',
  'transfer',
  'payroll',
  'refund',
] as const;

/**
 * A statement line matched to records that add up to its amount. For a transfer, sourceId is
 * the cash movement of the side on this account: a transfer between two banks is on both
 * statements.
 */
export const matchStatementLinePayload = z.object({
  lineId: id,
  matches: z
    .array(z.object({ matchId: id, sourceType: z.enum(MATCH_SOURCES), sourceId: id }))
    .min(1, 'Choose at least one record to match.')
    .max(50),
});

export const skipStatementLinePayload = z.object({
  lineId: id,
  reason: z.string().trim().min(1, 'Say why this line is skipped.').max(500),
});

/** A month's reconciliation of one bank account: saved once, then locked (rules §10). */
export const saveReconciliationPayload = z.object({
  reconciliationId: id,
  moneyAccountId: id,
  // The first day of the month reconciled.
  month: isoDate.refine((month) => month.endsWith('-01'), 'A month starts on the 1st.'),
  statementBalanceKobo: signedKoboText,
  // The app's balance at the end of the month as this PC saw it; the server checks it.
  appBalanceKobo: signedKoboText,
  note: optionalText(500),
});

/** Every report an office PC can export (docs/09); the ids match packages/reports. */
export const EXPORT_REPORTS = [
  'debtors',
  'daily-collections',
  'term-fees',
  'discounts',
  'credit',
  'payroll',
  'expenses',
  'other-income',
  'bank-cash',
  'stock',
  'assets',
  'income-expenditure',
  // John, 10 Dec 2026.
  'miscellaneous',
  'audit-log',
] as const;

/** How a report or list left the app. */
export const EXPORT_KINDS = ['print', 'pdf', 'excel', 'csv'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

/**
 * CLAUDE.md rule 13: an export made on a PC, so the server logs it (John, 6 Dec 2026). Queued
 * before the file is made, so an export offline is logged at the next sync.
 */
export const recordExportPayload = z.object({
  exportId: id,
  report: z.enum(EXPORT_REPORTS),
  // The filters in words, as on the file: "JSS 1 · owes at least ₦50,000".
  shows: z.string().trim().min(1).max(300),
  rowCount: z.number().int().min(0).max(100_000),
  totalKobo: z.string().regex(/^(0|[1-9]\d*)$/, 'Enter the amount in whole kobo.'),
  // Printed, saved as PDF, or downloaded as Excel or CSV (docs/09 §1; CSV added by John,
  // 9 Dec 2026). Older PCs sent only Excel.
  kind: z.enum(EXPORT_KINDS).default('excel'),
});

/**
 * Start new term, made on an Admin's office PC with no internet (John, 7 Dec 2026; docs/06 §3).
 * The server works the plan out again from its own data (packages/reports term-plan), so only
 * the ids the PC chose travel, with a fingerprint of the plan it showed the Admin: the same
 * fingerprint means the same bills, line for line. `before` is for this PC alone: what each
 * student was, so the start can be taken back if the server says so.
 */
export const startTermPayload = z.object({
  termId: id,
  closesTermId: id.nullable(),
  fingerprint: z.string().regex(/^[0-9a-f]{16}$/),
  expectedTotalKobo: signedKoboText,
  billCount: z.number().int().min(0).max(100_000),
  bills: z
    .array(
      z.object({
        studentId: id,
        billId: id,
        classHistoryId: id,
        // Each line's id and its ledger entry's id, in the order the plan posts them.
        lines: z.array(z.tuple([id, id])).max(200),
      }),
    )
    .max(20_000),
  newNumbers: z
    .array(z.object({ studentId: id, to: z.string().max(40), previousId: id }))
    .max(20_000),
  // The id of each sign-up carried on, in the plan's order (rules §4, John, 1 Jan 2027).
  carried: z.array(id).max(100_000).default([]),
  before: z
    .array(
      z.object({
        studentId: id,
        classId: id,
        status: z.string().max(20),
        admissionNo: z.string().max(40),
        leftOn: isoDate.nullable(),
      }),
    )
    .max(20_000)
    .default([]),
});

export type StartTermPayload = z.infer<typeof startTermPayload>;

export const SYNC_ACTIONS = [
  'payment.record',
  'receipt.cancel_refused',
  'student.add',
  'student.edit',
  'expense.record',
  'income.record',
  'transfer.record',
  // Bank statements and reconciliations are not queued: they are saved online, by an Admin
  // (security review S5), through /bank on the API.
  'discount.apply',
  'optional_item.add',
  'optional_item.remove',
  'student.withdraw',
  'write_off.request',
  'export.record',
  'payroll.start',
  'payroll.adjust',
  'payroll.adjustment_remove',
  'payroll.submit',
  'payroll.mark_paid',
  'staff_loan.add',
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
  'term.start',
] as const;
export type SyncAction = (typeof SYNC_ACTIONS)[number];

/** The permission each queue action needs (permissions.ts), checked again for its author. */
export const SYNC_ACTION_PERMISSION: Readonly<Record<SyncAction, Action>> = {
  'payment.record': 'payment.record',
  'receipt.cancel_refused': 'receipt.cancel_refused',
  'student.add': 'student.add',
  'student.edit': 'student.edit',
  'expense.record': 'expense.record',
  // One permission covers both: "Record an expense or other income".
  'income.record': 'expense.record',
  'transfer.record': 'transfer.record',
  // Below the threshold it is done at once; above it, or a waiver, it becomes a request for
  // discount.apply_large, which every role that can apply a small one may ask for.
  'discount.apply': 'discount.apply_small',
  'optional_item.add': 'student.optional_items',
  // Always a request (John, 1 Jan 2027): an Admin or the Proprietor decides.
  'optional_item.remove': 'student.optional_item_remove',
  'student.withdraw': 'student.withdraw',
  // Every role that may ask for a write-off may save the request; only the Proprietor decides.
  'write_off.request': 'debt.write_off',
  // "View and export reports": anyone who may export may have the export logged.
  'export.record': 'report.view',
  // Salaries (John, 6 Dec 2026): everything but setup works offline.
  'payroll.start': 'payroll.prepare',
  'payroll.adjust': 'payroll.prepare',
  'payroll.adjustment_remove': 'payroll.prepare',
  'payroll.submit': 'payroll.submit',
  'payroll.mark_paid': 'payroll.mark_paid',
  // An accountant's is a request the Proprietor decides; an Admin's is done at once.
  'staff_loan.add': 'staff_loan.add',
  // Stock and assets (John, 6 Dec 2026): everything but setup works offline.
  'stock.purchase': 'stock.purchase',
  'stock.issue': 'stock.sell',
  'stock.sell': 'stock.sell',
  // Below the threshold it is done at once; above it, a request for stock.adjust_large.
  'stock.adjust': 'stock.adjust_small',
  'stock_count.start': 'stock.count',
  'stock_count.save': 'stock.count',
  'stock_count.post': 'stock.count',
  'asset.add': 'asset.edit',
  'asset.edit': 'asset.edit',
  // Always a request: the Proprietor decides.
  'asset.dispose': 'asset.dispose',
  // Start new term on an Admin's office PC, offline (John, 7 Dec 2026).
  'term.start': 'term.manage',
};

export const uploadEntry = z.object({
  // The queue entry's own UUIDv7: sending it twice has no extra effect.
  id,
  action: z.enum(SYNC_ACTIONS),
  authorId: id,
  madeAt: z.iso.datetime({ offset: true }),
  payload: z.unknown(),
});

export const UPLOAD_BATCH_MAX = 50;

export const uploadRequest = z.object({
  entries: z.array(uploadEntry).min(1).max(UPLOAD_BATCH_MAX),
});

export type RecordPaymentPayload = z.infer<typeof recordPaymentPayload>;
export type CancelRefusedPaymentPayload = z.infer<typeof cancelRefusedPaymentPayload>;
export type RecordExpensePayload = z.infer<typeof recordExpensePayload>;
export type RecordIncomePayload = z.infer<typeof recordIncomePayload>;
export type RecordTransferPayload = z.infer<typeof recordTransferPayload>;
export type ImportStatementPayload = z.infer<typeof importStatementPayload>;
export type MatchStatementLinePayload = z.infer<typeof matchStatementLinePayload>;
export type SkipStatementLinePayload = z.infer<typeof skipStatementLinePayload>;
export type SaveReconciliationPayload = z.infer<typeof saveReconciliationPayload>;
export type RecordExportPayload = z.infer<typeof recordExportPayload>;
/** What a screen passes: the kind may be left out on an Excel export. */
export type RecordExportInput = z.input<typeof recordExportPayload>;
export type UploadEntry = z.infer<typeof uploadEntry>;

export type UploadResult =
  | { readonly id: string; readonly status: 'accepted' }
  | { readonly id: string; readonly status: 'flagged' | 'refused'; readonly reason: string }
  /**
   * Not taken yet, and nothing kept on the server: the record was made by someone other than
   * the person signed in, so it stays on the PC until its author signs in there (security
   * review S1). Every record after it in the same upload waits too, so none jumps the queue.
   */
  | { readonly id: string; readonly status: 'waiting'; readonly reason: string };

/** One page of a download (docs/06 §5). Every value is text or null; SYNC_TABLES says how to read it. */
export interface DownloadPage {
  readonly tables: readonly {
    readonly name: string;
    readonly rows: readonly (string | null)[][];
  }[];
  readonly removed: readonly { readonly table: string; readonly id: string }[];
  /** Pass back to get the next page. */
  readonly cursor: string;
  /** False on the last page: the PC is up to date as of when this download started. */
  readonly more: boolean;
}
