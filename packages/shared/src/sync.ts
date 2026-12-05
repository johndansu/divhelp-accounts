import { z } from 'zod';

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
  // Set when the accountant saved despite a duplicate already on the PC (rules §6).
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

// Each is also the permission it needs (permissions.ts), checked again for the entry's author.
export const SYNC_ACTIONS = [
  'payment.record',
  'receipt.cancel_refused',
  'student.add',
  'student.edit',
] as const;
export type SyncAction = (typeof SYNC_ACTIONS)[number];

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
export type UploadEntry = z.infer<typeof uploadEntry>;

export type UploadResult =
  | { readonly id: string; readonly status: 'accepted' }
  | { readonly id: string; readonly status: 'flagged' | 'refused'; readonly reason: string };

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
