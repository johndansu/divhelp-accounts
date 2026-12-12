import { describe, expect, it } from 'vitest';
import {
  billEntries,
  billNetFromLines,
  buildBill,
  needsDiscountApproval,
  type BillLineInput,
  type DiscountInput,
} from './bills.js';

const N = 100n; // kobo per naira, to keep figures readable

function line(feeItemId: string, naira: bigint, extra: Partial<BillLineInput> = {}): BillLineInput {
  return {
    feeItemId,
    description: feeItemId,
    amountKobo: naira * N,
    kind: 'compulsory',
    priority: 1,
    discountable: true,
    ...extra,
  };
}

function percent(id: string, bp: bigint, scope: DiscountInput['scope']): DiscountInput {
  return { discountTypeId: id, description: id, valueKind: 'percent', value: bp, scope };
}

function fixed(id: string, naira: bigint, scope: DiscountInput['scope']): DiscountInput {
  return { discountTypeId: id, description: id, valueKind: 'fixed', value: naira * N, scope };
}

const tuition = line('tuition', 120_000n, { priority: 1 });
const levy = line('levy', 15_000n, { priority: 2 });
const bus = line('bus', 30_000n, { kind: 'optional', priority: 5 });

describe('buildBill totals', () => {
  it('adds compulsory, optional and one-off lines in bill order', () => {
    const bill = buildBill({
      compulsory: [tuition, levy],
      optional: [bus],
      oneOff: [line('registration', 10_000n, { kind: 'one_off', discountable: false })],
      discounts: [],
      broughtForwardKobo: 0n,
    });
    expect(bill.charges.map((c) => [c.feeItemId, c.lineOrder])).toEqual([
      ['tuition', 0],
      ['levy', 1],
      ['bus', 2],
      ['registration', 3],
    ]);
    expect(bill.grossKobo).toBe(175_000n * N);
    expect(bill.netKobo).toBe(175_000n * N);
  });

  it('refuses a fee line with a negative amount', () => {
    expect(() =>
      buildBill({
        compulsory: [line('x', -1n)],
        optional: [],
        oneOff: [],
        discounts: [],
        broughtForwardKobo: 0n,
      }),
    ).toThrow(RangeError);
  });

  it('refuses a negative discount value', () => {
    expect(() =>
      buildBill({
        compulsory: [tuition],
        optional: [],
        oneOff: [],
        discounts: [fixed('d', -1n, { kind: 'bill', split: 'by_size' })],
        broughtForwardKobo: 0n,
      }),
    ).toThrow(RangeError);
  });
});

describe('item discounts', () => {
  it('D2: a later discount is cut to fit, with a warning, and never takes the item below zero', () => {
    const bill = buildBill({
      compulsory: [tuition],
      optional: [],
      oneOff: [],
      discounts: [
        percent('scholarship', 10_000n, { kind: 'item', feeItemId: 'tuition' }),
        percent('sibling', 1_000n, { kind: 'item', feeItemId: 'tuition' }),
      ],
      broughtForwardKobo: 0n,
    });
    expect(bill.discounts.map((d) => [d.discountTypeId, d.amountKobo, d.cut])).toEqual([
      ['scholarship', 120_000n * N, false],
      ['sibling', 0n, true],
    ]);
    expect(bill.warnings).toEqual([
      expect.objectContaining({ code: 'discount_cut', discountTypeId: 'sibling' }),
    ]);
    expect(bill.netKobo).toBe(0n);
  });

  it('D3: a fixed discount bigger than the item is cut to the item', () => {
    const bill = buildBill({
      compulsory: [tuition],
      optional: [],
      oneOff: [],
      discounts: [fixed('waiver', 150_000n, { kind: 'item', feeItemId: 'tuition' })],
      broughtForwardKobo: 0n,
    });
    expect(bill.discounts[0]?.amountKobo).toBe(120_000n * N);
    expect(bill.discounts[0]?.requestedKobo).toBe(150_000n * N);
    expect(bill.warnings[0]?.code).toBe('discount_cut');
  });

  it('gives nothing, with a warning, for an item that is not on the bill', () => {
    const bill = buildBill({
      compulsory: [tuition],
      optional: [],
      oneOff: [],
      discounts: [percent('bus-discount', 1_000n, { kind: 'item', feeItemId: 'bus' })],
      broughtForwardKobo: 0n,
    });
    expect(bill.discounts[0]?.amountKobo).toBe(0n);
    expect(bill.warnings[0]?.code).toBe('item_not_on_bill');
  });

  it('gives nothing, with a warning, for an item that cannot be discounted', () => {
    const uniform = line('uniform', 5_000n, { kind: 'stock', discountable: true });
    const bill = buildBill({
      compulsory: [],
      optional: [],
      oneOff: [uniform],
      discounts: [percent('d', 1_000n, { kind: 'item', feeItemId: 'uniform' })],
      broughtForwardKobo: 0n,
    });
    expect(bill.charges[0]?.discountable).toBe(false); // stock is never discountable
    expect(bill.discounts[0]?.amountKobo).toBe(0n);
    expect(bill.warnings[0]?.code).toBe('not_discountable');
  });
});

