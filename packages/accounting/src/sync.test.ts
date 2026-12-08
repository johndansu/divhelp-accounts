import { describe, expect, it } from 'vitest';
import {
  checkPaymentTerm,
  duplicatesFoundOnSync,
  latestEditWins,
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
  it('posts a payment in its own term while that term is open', () => {
    expect(checkPaymentTerm({ id: 't1', status: 'open' }, 't1')).toEqual({ ok: true, value: 't1' });
  });

  it('posts one whose term closed before it arrived in the open term (John, 7 Dec 2026)', () => {
    // A PC that had not heard of the new term took it in the old one; its date stands.
    expect(checkPaymentTerm({ id: 't1', status: 'closed' }, 't2')).toEqual({
      ok: true,
      value: 't2',
    });
  });

  it('refuses one whose term closed when no term is open', () => {
    expect(checkPaymentTerm({ id: 't1', status: 'closed' }, null)).toMatchObject({
      ok: false,
      refusal: { code: 'term_closed', message: expect.stringContaining('closed before') },
    });
  });

  it('refuses a term that has not started or does not exist', () => {
    expect(checkPaymentTerm({ id: 't3', status: 'planned' }, 't2')).toMatchObject({
      ok: false,
      refusal: { code: 'term_not_open' },
    });
    expect(checkPaymentTerm(undefined, 't2')).toMatchObject({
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

describe('latestEditWins (docs/06 §8: the latest edit wins, field by field)', () => {
  const at = (time: string) => new Date(`2026-09-14T${time}:00Z`);

  it('applies every field nobody has edited since it was created', () => {
    expect(
      latestEditWins({
        fields: ['phone', 'classId'],
        editedAt: at('10:00'),
        lastEdited: new Map(),
      }),
    ).toEqual({ apply: ['phone', 'classId'], keep: [] });
  });

  it("Ada's phone and Bola's class both survive; an older edit to a newer field is kept out", () => {
    // Bola changed the class at 10:05 and that reached the server first. Ada's edit was
    // made at 10:00 on a PC that was offline: her phone number is new, her class is older.
    const lastEdited = new Map([['classId', at('10:05')]]);
    expect(
      latestEditWins({ fields: ['phone', 'classId'], editedAt: at('10:00'), lastEdited }),
    ).toEqual({ apply: ['phone'], keep: ['classId'] });
  });

  it('a later edit replaces an earlier one, and the same moment counts as later', () => {
    const lastEdited = new Map([['phone', at('10:00')]]);
    expect(latestEditWins({ fields: ['phone'], editedAt: at('10:01'), lastEdited }).apply).toEqual([
      'phone',
    ]);
    expect(latestEditWins({ fields: ['phone'], editedAt: at('10:00'), lastEdited }).apply).toEqual([
      'phone',
    ]);
  });
});
