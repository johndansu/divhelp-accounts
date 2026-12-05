import { describe, expect, it } from 'vitest';
import {
  billInputFor,
  discountsForTerm,
  feeSourceTerm,
  formatBillNo,
  postedLines,
  promoteStudents,
  readSavedBill,
  type BillSources,
  type SavedBillLine,
} from './billing.js';
import { buildBill, extendBill, type Bill } from './bills.js';

const N = 100n; // kobo per naira

describe('promoteStudents', () => {
  // Rules §9 step 3: at the start of First Term, every active student moves to the next
  // class; final-year students are marked graduated.
  const classes = [
    { id: 'creche', nextClassId: 'nursery1' },
    { id: 'nursery1', nextClassId: 'nursery2' },
    { id: 'ss3', nextClassId: null },
  ];

  it('moves active students up a class and graduates the final year', () => {
    expect(
      promoteStudents(
        [
          { id: 'ada', classId: 'creche', status: 'active' },
          { id: 'bola', classId: 'nursery1', status: 'active' },
          { id: 'chidi', classId: 'ss3', status: 'active' },
        ],
        classes,
      ),
    ).toEqual([
      { studentId: 'ada', fromClassId: 'creche', toClassId: 'nursery1', graduates: false },
      { studentId: 'bola', fromClassId: 'nursery1', toClassId: 'nursery2', graduates: false },
      { studentId: 'chidi', fromClassId: 'ss3', toClassId: null, graduates: true },
    ]);
  });

  it('leaves withdrawn and graduated students where they are', () => {
    expect(
      promoteStudents(
        [
          { id: 'ada', classId: 'creche', status: 'withdrawn' },
          { id: 'bola', classId: 'ss3', status: 'graduated' },
        ],
        classes,
      ),
    ).toEqual([]);
  });

  it('refuses a class that is not in the list', () => {
    expect(() =>
      promoteStudents([{ id: 'ada', classId: 'jss9', status: 'active' }], classes),
    ).toThrow(RangeError);
  });
});

describe('feeSourceTerm', () => {
  // Rules §9 step 2: First Term copies the same term of the previous session; Second and
  // Third copy the term before.
  const terms = [
    { id: '25-1', name: 'first', sessionStartsOn: '2025-09-01' },
    { id: '25-2', name: 'second', sessionStartsOn: '2025-09-01' },
    { id: '25-3', name: 'third', sessionStartsOn: '2025-09-01' },
    { id: '26-1', name: 'first', sessionStartsOn: '2026-09-01' },
    { id: '26-2', name: 'second', sessionStartsOn: '2026-09-01' },
    { id: '26-3', name: 'third', sessionStartsOn: '2026-09-01' },
  ] as const;

  it.each([
    ['26-1', '25-1'],
    ['26-2', '26-1'],
    ['26-3', '26-2'],
  ])('copies %s from %s', (target, source) => {
    expect(feeSourceTerm(terms, target)).toBe(source);
  });

  it('takes First Term from the latest session before, whatever order they are listed in', () => {
    const many = [
      { id: '23-1', name: 'first', sessionStartsOn: '2023-09-01' },
      { id: '25-1', name: 'first', sessionStartsOn: '2025-09-01' },
      { id: '24-1', name: 'first', sessionStartsOn: '2024-09-01' },
      { id: '26-1', name: 'first', sessionStartsOn: '2026-09-01' },
    ] as const;
    expect(feeSourceTerm(many, '26-1')).toBe('25-1');
  });

  it('has nothing to copy for the very first term, or a term that is not listed', () => {
    expect(feeSourceTerm(terms, '25-1')).toBeNull();
    expect(feeSourceTerm(terms, 'nope')).toBeNull();
    expect(feeSourceTerm(terms.slice(4), '26-2')).toBeNull();
  });
});

describe('formatBillNo', () => {
  it('names the session year and term, with a four-digit number', () => {
    expect(formatBillNo(2026, 'first', 1)).toBe('B-2026T1-0001');
    expect(formatBillNo(2026, 'third', 12_345)).toBe('B-2026T3-12345');
  });

  it('refuses a number that is not a whole number from 1', () => {
    expect(() => formatBillNo(2026, 'second', 0)).toThrow(RangeError);
    expect(() => formatBillNo(2026, 'second', 1.5)).toThrow(RangeError);
  });
});

