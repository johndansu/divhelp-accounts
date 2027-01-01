import { describe, expect, it } from 'vitest';
import {
  billEntries,
  billFromLines,
  buildBill,
  discountNeedsApproval,
  extendBill,
  removeLine,
  type Bill,
  type BillLineInput,
  type DiscountInput,
} from './bills.js';

// Rules §4, changes during the term (John, 5 Dec 2026): a discount or an optional item
// added after the bill was made goes on that bill at once. The ledger never changes, so
// the change starts from what the bill posted and adds to it.

const N = 100n; // kobo per naira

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
const books = line('books', 25_000n, { priority: 3 });
const bus = line('bus', 30_000n, { kind: 'optional', priority: 5 });
const onTuition = { kind: 'item', feeItemId: 'tuition' } as const;
const onBus = { kind: 'item', feeItemId: 'bus' } as const;
const wholeBySize = { kind: 'bill', split: 'by_size' } as const;
const wholeByPriority = { kind: 'bill', split: 'priority_first' } as const;

/** What the database holds for a bill: its lines, read back. */
function readBack(bill: Bill): Bill {
  return billFromLines({
    charges: bill.charges,
    discounts: bill.discounts.map((discount) => ({
      discountTypeId: discount.discountTypeId,
      description: discount.description,
      valueKind: discount.valueKind,
      value: discount.value,
      scope: discount.scope,
      isOneOffWaiver: discount.isOneOffWaiver,
      shares: discount.shares,
    })),
    broughtForwardKobo: bill.broughtForwardKobo,
  });
}

describe('billFromLines', () => {
  it('reads worked example A back to the same bill', () => {
    const exampleA = buildBill({
      compulsory: [tuition, levy, books],
      optional: [bus],
      oneOff: [],
      discounts: [percent('sibling', 1_000n, onTuition)],
      broughtForwardKobo: 20_000n * N,
    });
    const read = readBack(exampleA);
    expect(read.netKobo).toBe(178_000n * N);
    expect(read.totalDueKobo).toBe(198_000n * N);
    expect(read).toEqual({ ...exampleA, warnings: [] });
  });

  it('marks a discount that took less than it asked for as cut', () => {
    const bill = buildBill({
      compulsory: [levy],
      optional: [],
      oneOff: [],
      discounts: [fixed('waiver', 20_000n, wholeBySize)],
      broughtForwardKobo: 0n,
    });
    expect(readBack(bill).discounts[0]).toMatchObject({
      requestedKobo: 20_000n * N,
      amountKobo: 15_000n * N,
      cut: true,
    });
  });
});

