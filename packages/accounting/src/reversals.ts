import type { IsoDate } from './dates.js';
import {
  CLOSED_TERM_REVERSAL_APPROVER,
  PAYMENT_REVERSAL_APPROVER,
  type Approver,
} from './defaults.js';
import { reversedEntryIds, type LedgerEntry, type LedgerEntryDraft } from './ledger.js';
import { isBlank, ok, refuse, type Result } from './result.js';

export type TermStatus = 'planned' | 'open' | 'closed';

function statusOf(termStatus: ReadonlyMap<string, TermStatus>, termId: string): TermStatus {
  const status = termStatus.get(termId);
  if (status === undefined) throw new RangeError(`No status is known for term ${termId}.`);
  return status;
}

/**
 * Rules §8: cancels a wrong entry with a new entry for the opposite amount, linked to the
 * original, with a required reason. The reversal is posted on today's date in the open
 * term, so a closed term's figures never change.
 */
export function reverseEntry(input: {
  original: LedgerEntry;
  /** All of the student's entries, to check the original is not already reversed. */
  studentEntries: readonly LedgerEntry[];
  reason: string;
  /** Today, passed in. */
  postedOn: IsoDate;
  openTermId: string;
  termStatus: ReadonlyMap<string, TermStatus>;
}): Result<{ entry: LedgerEntryDraft; approver: Approver | null; priorTermAdjustment: boolean }> {
  const { original } = input;
  const originalStatus = statusOf(input.termStatus, original.termId);

  if (isBlank(input.reason)) {
    return refuse('reason_required', 'Enter the reason for the reversal.');
  }
  if (original.entryType === 'reversal') {
    return refuse(
      'cannot_reverse_reversal',
      'A reversal cannot be reversed. Post the right entry again instead.',
    );
  }
  if (reversedEntryIds(input.studentEntries).has(original.id)) {
    return refuse('already_reversed', 'This entry has already been reversed.');
  }

  const closed = originalStatus === 'closed';
  let approver: Approver | null = null;
  if (closed) approver = CLOSED_TERM_REVERSAL_APPROVER;
  else if (original.entryType === 'payment') approver = PAYMENT_REVERSAL_APPROVER;

  return ok({
    entry: {
      termId: input.openTermId,
      entryType: 'reversal',
      amountKobo: -original.amountKobo,
      postedOn: input.postedOn,
      reversesEntryId: original.id,
      reason: input.reason.trim(),
    },
    approver,
    priorTermAdjustment: closed,
  });
}

/**
 * Rules §8: a prior-term adjustment is a reversal in the open term whose original belongs
 * to a closed term. Worked out from the two entries; nothing extra is stored.
 */
export function isPriorTermAdjustment(
  entry: Pick<LedgerEntry, 'entryType' | 'termId' | 'reversesEntryId'>,
  original: Pick<LedgerEntry, 'id' | 'termId'>,
  termStatus: ReadonlyMap<string, TermStatus>,
): boolean {
  return (
    entry.entryType === 'reversal' &&
    entry.reversesEntryId === original.id &&
    entry.termId !== original.termId &&
    termStatus.get(original.termId) === 'closed'
  );
}
