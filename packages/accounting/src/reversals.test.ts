import { describe, expect, it } from 'vitest';
import type { LedgerEntry } from './ledger.js';
import { isPriorTermAdjustment, reverseEntry, type TermStatus } from './reversals.js';

const termStatus = new Map<string, TermStatus>([
  ['t0', 'closed'],
  ['t1', 'open'],
]);

const payment: LedgerEntry = {
  id: 'pay',
  termId: 't1',
  entryType: 'payment',
  amountKobo: -10_000_000n,
  postedOn: '2026-09-08',
};

function reverse(original: LedgerEntry, entries: LedgerEntry[], reason = 'Wrong student') {
  return reverseEntry({
    original,
    studentEntries: entries,
    reason,
    postedOn: '2027-01-15',
    openTermId: 't1',
    termStatus,
  });
}

describe('reverseEntry', () => {
  it('R1: posts the opposite amount, linked, with the reason; payments need Admin', () => {
    const result = reverse(payment, [payment]);
    expect(result).toEqual({
      ok: true,
      value: {
        entry: {
          termId: 't1',
          entryType: 'reversal',
          amountKobo: 10_000_000n,
          postedOn: '2027-01-15',
          reversesEntryId: 'pay',
          reason: 'Wrong student',
        },
        approver: 'admin',
        priorTermAdjustment: false,
      },
    });
  });

  it('R2: an entry is reversed once only', () => {
    const reversal: LedgerEntry = {
      id: 'rev',
      termId: 't1',
      entryType: 'reversal',
      amountKobo: 10_000_000n,
      postedOn: '2026-09-09',
      reversesEntryId: 'pay',
    };
    expect(reverse(payment, [payment, reversal])).toMatchObject({
      ok: false,
      refusal: { code: 'already_reversed' },
    });
    // A reversal cannot itself be reversed (defaults.ts, note 5).
    expect(reverse(reversal, [payment, reversal])).toMatchObject({
      ok: false,
      refusal: { code: 'cannot_reverse_reversal' },
    });
  });

  it('R3: a reason is required', () => {
    expect(reverse(payment, [payment], '  ')).toMatchObject({
      ok: false,
      refusal: { code: 'reason_required' },
    });
  });

  it('R4: a closed-term entry is reversed today, in the open term, with Proprietor approval', () => {
    const old: LedgerEntry = { ...payment, id: 'old', termId: 't0', postedOn: '2026-05-01' };
    const result = reverse(old, [old]);
    expect(result).toMatchObject({
      ok: true,
      value: {
        entry: { termId: 't1', postedOn: '2027-01-15', amountKobo: 10_000_000n },
        approver: 'proprietor',
        priorTermAdjustment: true,
      },
    });
  });

  it('needs no approval to reverse a charge in the open term', () => {
    const charge: LedgerEntry = { ...payment, id: 'c', entryType: 'charge', amountKobo: 500n };
    expect(reverse(charge, [charge])).toMatchObject({
      ok: true,
      value: { approver: null, entry: { amountKobo: -500n } },
    });
  });

  it('refuses a term it does not know', () => {
    const odd: LedgerEntry = { ...payment, termId: 'mystery' };
    expect(() => reverse(odd, [odd])).toThrow(RangeError);
  });
});

describe('isPriorTermAdjustment', () => {
  it('is a reversal in the open term of an entry from a closed term', () => {
    const old: LedgerEntry = { ...payment, id: 'old', termId: 't0' };
    const reversal: LedgerEntry = {
      id: 'r',
      termId: 't1',
      entryType: 'reversal',
      amountKobo: 10_000_000n,
      postedOn: '2027-01-15',
      reversesEntryId: 'old',
    };
    expect(isPriorTermAdjustment(reversal, old, termStatus)).toBe(true);
    expect(
      isPriorTermAdjustment({ ...reversal, reversesEntryId: 'pay' }, payment, termStatus),
    ).toBe(false);
    expect(isPriorTermAdjustment(payment, old, termStatus)).toBe(false);
  });
});