describe('extendBill: a discount added during the term', () => {
  const base = buildBill({
    compulsory: [tuition, levy],
    optional: [],
    oneOff: [],
    discounts: [percent('sibling', 1_000n, onTuition)],
    broughtForwardKobo: 0n,
  });

  it('worked example B: a scholarship added later is 25% of the gross, not of what is left', () => {
    const { bill, addedDiscounts, addedCharges, warnings } = extendBill(base, {
      kind: 'add_discount',
      discount: percent('scholarship', 2_500n, onTuition),
    });
    expect(addedCharges).toEqual([]);
    expect(addedDiscounts).toHaveLength(1);
    expect(addedDiscounts[0]).toMatchObject({
      discountTypeId: 'scholarship',
      amountKobo: 30_000n * N,
      shares: [{ feeItemId: 'tuition', amountKobo: 30_000n * N }],
    });
    // Tuition after discounts = ₦78,000.
    expect(bill.discountKobo).toBe(42_000n * N);
    expect(bill.netKobo).toBe((120_000n - 42_000n + 15_000n) * N);
    expect(warnings).toEqual([]);
  });

  it('cuts the new discount to fit; the one already on the bill never shrinks', () => {
    const { bill, addedDiscounts, warnings } = extendBill(base, {
      kind: 'add_discount',
      discount: fixed('waiver', 115_000n, onTuition),
    });
    expect(addedDiscounts[0]).toMatchObject({
      requestedKobo: 115_000n * N,
      amountKobo: 108_000n * N,
      cut: true,
    });
    expect(bill.discounts[0]).toEqual(base.discounts[0]);
    expect(warnings.map((w) => w.code)).toEqual(['discount_cut']);
  });

  it('splits a whole-bill discount by size or top priority first, over what is left', () => {
    const bySize = extendBill(base, {
      kind: 'add_discount',
      discount: fixed('bursary', 1_230n, wholeBySize),
    });
    // What is left: tuition ₦108,000, levy ₦15,000.
    expect(bySize.addedDiscounts[0]?.shares).toEqual([
      { feeItemId: 'tuition', amountKobo: 108_000n },
      { feeItemId: 'levy', amountKobo: 15_000n },
    ]);
    const byPriority = extendBill(base, {
      kind: 'add_discount',
      discount: fixed('bursary', 110_000n, wholeByPriority),
    });
    expect(byPriority.addedDiscounts[0]?.shares).toEqual([
      { feeItemId: 'tuition', amountKobo: 108_000n * N },
      { feeItemId: 'levy', amountKobo: 2_000n * N },
    ]);
  });

  it('warns and adds nothing for an item that is not on the bill yet', () => {
    const { bill, addedDiscounts, warnings } = extendBill(base, {
      kind: 'add_discount',
      discount: percent('bus-half', 5_000n, onBus),
    });
    expect(addedDiscounts[0]).toMatchObject({ amountKobo: 0n, shares: [] });
    expect(bill.netKobo).toBe(base.netKobo);
    expect(warnings.map((w) => w.code)).toEqual(['item_not_on_bill']);
  });
});