describe('whole-bill discounts', () => {
  const uniform = line('uniform', 5_000n, { kind: 'stock', priority: 6 });
  const registration = line('registration', 10_000n, {
    kind: 'one_off',
    priority: 6,
    discountable: false,
  });

  it('D4: work only on discountable lines', () => {
    const bill = buildBill({
      compulsory: [tuition, levy],
      optional: [],
      oneOff: [uniform, registration],
      discounts: [percent('bill10', 1_000n, { kind: 'bill', split: 'by_size' })],
      broughtForwardKobo: 0n,
    });
    expect(bill.discounts[0]?.amountKobo).toBe(13_500n * N);
    expect(bill.discounts[0]?.shares).toEqual([
      { feeItemId: 'tuition', amountKobo: 12_000n * N },
      { feeItemId: 'levy', amountKobo: 1_500n * N },
    ]);
  });

  it('D8 and D9: split by size or top priority first, as the accountant picks', () => {
    const base = { compulsory: [tuition, levy], optional: [], oneOff: [], broughtForwardKobo: 0n };
    const bySize = buildBill({
      ...base,
      discounts: [percent('d', 1_000n, { kind: 'bill', split: 'by_size' })],
    });
    const byPriority = buildBill({
      ...base,
      discounts: [percent('d', 1_000n, { kind: 'bill', split: 'priority_first' })],
    });
    expect(bySize.discounts[0]?.shares).toEqual([
      { feeItemId: 'tuition', amountKobo: 1_200_000n },
      { feeItemId: 'levy', amountKobo: 150_000n },
    ]);
    expect(byPriority.discounts[0]?.shares).toEqual([
      { feeItemId: 'tuition', amountKobo: 1_350_000n },
    ]);
  });

  it('top priority first moves to the next item when the first runs out', () => {
    const bill = buildBill({
      compulsory: [levy, tuition], // tuition is priority 1 even though it is listed second
      optional: [],
      oneOff: [],
      discounts: [fixed('d', 125_000n, { kind: 'bill', split: 'priority_first' })],
      broughtForwardKobo: 0n,
    });
    // Shares are listed in bill order; tuition was still used up first.
    expect(bill.discounts[0]?.shares).toEqual([
      { feeItemId: 'levy', amountKobo: 5_000n * N },
      { feeItemId: 'tuition', amountKobo: 120_000n * N },
    ]);
  });

  it('only uses what item discounts have left, and is cut with a warning past that', () => {
    const bill = buildBill({
      compulsory: [tuition, levy],
      optional: [],
      oneOff: [],
      discounts: [
        percent('bill20', 2_000n, { kind: 'bill', split: 'by_size' }), // 27,000 asked
        percent('scholarship', 10_000n, { kind: 'item', feeItemId: 'tuition' }),
      ],
      broughtForwardKobo: 0n,
    });
    // Item discounts go first: tuition is fully covered, so only the levy's 15,000 is left.
    expect(bill.discounts.map((d) => [d.discountTypeId, d.amountKobo])).toEqual([
      ['scholarship', 120_000n * N],
      ['bill20', 15_000n * N],
    ]);
    expect(bill.discounts[1]?.shares).toEqual([{ feeItemId: 'levy', amountKobo: 15_000n * N }]);
    expect(bill.warnings.map((w) => w.discountTypeId)).toEqual(['bill20']);
    expect(bill.netKobo).toBe(0n);
  });

  it('is cut to nothing when no line can be discounted', () => {
    const bill = buildBill({
      compulsory: [],
      optional: [],
      oneOff: [registration],
      discounts: [fixed('d', 1_000n, { kind: 'bill', split: 'by_size' })],
      broughtForwardKobo: 0n,
    });
    expect(bill.discounts[0]?.amountKobo).toBe(0n);
    expect(bill.discounts[0]?.shares).toEqual([]);
    expect(bill.warnings[0]?.code).toBe('discount_cut');
  });
});

