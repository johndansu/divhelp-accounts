import { RECEIPT_MIN_DIGITS } from './defaults.js';
import { normalizeReference } from './payments.js';
import { ok, refuse, type Result } from './result.js';
import type { TermStatus } from './reversals.js';

// The rules a payment saved offline is checked against again when it reaches the server
// (docs/06-offline-sync.md). The PC applies the same rules before saving.

const RECEIPT_NO = new RegExp(`^([A-Z]+)-(\\d{${RECEIPT_MIN_DIGITS},})$`);

/** The reverse of formatReceiptNo: "A-000123" is PC A's receipt 123. */
export function parseReceiptNo(receiptNo: string): { prefix: string; sequence: number } | null {
  const match = RECEIPT_NO.exec(receiptNo);
  if (match === null) return null;
  const sequence = Number.parseInt(match[2] as string, 10);
  if (!Number.isSafeInteger(sequence) || sequence < 1) return null;
  return { prefix: match[1] as string, sequence };
}

/**
 * docs/06 §6: a PC carries on from its own next number, or the server's if that is higher,
 * as it is after the PC's storage was wiped. No jump and no reuse of a number the server
 * has seen (John, 4 Dec 2026).
 */
export function nextReceiptSequence(input: { local: number | null; serverNext: number }): number {
  return Math.max(input.local ?? 1, input.serverNext);
}

/**
 * Rules §3 and §9: the term a payment from a PC is posted in. A term may close while a PC is
 * offline; a payment taken in it before that PC heard of the new term goes in the open term,
 * dated as taken (John, 7 Dec 2026), so the closed term's figures never move (rules §8).
 */
export function checkPaymentTerm(
  term: { readonly id: string; readonly status: TermStatus } | undefined,
  openTermId: string | null,
): Result<string> {
  if (term?.status === 'open') return ok(term.id);
  if (term?.status === 'closed' && openTermId !== null) return ok(openTermId);
  if (term?.status === 'closed') {
    return refuse(
      'term_closed',
      'The term was closed before this payment was sent. Ask an Admin to check it.',
    );
  }
  return refuse('term_not_open', 'This payment is for a term that is not open.');
}

/**
 * Rules §6: a duplicate reference found when a payment syncs (two PCs entered it offline) is
 * kept and flagged for Admin review. Payments the accountant already saw on the PC and
 * explained with an override reason are not flagged again.
 */
export function duplicatesFoundOnSync(input: {
  moneyAccountId: string;
  reference: string;
  overrodeIds: readonly string[];
  saved: readonly { id: string; moneyAccountId: string; referenceNormalized: string }[];
}): string[] {
  const reference = normalizeReference(input.reference);
  if (reference === '') return [];
  return input.saved
    .filter(
      (payment) =>
        payment.moneyAccountId === input.moneyAccountId &&
        payment.referenceNormalized === reference &&
        !input.overrodeIds.includes(payment.id),
    )
    .map((payment) => payment.id);
}

/**
 * docs/06 §8: records that can be edited offline (student details, guardians) take the
 * latest edit field by field. An edit carries only the fields it changed; a field edited
 * more recently than this edit keeps its value. editedAt is the time the edit was made on
 * the PC, already capped at the server's clock.
 */
export function latestEditWins(input: {
  fields: readonly string[];
  editedAt: Date;
  /** When each field was last changed by an edit the server accepted. */
  lastEdited: ReadonlyMap<string, Date>;
}): { apply: string[]; keep: string[] } {
  const apply: string[] = [];
  const keep: string[] = [];
  for (const field of input.fields) {
    const last = input.lastEdited.get(field);
    (last !== undefined && last.getTime() > input.editedAt.getTime() ? keep : apply).push(field);
  }
  return { apply, keep };
}