describe('extendBill: an optional item added during the term', () => {
  it('adds the line last, at the next position on the bill', () => {
    const base = buildBill({
      compulsory: [tuition, levy],
      optional: [],
      oneOff: [],
      discounts: [],
      broughtForwardKobo: 5_000n * N,
    });
    const { bill, addedCharges, addedDiscounts } = extendBill(base, {
      kind: 'add_line',
      line: bus,
    });
    expect(addedCharges).toEqual([{ ...bus, lineOrder: 2 }]);
    expect(addedDiscounts).toEqual([]);
    expect(bill.netKobo).toBe(165_000n * N);
    expect(bill.totalDueKobo).toBe(170_000n * N);
  });

  it('grows a percentage whole-bill discount to cover the new line, by its split', () => {
    const base = buildBill({
      compulsory: [tuition, levy],
      optional: [],
      oneOff: [],
      discounts: [percent('staff', 1_000n, wholeBySize)],
      broughtForwardKobo: 0n,
    });
    const { bill, addedDiscounts } = extendBill(base, { kind: 'add_line', line: bus });
    // 10% of ₦165,000 is ₦16,500: ₦3,000 more, all of it on the bus line.
    expect(addedDiscounts).toEqual([
      expect.objectContaining({
        discountTypeId: 'staff',
        amountKobo: 3_000n * N,
        shares: [{ feeItemId: 'bus', amountKobo: 3_000n * N }],
      }),
    ]);
    expect(bill.discounts[0]).toMatchObject({
      requestedKobo: 16_500n * N,
      amountKobo: 16_500n * N,
      cut: false,
      shares: [
        { feeItemId: 'tuition', amountKobo: 12_000n * N },
        { feeItemId: 'levy', amountKobo: 1_500n * N },
        { feeItemId: 'bus', amountKobo: 3_000n * N },
      ],
    });
    expect(bill.netKobo).toBe(148_500n * N);
  });

  it('takes the extra top priority first when that is the discount’s split', () => {
    const base = buildBill({
      compulsory: [tuition, levy],
      optional: [],
      oneOff: [],
      discounts: [percent('staff', 1_000n, wholeByPriority)],
      broughtForwardKobo: 0n,
    });
    const { addedDiscounts } = extendBill(base, { kind: 'add_line', line: bus });
    expect(addedDiscounts[0]?.shares).toEqual([{ feeItemId: 'tuition', amountKobo: 3_000n * N }]);
  });

  it('leaves a fixed discount as it is, and a discount that is already whole', () => {
    const base = buildBill({
      compulsory: [tuition, levy],
      optional: [],
      oneOff: [],
      discounts: [fixed('bursary', 10_000n, wholeBySize), percent('sibling', 1_000n, onTuition)],
      broughtForwardKobo: 0n,
    });
    const { bill, addedDiscounts } = extendBill(base, { kind: 'add_line', line: bus });
    expect(addedDiscounts).toEqual([]);
    expect(bill.discounts).toEqual(base.discounts);
  });

  it('lets a discount for that item, or one that was cut, take what it asked for', () => {
    const base = buildBill({
      compulsory: [levy],
      optional: [],
      oneOff: [],
      discounts: [percent('bus-half', 5_000n, onBus), fixed('waiver', 20_000n, wholeBySize)],
      broughtForwardKobo: 0n,
    });
    expect(base.discounts.map((d) => d.amountKobo)).toEqual([0n, 15_000n * N]);
    const { bill, addedDiscounts } = extendBill(base, { kind: 'add_line', line: bus });
    // Half the bus (₦15,000); then the waiver's last ₦5,000, from the ₦15,000 the bus has left.
    expect(addedDiscounts.map((d) => [d.discountTypeId, d.amountKobo, d.shares])).toEqual([
      ['bus-half', 15_000n * N, [{ feeItemId: 'bus', amountKobo: 15_000n * N }]],
      ['waiver', 5_000n * N, [{ feeItemId: 'bus', amountKobo: 5_000n * N }]],
    ]);
    expect(bill.discounts.map((d) => d.cut)).toEqual([false, false]);
    // ₦45,000 of lines less ₦35,000 of discounts.
    expect(bill.netKobo).toBe(10_000n * N);
  });

  it('takes only what is left when the new line cannot cover the whole growth', () => {
    const base = buildBill({
      compulsory: [levy],
      optional: [],
      oneOff: [],
      discounts: [fixed('waiver', 50_000n, wholeBySize)],
      broughtForwardKobo: 0n,
    });
    const { bill, addedDiscounts } = extendBill(base, { kind: 'add_line', line: bus });
    expect(addedDiscounts[0]).toMatchObject({ amountKobo: 30_000n * N, cut: true });
    expect(bill.discounts[0]).toMatchObject({ amountKobo: 45_000n * N, cut: true });
    expect(bill.netKobo).toBe(0n);
  });

  it('takes past the new line’s fair share when the other lines have nothing left', () => {
    const base = buildBill({
      compulsory: [line('tuition', 100_000n), line('levy', 50_000n, { priority: 2 })],
      optional: [],
      oneOff: [],
      discounts: [fixed('full', 100_000n, onTuition), fixed('bursary', 200_000n, wholeBySize)],
      broughtForwardKobo: 0n,
    });
    expect(base.discounts[1]).toMatchObject({ amountKobo: 50_000n * N, cut: true });
    const { addedDiscounts } = extendBill(base, {
      kind: 'add_line',
      line: line('bus', 300_000n, { kind: 'optional', priority: 5 }),
    });
    // Its fair share of the bus is ₦133,333.33; the rest of the ₦150,000 still fits there.
    expect(addedDiscounts[0]?.shares).toEqual([{ feeItemId: 'bus', amountKobo: 150_000n * N }]);
  });

  it('never discounts a stock item, whatever its flag says', () => {
    const base = buildBill({
      compulsory: [tuition],
      optional: [],
      oneOff: [],
      discounts: [percent('staff', 1_000n, wholeBySize)],
      broughtForwardKobo: 0n,
    });
    const shirt = line('shirt', 5_000n, { kind: 'stock', discountable: true });
    const { addedCharges, addedDiscounts } = extendBill(base, { kind: 'add_line', line: shirt });
    expect(addedCharges[0]?.discountable).toBe(false);
    expect(addedDiscounts).toEqual([]);
  });

  it('refuses an item that is already on the bill, and a negative line', () => {
    const base = buildBill({
      compulsory: [tuition],
      optional: [],
      oneOff: [],
      discounts: [],
      broughtForwardKobo: 0n,
    });
    expect(() => extendBill(base, { kind: 'add_line', line: tuition })).toThrow(RangeError);
    expect(() =>
      extendBill(base, { kind: 'add_line', line: line('bus', -1n, { kind: 'optional' }) }),
    ).toThrow(RangeError);
  });
});

