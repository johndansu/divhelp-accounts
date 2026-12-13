import { describe, expect, it } from 'vitest';
import {
  assertEntrySign,
  balanceAsOf,
  balanceStatus,
  broughtForward,
  ledgerBalance,
  reversedEntryIds,
  type LedgerEntry,
} from './ledger.js';

function entry(
  partial: Partial<LedgerEntry> & Pick<LedgerEntry, 'entryType' | 'amountKobo'>,
): LedgerEntry {
  return { id: partial.id ?? 'e', termId: 't1', postedOn: '2026-09-08', ...partial };
}

describe('broughtForward (rules §4)', () => {
  it('is every entry outside the term: arrears owed, or credit as a negative', () => {
    const entries = [
      entry({ id: 'old', entryType: 'opening_balance', amountKobo: 2_000_000n, termId: 't0' }),
      entry({ id: 'paid', entryType: 'payment', amountKobo: -500_000n, termId: 't0' }),
      entry({ id: 'now', entryType: 'charge', amountKobo: 17_800_000n, termId: 't1' }),
    ];
    expect(broughtForward(entries, 't1')).toBe(1_500_000n);
    expect(
      broughtForward(
        [entry({ id: 'over', entryType: 'payment', amountKobo: -300_000n, termId: 't0' })],
        't1',
      ),
    ).toBe(-300_000n);
  });

  it('is zero for a new student', () => {
    expect(broughtForward([], 't1')).toBe(0n);
  });
});

describe('ledgerBalance', () => {
  it('is the sum of the entries (docs/11 L1)', () => {
    const entries = [
      entry({ id: 'c', entryType: 'charge', amountKobo: 17_800_000n }),
      entry({ id: 'p', entryType: 'payment', amountKobo: -10_000_000n }),
    ];
    expect(ledgerBalance(entries)).toBe(7_800_000n);
  });

  it('is zero with no entries', () => {
    expect(ledgerBalance([])).toBe(0n);
  });
});

describe('balanceStatus', () => {
  it('reads owes, paid or credit (docs/11 L1 to L3)', () => {
    expect(balanceStatus(7_800_000n)).toEqual({ kind: 'owes', amountKobo: 7_800_000n });
    expect(balanceStatus(0n)).toEqual({ kind: 'paid', amountKobo: 0n });
    expect(balanceStatus(-500_000n)).toEqual({ kind: 'credit', amountKobo: 500_000n });
  });
});

describe('balanceAsOf', () => {
  it('only counts entries posted on or before the date', () => {
    const entries = [
      entry({ id: 'c', entryType: 'charge', amountKobo: 100n, postedOn: '2026-09-01' }),
      entry({ id: 'p', entryType: 'payment', amountKobo: -40n, postedOn: '2026-09-08' }),
      entry({ id: 'q', entryType: 'payment', amountKobo: -60n, postedOn: '2026-09-09' }),
    ];
    expect(balanceAsOf(entries, '2026-09-08')).toBe(60n);
    expect(balanceAsOf(entries, '2026-08-31')).toBe(0n);
  });
});

describe('reversedEntryIds', () => {
  it('lists every entry that has a reversal', () => {
    const entries = [
      entry({ id: 'p', entryType: 'payment', amountKobo: -100n }),
      entry({ id: 'r', entryType: 'reversal', amountKobo: 100n, reversesEntryId: 'p' }),
      entry({ id: 'q', entryType: 'payment', amountKobo: -50n }),
    ];
    expect([...reversedEntryIds(entries)]).toEqual(['p']);
  });
});

describe('assertEntrySign', () => {
  it.each([
    ['charge', 1n],
    ['discount', -1n],
    ['payment', -1n],
    ['credit_transfer_out', 1n],
    ['credit_transfer_in', -1n],
    ['refund', 1n],
    ['write_off', -1n],
  ] as const)('accepts a %s with the sign from rules §2', (entryType, sign) => {
    expect(() => assertEntrySign(entry({ entryType, amountKobo: 100n * sign }))).not.toThrow();
    expect(() => assertEntrySign(entry({ entryType, amountKobo: -100n * sign }))).toThrow(
      RangeError,
    );
  });

  it('accepts an opening balance of either sign, with no fee item (John, 9 Dec 2026)', () => {
    expect(() =>
      assertEntrySign(entry({ entryType: 'opening_balance', amountKobo: 100n })),
    ).not.toThrow();
    expect(() =>
      assertEntrySign(entry({ entryType: 'opening_balance', amountKobo: -100n })),
    ).not.toThrow();
    expect(() =>
      assertEntrySign(
        entry({ entryType: 'opening_balance', amountKobo: 100n, feeItemId: 'tuition' }),
      ),
    ).toThrow(RangeError);
    expect(() => assertEntrySign(entry({ entryType: 'opening_balance', amountKobo: 0n }))).toThrow(
      RangeError,
    );
  });

  it('refuses a zero amount', () => {
    expect(() => assertEntrySign(entry({ entryType: 'charge', amountKobo: 0n }))).toThrow(
      RangeError,
    );
  });

  it('wants a reversal to be the exact opposite of its original', () => {
    const original = entry({ id: 'p', entryType: 'payment', amountKobo: -100n });
    const reversal = entry({
      id: 'r',
      entryType: 'reversal',
      amountKobo: 100n,
      reversesEntryId: 'p',
    });
    expect(() => assertEntrySign(reversal, original)).not.toThrow();
    expect(() => assertEntrySign({ ...reversal, amountKobo: 90n }, original)).toThrow(RangeError);
    expect(() => assertEntrySign(reversal)).toThrow(RangeError);
    expect(() => assertEntrySign(reversal, { ...original, id: 'other' })).toThrow(RangeError);
  });
});
