import { describe, expect, it } from 'vitest';
import { daysBetween, monthBounds, previousMonth } from './dates.js';
import {
  narrationWords,
  suggestMatch,
  type CategoryHint,
  type LineToSuggest,
  type MatchCandidate,
  type StudentCandidate,
} from './statements.js';

const line: LineToSuggest = {
  moneyAccountId: 'gtb',
  direction: 'in',
  amountKobo: 10_000_000n,
  postedOn: '2026-11-10',
  reference: 'FT-1001',
  narration: 'NIP TRF FROM NGOZI OKAFOR FOR CHIDERA',
};

const record = (overrides: Partial<MatchCandidate> = {}): MatchCandidate => ({
  sourceType: 'payment',
  sourceId: 'p1',
  moneyAccountId: 'gtb',
  direction: 'in',
  amountKobo: 10_000_000n,
  postedOn: '2026-11-10',
  reference: null,
  ...overrides,
});

const chidera: StudentCandidate = {
  studentId: 'chidera',
  admissionNo: 'DHC/2023/114',
  names: ['Chidera', 'Okafor'],
  guardianNames: ['Ngozi Okafor'],
};
const emeka: StudentCandidate = {
  studentId: 'emeka',
  admissionNo: 'DHC/2024/031',
  names: ['Emeka', 'Kamsi', 'Okafor'],
  guardianNames: ['Ngozi Okafor'],
};

const suggest = (
  overrides: {
    line?: Partial<LineToSuggest>;
    candidates?: MatchCandidate[];
    students?: StudentCandidate[];
    categoryHints?: CategoryHint[];
  } = {},
) =>
  suggestMatch({
    line: { ...line, ...overrides.line },
    candidates: overrides.candidates ?? [],
    students: overrides.students ?? [],
    categoryHints: overrides.categoryHints ?? [],
  });

describe('a record already in the app', () => {
  it('is matched by the same reference and amount first, spaces and case ignored', () => {
    const candidates = [
      record({ sourceId: 'near', postedOn: '2026-11-10' }),
      record({ sourceId: 'same-ref', postedOn: '2026-11-01', reference: ' ft-10 01' }),
    ];
    expect(suggest({ candidates })).toEqual({
      kind: 'existing',
      sourceType: 'payment',
      sourceId: 'same-ref',
    });
  });

  it('otherwise by the same amount within three days, the nearest date first', () => {
    const candidates = [
      record({ sourceId: 'three', postedOn: '2026-11-13', reference: 'OTHER' }),
      record({ sourceId: 'one', postedOn: '2026-11-09' }),
      record({ sourceId: 'four', postedOn: '2026-11-14' }),
    ];
    expect(suggest({ candidates })).toMatchObject({ sourceId: 'one' });
    expect(suggest({ line: { reference: null }, candidates: [candidates[0]!] })).toMatchObject({
      sourceId: 'three',
    });
    expect(suggest({ candidates: [candidates[2]!] })).toBeNull();
  });

  it('must be on the same account, the same way, of a kind that fits, for the same amount', () => {
    const candidates = [
      record({ moneyAccountId: 'access' }),
      record({ direction: 'out', sourceType: 'expense' }),
      record({ sourceType: 'expense' }),
      record({ amountKobo: 1n }),
    ];
    expect(suggest({ candidates })).toBeNull();
  });

  it('includes the incoming side of a transfer for a cash deposit (John, 5 Dec 2026)', () => {
    expect(
      suggest({ line: { reference: '' }, candidates: [record({ sourceType: 'transfer' })] }),
    ).toMatchObject({ sourceType: 'transfer' });
  });
});