describe('billEntries for a change', () => {
  it('posts the new charge and only the extra each discount takes', () => {
    const base = buildBill({
      compulsory: [tuition, levy],
      optional: [],
      oneOff: [],
      discounts: [percent('staff', 1_000n, wholeBySize)],
      broughtForwardKobo: 0n,
    });
    const change = extendBill(base, { kind: 'add_line', line: bus });
    const entries = billEntries(
      { charges: change.addedCharges, discounts: change.addedDiscounts },
      { termId: 't1', postedOn: '2026-10-01' },
    );
    expect(entries).toEqual([
      {
        termId: 't1',
        entryType: 'charge',
        amountKobo: 30_000n * N,
        postedOn: '2026-10-01',
        feeItemId: 'bus',
        lineOrder: 2,
      },
      {
        termId: 't1',
        entryType: 'discount',
        amountKobo: -3_000n * N,
        postedOn: '2026-10-01',
        feeItemId: 'bus',
        discountTypeId: 'staff',
      },
    ]);
  });
});

describe('discountNeedsApproval', () => {
  // Rules §5 for one discount being given during the term: a one-off waiver always needs
  // approval; any other needs it when the bill's discounts, with it, add up to more than
  // the threshold. Discounts already on the bill were approved or allowed when given.
  const made = buildBill({
    compulsory: [tuition, levy, books],
    optional: [],
    oneOff: [],
    discounts: [fixed('scholarship', 40_000n, { kind: 'bill', split: 'by_size' })],
    broughtForwardKobo: 0n,
  });

  it('counts the discounts already on the bill with the new one', () => {
    const small = extendBill(made, {
      kind: 'add_discount',
      discount: fixed('sibling', 10_000n, { kind: 'item', feeItemId: 'tuition' }),
    });
    expect(discountNeedsApproval(small.bill, { isOneOffWaiver: false })).toBe(false);
    const over = extendBill(made, {
      kind: 'add_discount',
      discount: fixed('sibling', 10_001n, { kind: 'item', feeItemId: 'tuition' }),
    });
    expect(discountNeedsApproval(over.bill, { isOneOffWaiver: false })).toBe(true);
    expect(
      discountNeedsApproval(small.bill, { isOneOffWaiver: false }, { thresholdKobo: 4_000_000n }),
    ).toBe(true);
  });

  it('asks for any one-off waiver, however small', () => {
    expect(discountNeedsApproval(made, { isOneOffWaiver: true })).toBe(true);
  });

  it('does not ask again because of a waiver approved earlier', () => {
    const waived = buildBill({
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
    const next = extendBill(waived, {
      kind: 'add_discount',
      discount: percent('sibling', 1_000n, { kind: 'bill', split: 'by_size' }),
    });
    expect(discountNeedsApproval(next.bill, {})).toBe(false);
  });
});

describe('removeLine: an optional item removed during the term (John, 1 Jan 2027)', () => {
  const build = (discounts: DiscountInput[], lines = [tuition, levy, books]) =>
    buildBill({
      compulsory: lines,
      optional: [bus],
      oneOff: [],
      discounts,
      broughtForwardKobo: 0n,
    });

  it('a discount on the item goes with it', () => {
    const bill = build([percent('sibling', 1_000n, onTuition), fixed('busHelp', 5_000n, onBus)]);
    const { bill: after, removedCharge, shareChanges, warnings } = removeLine(bill, 'bus');
    expect(removedCharge.feeItemId).toBe('bus');
    expect(after.charges.map((c) => c.feeItemId)).toEqual(['tuition', 'levy', 'books']);
    expect(after.discounts[1]).toMatchObject({
      discountTypeId: 'busHelp',
      amountKobo: 0n,
      shares: [],
    });
    expect(shareChanges).toEqual([
      {
        discountTypeId: 'busHelp',
        description: 'busHelp',
        feeItemId: 'bus',
        fromKobo: 5_000n * N,
        toKobo: 0n,
      },
    ]);
    expect(after.netKobo).toBe((160_000n - 12_000n) * N);
    expect(warnings.map((w) => w.code)).toEqual(['item_not_on_bill', 'discount_cut']);
  });

  it('a percentage taken top priority first shrinks where it sits', () => {
    const bill = build([percent('whole', 1_000n, wholeByPriority)]);
    expect(bill.discounts[0]?.shares).toEqual([{ feeItemId: 'tuition', amountKobo: 19_000n * N }]);
    const { shareChanges, bill: after } = removeLine(bill, 'bus');
    expect(shareChanges).toEqual([
      {
        discountTypeId: 'whole',
        description: 'whole',
        feeItemId: 'tuition',
        fromKobo: 19_000n * N,
        toKobo: 16_000n * N,
      },
    ]);
    expect(after.netKobo).toBe(144_000n * N);
  });

  it('a fixed amount moves from the item to the other lines by size', () => {
    const bill = build([fixed('help', 19_000n, wholeBySize)]);
    const { shareChanges, bill: after } = removeLine(bill, 'bus');
    expect(after.discountKobo).toBe(19_000n * N);
    expect(after.discounts[0]?.shares).toEqual([
      { feeItemId: 'tuition', amountKobo: 14_250n * N },
      { feeItemId: 'levy', amountKobo: 1_781_25n },
      { feeItemId: 'books', amountKobo: 2_968_75n },
    ]);
    expect(shareChanges.map((c) => [c.feeItemId, c.fromKobo, c.toKobo])).toEqual([
      ['tuition', 12_000n * N, 14_250n * N],
      ['levy', 1_500n * N, 1_781_25n],
      ['books', 2_500n * N, 2_968_75n],
      ['bus', 3_000n * N, 0n],
    ]);
  });

  it('a fixed amount only moves where there is room, and is cut when there is not', () => {
    const bill = build([fixed('help', 40_000n, wholeBySize)], [levy]);
    expect(bill.discountKobo).toBe(40_000n * N);
    const { bill: after } = removeLine(bill, 'bus');
    expect(after.discounts[0]).toMatchObject({ amountKobo: 15_000n * N, cut: true });
    expect(after.netKobo).toBe(0n);
  });

  it('works the discounts out again in the order they were applied', () => {
    // The item discount came after the whole-bill one, so it is still the one that is cut.
    const first = build([fixed('help', 110_000n, wholeByPriority)], [tuition]);
    const { bill } = extendBill(first, {
      kind: 'add_discount',
      discount: fixed('late', 20_000n, onTuition),
    });
    const { bill: after } = removeLine(bill, 'bus');
    expect(after.discounts.map((d) => [d.discountTypeId, d.amountKobo])).toEqual([
      ['help', 110_000n * N],
      ['late', 10_000n * N],
    ]);
  });

  it('only a line on the bill can come off', () => {
    expect(() => removeLine(build([]), 'trip')).toThrow('not on the bill');
  });
});
