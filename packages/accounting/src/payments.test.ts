import { describe, expect, it } from 'vitest';
import {
  checkDuplicateReference,
  checkLikelyRepeat,
  formatReceiptNo,
  normalizeReference,
  paymentEntry,
  paymentOutcome,
} from './payments.js';

describe('normalizeReference', () => {
  it('P1: drops spaces and ignores case', () => {
    expect(normalizeReference(' ft 2309 ab ')).toBe('FT2309AB');
    expect(normalizeReference('ft\t2309\nab')).toBe('FT2309AB');
  });
});

describe('checkDuplicateReference', () => {
  const existing = [{ moneyAccountId: 'gtb-fees', referenceNormalized: 'FT2309AB' }];

  it('P2: blocks the same reference into the same account', () => {
    expect(
      checkDuplicateReference({ moneyAccountId: 'gtb-fees', reference: 'ft 2309ab', existing }),
    ).toMatchObject({ ok: false, refusal: { code: 'duplicate_reference' } });
  });

  it('P3: allows the same reference into a different account', () => {
    expect(
      checkDuplicateReference({ moneyAccountId: 'access', reference: 'ft 2309ab', existing }),
    ).toEqual({
      ok: true,
      value: { referenceNormalized: 'FT2309AB', duplicate: false, overrideReason: null },
    });
  });

  it('P4: saves with a reason, which is kept; a blank reason is not enough', () => {
    expect(
      checkDuplicateReference({
        moneyAccountId: 'gtb-fees',
        reference: 'ft 2309ab',
        existing,
        overrideReason: " It's a different payment ",
      }),
    ).toEqual({
      ok: true,
      value: {
        referenceNormalized: 'FT2309AB',
        duplicate: true,
        overrideReason: "It's a different payment",
      },
    });
    expect(
      checkDuplicateReference({
        moneyAccountId: 'gtb-fees',
        reference: 'ft 2309ab',
        existing,
        overrideReason: ' ',
      }),
    ).toMatchObject({ ok: false, refusal: { code: 'duplicate_reference' } });
  });

  it('never matches on an empty reference, such as cash with no teller number', () => {
    expect(
      checkDuplicateReference({
        moneyAccountId: 'cash',
        reference: '  ',
        existing: [{ moneyAccountId: 'cash', referenceNormalized: '' }],
      }),
    ).toMatchObject({ ok: true, value: { duplicate: false } });
  });
});

describe('checkLikelyRepeat', () => {
  // Rules §6, no reference: a bank SMS often has none, so the same student, account, amount
  // and day is the next best sign that a payment was entered twice.
  const earlier = {
    studentId: 'amina',
    moneyAccountId: 'gtb-fees',
    amountKobo: 5_000_000n,
    postedOn: '2026-11-26',
  };
  const same = { ...earlier, existing: [earlier] };

  it('warns about the same student, account, amount and day', () => {
    expect(checkLikelyRepeat(same)).toMatchObject({
      ok: false,
      refusal: { code: 'likely_repeat' },
    });
  });

  it('saves with a reason, which is kept trimmed; a blank reason is not enough', () => {
    expect(checkLikelyRepeat({ ...same, overrideReason: ' Paid twice: two receipts ' })).toEqual({
      ok: true,
      value: { repeat: true, overrideReason: 'Paid twice: two receipts' },
    });
    expect(checkLikelyRepeat({ ...same, overrideReason: '  ' })).toMatchObject({
      ok: false,
      refusal: { code: 'likely_repeat' },
    });
  });

  it.each([
    ['another student', { studentId: 'bola' }],
    ['another account', { moneyAccountId: 'access' }],
    ['another amount, even by one kobo', { amountKobo: 5_000_001n }],
    ['another day', { postedOn: '2026-11-27' }],
  ])('is not a repeat with %s', (_label, change) => {
    expect(checkLikelyRepeat({ ...same, ...change })).toEqual({
      ok: true,
      value: { repeat: false, overrideReason: null },
    });
  });

  it('is not a repeat when nothing has been recorded yet', () => {
    expect(checkLikelyRepeat({ ...earlier, existing: [] })).toEqual({
      ok: true,
      value: { repeat: false, overrideReason: null },
    });
  });
});

describe('formatReceiptNo', () => {
  it('P5: device prefix and a six-digit sequence', () => {
    expect(formatReceiptNo('A', 123)).toBe('A-000123');
    expect(formatReceiptNo('A', 1)).toBe('A-000001');
    expect(formatReceiptNo('B', 999_999)).toBe('B-999999');
  });

  it('carries on with seven digits past 999,999 (defaults.ts)', () => {
    expect(formatReceiptNo('A', 1_000_000)).toBe('A-1000000');
  });

  it.each([
    ['a', 1],
    ['', 1],
    ['A1', 1],
    ['A', 0],
    ['A', 1.5],
    ['A', -3],
  ])('refuses prefix "%s" with sequence %s', (prefix, sequence) => {
    expect(() => formatReceiptNo(prefix, sequence)).toThrow(RangeError);
  });
});

describe('paymentEntry', () => {
  it('posts the payment as a negative entry', () => {
    expect(paymentEntry({ amountKobo: 10_000_000n, postedOn: '2026-09-08', termId: 't1' })).toEqual(
      {
        ok: true,
        value: {
          termId: 't1',
          entryType: 'payment',
          amountKobo: -10_000_000n,
          postedOn: '2026-09-08',
        },
      },
    );
  });

  it('refuses ₦0 or less; part payments of any size are fine', () => {
    expect(paymentEntry({ amountKobo: 0n, postedOn: '2026-09-08', termId: 't1' })).toMatchObject({
      ok: false,
      refusal: { code: 'amount_not_positive' },
    });
    expect(paymentEntry({ amountKobo: 1n, postedOn: '2026-09-08', termId: 't1' }).ok).toBe(true);
  });
});

describe('paymentOutcome (rules §7: the excess stays as credit)', () => {
  const naira = (amount: bigint) => amount * 100n;

  it('worked example D: owes ₦45,000, pays ₦50,000, ₦5,000 is kept as credit', () => {
    expect(paymentOutcome({ balanceKobo: naira(45_000n), amountKobo: naira(50_000n) })).toEqual({
      balanceAfterKobo: -naira(5_000n),
      creditKeptKobo: naira(5_000n),
    });
  });

  it('a part payment or an exact payment keeps nothing as credit', () => {
    expect(paymentOutcome({ balanceKobo: naira(98_000n), amountKobo: naira(40_000n) })).toEqual({
      balanceAfterKobo: naira(58_000n),
      creditKeptKobo: 0n,
    });
    expect(paymentOutcome({ balanceKobo: 9_800_050n, amountKobo: 9_800_050n })).toEqual({
      balanceAfterKobo: 0n,
      creditKeptKobo: 0n,
    });
  });

  it('a student already in credit keeps the whole payment as credit', () => {
    expect(paymentOutcome({ balanceKobo: -naira(5_000n), amountKobo: naira(10_000n) })).toEqual({
      balanceAfterKobo: -naira(15_000n),
      creditKeptKobo: naira(10_000n),
    });
    expect(paymentOutcome({ balanceKobo: 0n, amountKobo: 1n })).toEqual({
      balanceAfterKobo: -1n,
      creditKeptKobo: 1n,
    });
  });
});