describe('money in: a new payment for the student the narration names', () => {
  it('finds the student by name, or by a parent who has only one child here', () => {
    expect(suggest({ students: [chidera] })).toEqual({ kind: 'new_payment', studentId: 'chidera' });
    expect(
      suggest({
        line: { narration: 'TRF FROM NGOZI OKAFOR' },
        students: [chidera, { ...emeka, guardianNames: [] }],
      }),
    ).toEqual({ kind: 'new_payment', studentId: 'chidera' });
  });

  it('prefers the admission number, then the full name, over a parent', () => {
    expect(
      suggest({
        line: { narration: 'FEES DHC/2024/031 NGOZI OKAFOR' },
        students: [emeka, chidera],
      }),
    ).toMatchObject({ studentId: 'emeka' });
    expect(
      suggest({
        line: { narration: 'EMEKA KAMSI OKAFOR' },
        students: [{ ...chidera, names: ['Emeka', 'Chukwu', 'Okafor'], studentId: 'other' }, emeka],
      }),
    ).toMatchObject({ studentId: 'emeka' });
  });

  it('suggests nothing when two students fit equally, or nobody does', () => {
    expect(
      suggest({ line: { narration: 'TRF FROM NGOZI OKAFOR' }, students: [chidera, emeka] }),
    ).toBeNull();
    expect(
      suggest({
        line: { narration: 'TRF FROM NGOZI OKAFOR DHC/2024/031' },
        students: [chidera, { ...emeka, studentId: 'twin' }, emeka],
      }),
    ).toBeNull();
    expect(suggest({ line: { narration: null }, students: [chidera] })).toBeNull();
  });

  it('a tie is broken by a better match that comes later', () => {
    expect(
      suggest({
        line: { narration: 'NGOZI OKAFOR CHIDERA' },
        students: [
          { ...emeka, names: ['Ada'] },
          { ...emeka, studentId: 'x', names: ['Ada'] },
          chidera,
        ],
      }),
    ).toMatchObject({ studentId: 'chidera' });
  });

  it('ignores admission numbers too short to be sure of', () => {
    expect(
      suggest({
        line: { narration: 'A1 PAYMENT' },
        students: [{ ...chidera, admissionNo: 'A1' }],
      }),
    ).toBeNull();
  });
});

describe('money out: a new expense in the category its words point to', () => {
  const out = { direction: 'out' as const, reference: null };
  const hints: CategoryHint[] = [
    { categoryId: 'diesel', words: ['Diesel for generator', 'Total filling station'] },
    { categoryId: 'charges', words: ['SMS alert charge', 'Bank charge'] },
    { categoryId: 'empty', words: [] },
  ];

  it('picks the category whose past words appear in the narration', () => {
    expect(
      suggest({ line: { ...out, narration: 'POS TOTAL DIESEL 40L' }, categoryHints: hints }),
    ).toEqual({ kind: 'new_expense', categoryId: 'diesel' });
  });

  it('leaves out short and empty words, and suggests nothing when two categories tie', () => {
    expect(suggest({ line: { ...out, narration: 'TO BANK' }, categoryHints: hints })).toBeNull();
    expect(
      suggest({
        line: { ...out, narration: 'DIESEL CHARGE' },
        categoryHints: hints,
      }),
    ).toBeNull();
    expect(
      suggest({
        line: { ...out, narration: 'DIESEL CHARGE ALERT' },
        categoryHints: hints,
      }),
    ).toMatchObject({ categoryId: 'charges' });
    expect(
      suggest({ line: { ...out, narration: 'TOTAL DIESEL CHARGE' }, categoryHints: hints }),
    ).toMatchObject({ categoryId: 'diesel' });
  });
});

describe('narration words and dates', () => {
  it('splits a narration into upper-case words of letters and digits', () => {
    expect(narrationWords('TRF/Okafor-Ngozi 0803')).toEqual(['TRF', 'OKAFOR', 'NGOZI', '0803']);
    expect(narrationWords(null)).toEqual([]);
  });

  it('counts days between dates and finds month bounds and the month before', () => {
    expect(daysBetween('2026-11-28', '2026-12-02')).toBe(4);
    expect(daysBetween('2026-12-02', '2026-11-28')).toBe(-4);
    expect(monthBounds('2026-11')).toEqual({ first: '2026-11-01', last: '2026-11-30' });
    expect(monthBounds('2028-02')).toEqual({ first: '2028-02-01', last: '2028-02-29' });
    expect(previousMonth('2026-01')).toBe('2025-12');
    expect(previousMonth('2026-11')).toBe('2026-10');
  });
});