describe('discountsForTerm', () => {
  // Rules §4: a discount for one term goes on that term's bill; one with no term goes on
  // every term's bill until its end term.
  const order = new Map([
    ['t1', 1],
    ['t2', 2],
    ['t3', 3],
  ]);
  const discounts = [
    { id: 'only-t2', termId: 't2', endsOnTermId: null },
    { id: 'always', termId: null, endsOnTermId: null },
    { id: 'until-t2', termId: null, endsOnTermId: 't2' },
    { id: 'only-t1', termId: 't1', endsOnTermId: null },
  ];

  it.each([
    ['t1', ['always', 'until-t2', 'only-t1']],
    ['t2', ['only-t2', 'always', 'until-t2']],
    ['t3', ['always']],
  ])('in %s gives %j', (termId, ids) => {
    expect(discountsForTerm(discounts, termId, order).map((d) => d.id)).toEqual(ids);
  });

  it('refuses a term it cannot place in order', () => {
    expect(() => discountsForTerm(discounts, 't9', order)).toThrow(RangeError);
  });
});

// Worked example A's fee schedule, sign-ups and discount.
const sources: BillSources = {
  feeItems: [
    { id: 'books', name: 'Books', kind: 'compulsory', priority: 3, discountable: true },
    { id: 'tuition', name: 'Tuition', kind: 'compulsory', priority: 1, discountable: true },
    { id: 'levy', name: 'Development levy', kind: 'compulsory', priority: 2, discountable: true },
    { id: 'bus', name: 'School bus', kind: 'optional', priority: 5, discountable: true },
    { id: 'lessons', name: 'Extra lessons', kind: 'optional', priority: 6, discountable: true },
    { id: 'reg', name: 'Registration', kind: 'one_off', priority: 7, discountable: false },
    { id: 'sports', name: 'Sports', kind: 'compulsory', priority: 4, discountable: true },
  ],
  schedule: [
    { feeItemId: 'tuition', amountKobo: 120_000n * N },
    { feeItemId: 'levy', amountKobo: 15_000n * N },
    { feeItemId: 'books', amountKobo: 25_000n * N },
    { feeItemId: 'bus', amountKobo: 30_000n * N },
    { feeItemId: 'lessons', amountKobo: 10_000n * N },
    { feeItemId: 'reg', amountKobo: 5_000n * N },
    { feeItemId: 'sports', amountKobo: 0n },
  ],
  optionalItemIds: ['bus'],
  discounts: [
    {
      discountTypeId: 'sibling',
      name: 'Sibling',
      valueKind: 'percent',
      value: 1_000n,
      feeItemId: 'tuition',
      splitMethod: null,
      alwaysNeedsApproval: false,
    },
  ],
  broughtForwardKobo: 20_000n * N,
};

describe('billInputFor', () => {
  // Rules §4: compulsory items for the class this term, the optional items the student
  // signed up for, minus their discounts; worked example A.

  it('worked example A: builds the bill from the fee schedule, sign-ups and discounts', () => {
    const input = billInputFor(sources);
    expect(input.compulsory.map((l) => l.feeItemId)).toEqual(['tuition', 'levy', 'books']);
    expect(input.optional.map((l) => l.feeItemId)).toEqual(['bus']);
    expect(input.oneOff).toEqual([]);
    expect(input.compulsory[0]).toEqual({
      feeItemId: 'tuition',
      description: 'Tuition',
      amountKobo: 120_000n * N,
      kind: 'compulsory',
      priority: 1,
      discountable: true,
    });
    expect(input.discounts).toEqual([
      {
        discountTypeId: 'sibling',
        description: 'Sibling',
        valueKind: 'percent',
        value: 1_000n,
        scope: { kind: 'item', feeItemId: 'tuition' },
        isOneOffWaiver: false,
      },
    ]);
    const bill = buildBill(input);
    expect(bill.netKobo).toBe(178_000n * N);
    expect(bill.totalDueKobo).toBe(198_000n * N);
  });

  it('leaves out items with no amount for the class, and ₦0 items', () => {
    const input = billInputFor({
      ...sources,
      schedule: sources.schedule.filter((row) => row.feeItemId !== 'books'),
      optionalItemIds: ['bus', 'trips'],
    });
    expect(input.compulsory.map((l) => l.feeItemId)).toEqual(['tuition', 'levy']);
    expect(input.optional.map((l) => l.feeItemId)).toEqual(['bus']);
  });

  it('puts items with the same priority in name order', () => {
    const input = billInputFor({
      ...sources,
      feeItems: [
        { id: 'uniform', name: 'Uniform', kind: 'compulsory', priority: 2, discountable: true },
        {
          id: 'levy',
          name: 'Development levy',
          kind: 'compulsory',
          priority: 2,
          discountable: true,
        },
      ],
      schedule: [
        { feeItemId: 'uniform', amountKobo: 1n },
        { feeItemId: 'levy', amountKobo: 1n },
      ],
    });
    expect(input.compulsory.map((l) => l.feeItemId)).toEqual(['levy', 'uniform']);
  });

  it('carries a whole-bill split, and marks a waiver that always needs approval', () => {
    const input = billInputFor({
      ...sources,
      discounts: [
        {
          discountTypeId: 'waiver',
          name: 'One-off waiver',
          valueKind: 'fixed',
          value: 5_000n * N,
          feeItemId: null,
          splitMethod: 'priority_first',
          alwaysNeedsApproval: true,
        },
      ],
    });
    expect(input.discounts[0]).toMatchObject({
      scope: { kind: 'bill', split: 'priority_first' },
      isOneOffWaiver: true,
    });
  });

  it('splits a whole-bill discount by size when no split was saved', () => {
    const input = billInputFor({
      ...sources,
      discounts: [{ ...sources.discounts[0]!, feeItemId: null, splitMethod: null }],
    });
    expect(input.discounts[0]?.scope).toEqual({ kind: 'bill', split: 'by_size' });
  });
});