describe('billEntries', () => {
  it('posts one charge per line and one discount entry per fee item a discount reduces', () => {
    const bill = buildBill({
      compulsory: [tuition, levy],
      optional: [],
      oneOff: [],
      discounts: [
        percent('sibling', 1_000n, { kind: 'item', feeItemId: 'tuition' }),
        percent('bill10', 1_000n, { kind: 'bill', split: 'by_size' }),
        percent('nothing', 0n, { kind: 'item', feeItemId: 'levy' }),
      ],
      broughtForwardKobo: 2_000_000n,
    });
    const entries = billEntries(bill, { termId: 't1', postedOn: '2026-09-01' });
    // bill10 is 10% of the 135,000 gross = 13,500, split by what is left after the sibling
    // discount (tuition 108,000, levy 15,000): 11,853.66 and 1,646.34, rounded to add up.
    expect(entries).toEqual([
      expect.objectContaining({
        entryType: 'charge',
        feeItemId: 'tuition',
        amountKobo: 12_000_000n,
        lineOrder: 0,
      }),
      expect.objectContaining({
        entryType: 'charge',
        feeItemId: 'levy',
        amountKobo: 1_500_000n,
        lineOrder: 1,
      }),
      expect.objectContaining({
        entryType: 'discount',
        feeItemId: 'tuition',
        discountTypeId: 'sibling',
        amountKobo: -1_200_000n,
      }),
      expect.objectContaining({
        entryType: 'discount',
        feeItemId: 'tuition',
        discountTypeId: 'bill10',
        amountKobo: -1_185_366n,
      }),
      expect.objectContaining({
        entryType: 'discount',
        feeItemId: 'levy',
        discountTypeId: 'bill10',
        amountKobo: -164_634n,
      }),
    ]);
    // B4: brought forward is shown on the bill, never posted.
    expect(entries.some((e) => e.amountKobo === 2_000_000n)).toBe(false);
  });

  it('posts nothing for a ₦0 line', () => {
    const bill = buildBill({
      compulsory: [line('free', 0n)],
      optional: [],
      oneOff: [],
      discounts: [],
      broughtForwardKobo: 0n,
    });
    expect(billEntries(bill, { termId: 't1', postedOn: '2026-09-01' })).toEqual([]);
  });
});

describe('needsDiscountApproval', () => {
  it('D7: adds the bill discounts up against the threshold', () => {
    const bill = (scholarship: bigint, sibling: bigint) =>
      buildBill({
        compulsory: [tuition],
        optional: [],
        oneOff: [],
        discounts: [
          fixed('scholarship', scholarship, { kind: 'item', feeItemId: 'tuition' }),
          fixed('sibling', sibling, { kind: 'item', feeItemId: 'tuition' }),
        ],
        broughtForwardKobo: 0n,
      });
    expect(needsDiscountApproval(bill(30_000n, 25_000n))).toBe(true);
    expect(needsDiscountApproval(bill(30_000n, 20_000n))).toBe(false);
    expect(needsDiscountApproval(bill(30_000n, 20_000n), { thresholdKobo: 4_000_000n })).toBe(true);
  });

  it('D6: any one-off waiver needs approval, however small', () => {
    const bill = buildBill({
      compulsory: [tuition],
      optional: [],
      oneOff: [],
      discounts: [
        {
          ...fixed('waiver', 1_000n, { kind: 'item', feeItemId: 'tuition' }),
          isOneOffWaiver: true,
        },
      ],
      broughtForwardKobo: 0n,
    });
    expect(needsDiscountApproval(bill)).toBe(true);
  });
});

describe('billNetFromLines (rules §4)', () => {
  it('adds the charges and takes off the discounts', () => {
    expect(
      billNetFromLines([
        { lineKind: 'charge', amountKobo: 120_000n * N },
        { lineKind: 'charge', amountKobo: 30_000n * N },
        { lineKind: 'discount', amountKobo: 12_000n * N },
      ]),
    ).toBe(138_000n * N);
  });

  it('is zero for a bill with no lines', () => {
    expect(billNetFromLines([])).toBe(0n);
  });
});
