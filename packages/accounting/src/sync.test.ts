import { describe, expect, it } from 'vitest';
import {
  checkPaymentTerm,
  duplicatesFoundOnSync,
  nextReceiptSequence,
  parseReceiptNo,
} from './sync.js';

describe('parseReceiptNo', () => {
  it('reads the PC letter and its sequence', () => {
    expect(parseReceiptNo('A-000123')).toEqual({ prefix: 'A', sequence: 123 });
    expect(parseReceiptNo('AB-1234567')).toEqual({ prefix: 'AB', sequence: 1234567 });
  });

  it('refuses anything formatReceiptNo would not make', () => {
    for (const text of [
      'A-123',
      'a-000123',
      'A000123',
      'A-000000',
      '-000001',
      'A-00012x',
      'A-9007199254740993',
    ]) {
      expect(parseReceiptNo(text)).toBeNull();
    }
  });
});

describe('nextReceiptSequence (docs/06 §6; John, 4 Dec 2026: no jump after a wipe)', () => {
  it('carries on from whichever is higher, the PC or the server', () => {
    expect(nextReceiptSequence({ local: 42, serverNext: 40 })).toBe(42);
    expect(nextReceiptSequence({ local: 1, serverNext: 124 })).toBe(124);
  });

  it('starts at 1 on a PC that has never issued a receipt', () => {
    expect(nextReceiptSequence({ local: null, serverNext: 1 })).toBe(1);
  });
});

describe('checkPaymentTerm', () => {
  it('accepts a payment posted in the open term', () => {
    expect(checkPaymentTerm('open')).toEqual({ ok: true, value: true });
  });

  it('refuses one whose term closed before it was sent', () => {
    expect(checkPaymentTerm('closed')).toMatchObject({
      ok: false,
      refusal: { code: 'term_closed', message: expect.stringContaining('closed before') },
    });
  });

  it('refuses a term that has not started or does not exist', () => {
    expect(checkPaymentTerm('planned')).toMatchObject({
      ok: false,
      refusal: { code: 'term_not_open' },
    });
    expect(checkPaymentTerm(undefined)).toMatchObject({
      ok: false,
      refusal: { code: 'term_not_open' },
    });
  });
});

describe('duplicatesFoundOnSync (rules §6)', () => {
  const saved = [
    { id: 'p1', moneyAccountId: 'gtb', referenceNormalized: 'FT2309AB' },
    { id: 'p2', moneyAccountId: 'access', referenceNormalized: 'FT2309AB' },
  ];

  it('finds a payment another PC saved with the same reference into the same account', () => {
    expect(
      duplicatesFoundOnSync({
        moneyAccountId: 'gtb',
        reference: 'ft 2309ab',
        overrodeIds: [],
        saved,
      }),
    ).toEqual(['p1']);
  });

  it('finds nothing for another account or a blank reference', () => {
    expect(
      duplicatesFoundOnSync({
        moneyAccountId: 'zenith',
        reference: 'FT2309AB',
        overrodeIds: [],
        saved,
      }),
    ).toEqual([]);
    expect(
      duplicatesFoundOnSync({ moneyAccountId: 'gtb', reference: '  ', overrodeIds: [], saved }),
    ).toEqual([]);
  });

  it('leaves out payments the accountant already saw and explained when saving', () => {
    expect(
      duplicatesFoundOnSync({
        moneyAccountId: 'gtb',
        reference: 'FT2309AB',
        overrodeIds: ['p1'],
        saved,
      }),
    ).toEqual([]);
  });
});