describe('readSavedBill and postedLines', () => {
  // Rules §4: a change during the term starts from the bill as it was posted. Both copies,
  // the server and each office PC, read it back the same way.
  const kinds = new Map([
    ['tuition', { kind: 'compulsory', priority: 1 }],
    ['levy', { kind: 'compulsory', priority: 2 }],
    ['books', { kind: 'compulsory', priority: 3 }],
    ['bus', { kind: 'optional', priority: 5 }],
  ] as const);
  const asSaved = (bill: Bill): SavedBillLine[] =>
    postedLines(bill.charges, bill.discounts).map((line) => ({
      ...line,
      kind: kinds.get(line.feeItemId as 'tuition')!.kind,
      priority: kinds.get(line.feeItemId as 'tuition')!.priority,
      discountable: true,
    }));
  const types = [
    { id: 'sibling', scope: 'item' as const, alwaysNeedsApproval: false },
    { id: 'waiver', scope: 'bill' as const, alwaysNeedsApproval: true },
  ];
  const posted = buildBill(billInputFor({ ...sources, optionalItemIds: [] }));

  it('posts each charge, then each discount share, as billEntries orders them', () => {
    expect(postedLines(posted.charges, posted.discounts)).toEqual([
      {
        lineKind: 'charge',
        feeItemId: 'tuition',
        discountTypeId: null,
        description: 'Tuition',
        amountKobo: 120_000n * N,
      },
      {
        lineKind: 'charge',
        feeItemId: 'levy',
        discountTypeId: null,
        description: 'Development levy',
        amountKobo: 15_000n * N,
      },
      {
        lineKind: 'charge',
        feeItemId: 'books',
        discountTypeId: null,
        description: 'Books',
        amountKobo: 25_000n * N,
      },
      {
        lineKind: 'discount',
        feeItemId: 'tuition',
        discountTypeId: 'sibling',
        description: 'Sibling',
        amountKobo: 12_000n * N,
      },
    ]);
  });

  it('leaves out ₦0 lines and ₦0 shares', () => {
    const empty = buildBill({
      compulsory: [
        {
          feeItemId: 'tuition',
          description: 'Tuition',
          amountKobo: 0n,
          kind: 'compulsory',
          priority: 1,
          discountable: true,
        },
      ],
      optional: [],
      oneOff: [],
      discounts: [
        {
          discountTypeId: 'sibling',
          description: 'Sibling',
          valueKind: 'percent',
          value: 1_000n,
          scope: { kind: 'item', feeItemId: 'tuition' },
        },
      ],
      broughtForwardKobo: 0n,
    });
    expect(postedLines(empty.charges, empty.discounts)).toEqual([]);
  });

  it('reads back the bill it posted, so adding the bus gives worked example A', () => {
    const read = readSavedBill({
      lines: asSaved(posted),
      given: billInputFor(sources).discounts.map(() => sources.discounts[0]!),
      types,
      broughtForwardKobo: 20_000n * N,
    });
    expect(read.netKobo).toBe(posted.netKobo);
    expect(read.discounts[0]).toMatchObject({
      requestedKobo: 12_000n * N,
      cut: false,
      isOneOffWaiver: false,
    });
    const withBus = extendBill(read, {
      kind: 'add_line',
      line: {
        feeItemId: 'bus',
        description: 'School bus',
        amountKobo: 30_000n * N,
        kind: 'optional',
        priority: 5,
        discountable: true,
      },
    });
    expect(withBus.bill.netKobo).toBe(178_000n * N);
    expect(withBus.bill.totalDueKobo).toBe(198_000n * N);
  });

  it('adds up a discount made of several lines, and keeps a waiver marked', () => {
    const lines: SavedBillLine[] = [
      {
        lineKind: 'charge',
        feeItemId: 'tuition',
        description: 'Tuition',
        amountKobo: 100n,
        discountTypeId: null,
        kind: 'compulsory',
        priority: 1,
        discountable: true,
      },
      {
        lineKind: 'charge',
        feeItemId: 'levy',
        description: 'Levy',
        amountKobo: 50n,
        discountTypeId: null,
        kind: 'compulsory',
        priority: 2,
        discountable: true,
      },
      {
        lineKind: 'discount',
        feeItemId: 'tuition',
        description: 'Waiver',
        amountKobo: 10n,
        discountTypeId: 'waiver',
        kind: 'compulsory',
        priority: 1,
        discountable: true,
      },
      {
        lineKind: 'discount',
        feeItemId: 'levy',
        description: 'Waiver',
        amountKobo: 5n,
        discountTypeId: 'waiver',
        kind: 'compulsory',
        priority: 2,
        discountable: true,
      },
      {
        lineKind: 'discount',
        feeItemId: 'tuition',
        description: 'Waiver',
        amountKobo: 2n,
        discountTypeId: 'waiver',
        kind: 'compulsory',
        priority: 1,
        discountable: true,
      },
      // A discount line with no type is not a discount the rules can read; it is skipped.
      {
        lineKind: 'discount',
        feeItemId: 'levy',
        description: '?',
        amountKobo: 1n,
        discountTypeId: null,
        kind: 'compulsory',
        priority: 2,
        discountable: true,
      },
    ];
    const read = readSavedBill({
      lines,
      given: [
        {
          discountTypeId: 'waiver',
          name: 'Waiver',
          valueKind: 'fixed',
          value: 17n,
          feeItemId: null,
          splitMethod: null,
          alwaysNeedsApproval: true,
        },
      ],
      types,
      broughtForwardKobo: 0n,
    });
    expect(read.discounts).toHaveLength(1);
    expect(read.discounts[0]).toMatchObject({
      amountKobo: 17n,
      isOneOffWaiver: true,
      scope: { kind: 'bill', split: 'by_size' },
      shares: [
        { feeItemId: 'tuition', amountKobo: 12n },
        { feeItemId: 'levy', amountKobo: 5n },
      ],
    });
    expect(read.netKobo).toBe(133n);
  });

  it('lets an ended discount keep what it took and ask for nothing more', () => {
    const lines = (typeId: string, shares: [string, bigint][]): SavedBillLine[] => [
      {
        lineKind: 'charge',
        feeItemId: 'tuition',
        description: 'Tuition',
        amountKobo: 100n,
        discountTypeId: null,
        kind: 'compulsory',
        priority: 1,
        discountable: true,
      },
      {
        lineKind: 'charge',
        feeItemId: 'levy',
        description: 'Levy',
        amountKobo: 50n,
        discountTypeId: null,
        kind: 'compulsory',
        priority: 2,
        discountable: true,
      },
      ...shares.map(([feeItemId, amountKobo]) => ({
        lineKind: 'discount' as const,
        feeItemId,
        description: typeId,
        amountKobo,
        discountTypeId: typeId,
        kind: 'compulsory' as const,
        priority: 1,
        discountable: true,
      })),
    ];
    const item = readSavedBill({
      lines: lines('sibling', [['tuition', 10n]]),
      given: [],
      types,
      broughtForwardKobo: 0n,
    });
    expect(item.discounts[0]).toMatchObject({
      valueKind: 'fixed',
      value: 10n,
      scope: { kind: 'item', feeItemId: 'tuition' },
      cut: false,
    });
    const spread = readSavedBill({
      lines: lines('sibling', [
        ['tuition', 10n],
        ['levy', 5n],
      ]),
      given: [],
      types,
      broughtForwardKobo: 0n,
    });
    expect(spread.discounts[0]).toMatchObject({
      value: 15n,
      scope: { kind: 'bill', split: 'by_size' },
    });
    const unknown = readSavedBill({
      lines: lines('gone', [['tuition', 10n]]),
      given: [],
      types,
      broughtForwardKobo: 0n,
    });
    expect(unknown.discounts[0]).toMatchObject({
      scope: { kind: 'bill', split: 'by_size' },
      isOneOffWaiver: false,
    });
  });

  it("takes a whole-bill discount's saved split", () => {
    const read = readSavedBill({
      lines: [
        {
          lineKind: 'charge',
          feeItemId: 'tuition',
          description: 'Tuition',
          amountKobo: 100n,
          discountTypeId: null,
          kind: 'compulsory',
          priority: 1,
          discountable: true,
        },
        {
          lineKind: 'discount',
          feeItemId: 'tuition',
          description: 'Waiver',
          amountKobo: 10n,
          discountTypeId: 'waiver',
          kind: 'compulsory',
          priority: 1,
          discountable: true,
        },
      ],
      given: [
        {
          discountTypeId: 'waiver',
          name: 'Waiver',
          valueKind: 'fixed',
          value: 10n,
          feeItemId: null,
          splitMethod: 'priority_first',
          alwaysNeedsApproval: true,
        },
      ],
      types,
      broughtForwardKobo: 0n,
    });
    expect(read.discounts[0]?.scope).toEqual({ kind: 'bill', split: 'priority_first' });
  });
});
