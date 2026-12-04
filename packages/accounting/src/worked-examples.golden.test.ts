// Worked examples A to G from docs/01-accounting-rules.md. These must match to the kobo
// (CLAUDE.md rule 8). They go through the package's public entry point, as the app will.
import { describe, expect, it } from 'vitest';
import {
  allocate,
  balanceStatus,
  billEntries,
  buildBill,
  computePayslip,
  disposalResult,
  EMPTY_STOCK,
  ledgerBalance,
  moveCredit,
  monthlyDepreciation,
  netBookValue,
  receiveStock,
  sellToStudent,
  stockValue,
  averageCostKobo,
  type BillLineInput,
  type LedgerEntry,
} from './index.js';

const naira = (amount: bigint) => amount * 100n;

function feeLine(
  feeItemId: string,
  amount: bigint,
  priority: number,
  kind: BillLineInput['kind'] = 'compulsory',
): BillLineInput {
  return {
    feeItemId,
    description: feeItemId,
    amountKobo: naira(amount),
    kind,
    priority,
    discountable: true,
  };
}

// Example A: JSS 1, First Term 2026/2027, with ₦20,000 brought forward.
const exampleABill = buildBill({
  compulsory: [
    feeLine('tuition', 120_000n, 1),
    feeLine('levy', 15_000n, 2),
    feeLine('books', 25_000n, 3),
  ],
  optional: [feeLine('bus', 30_000n, 5, 'optional')],
  oneOff: [],
  discounts: [
    {
      discountTypeId: 'sibling',
      description: 'Sibling discount',
      valueKind: 'percent',
      value: 1_000n,
      scope: { kind: 'item', feeItemId: 'tuition' },
    },
  ],
  broughtForwardKobo: naira(20_000n),
});

describe('Worked example A: building a bill', () => {
  it('net bill ₦178,000, total due ₦198,000', () => {
    expect(exampleABill.discounts[0]?.amountKobo).toBe(naira(12_000n));
    expect(exampleABill.netKobo).toBe(naira(178_000n));
    expect(exampleABill.broughtForwardKobo).toBe(naira(20_000n));
    expect(exampleABill.totalDueKobo).toBe(naira(198_000n));
  });
});

describe('Worked example B: two discounts on one bill', () => {
  it('scholarship ₦30,000 and sibling ₦12,000, both on the gross: tuition ₦78,000', () => {
    const bill = buildBill({
      compulsory: [feeLine('tuition', 120_000n, 1)],
      optional: [],
      oneOff: [],
      discounts: [
        {
          discountTypeId: 'scholarship',
          description: 'Scholarship',
          valueKind: 'percent',
          value: 2_500n,
          scope: { kind: 'item', feeItemId: 'tuition' },
        },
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
    expect(bill.discounts.map((d) => d.amountKobo)).toEqual([naira(30_000n), naira(12_000n)]);
    expect(bill.discountKobo).toBe(naira(42_000n));
    expect(bill.netKobo).toBe(naira(78_000n));
  });
});

describe('Worked example C: a part payment', () => {
  it('₦20,000 to arrears, ₦80,000 to tuition, ₦98,000 owing', () => {
    let id = 0;
    const withIds = (drafts: Omit<LedgerEntry, 'id'>[]) =>
      drafts.map((d) => ({ ...d, id: `e${++id}` }));
    const entries: LedgerEntry[] = [
      {
        id: 'arrears',
        termId: 'summer',
        entryType: 'charge',
        amountKobo: naira(20_000n),
        postedOn: '2026-07-01',
        feeItemId: 'tuition',
      },
      ...withIds(billEntries(exampleABill, { termId: 'first', postedOn: '2026-09-01' })),
      {
        id: 'pay',
        termId: 'first',
        entryType: 'payment',
        amountKobo: -naira(100_000n),
        postedOn: '2026-09-08',
      },
    ];
    const result = allocate({
      entries,
      termRank: new Map([
        ['summer', 0],
        ['first', 1],
      ]),
      feeItemPriority: new Map([
        ['tuition', 1],
        ['levy', 2],
        ['books', 3],
        ['bus', 5],
      ]),
    });

    expect(result.allocations.map((a) => [a.toEntryId, a.amountKobo])).toEqual([
      ['arrears', naira(20_000n)],
      ['e1', naira(80_000n)],
    ]);
    const left = Object.fromEntries(
      result.charges.map((c) => [c.feeItemId + ':' + c.termId, c.outstandingKobo]),
    );
    expect(left).toEqual({
      'tuition:summer': 0n,
      'tuition:first': naira(28_000n),
      'levy:first': naira(15_000n),
      'books:first': naira(25_000n),
      'bus:first': naira(30_000n),
    });
    expect(ledgerBalance(entries)).toBe(naira(98_000n));
  });
});

describe('Worked example D: overpayment, then a sibling transfer', () => {
  it('credit ₦5,000, moved to a sibling who then owes ₦55,000', () => {
    const balance = naira(45_000n) - naira(50_000n);
    expect(balanceStatus(balance)).toEqual({ kind: 'credit', amountKobo: naira(5_000n) });

    const transfer = moveCredit({
      fromBalanceKobo: balance,
      amountKobo: naira(5_000n),
      transferId: 'tr1',
      postedOn: '2026-09-10',
      fromTermId: 'first',
      toTermId: 'first',
    });
    expect(transfer.ok).toBe(true);
    if (!transfer.ok) return;
    expect(balance + transfer.value.out.amountKobo).toBe(0n);
    expect(naira(60_000n) + transfer.value.in.amountKobo).toBe(naira(55_000n));
  });
});

describe('Worked example E: one payslip', () => {
  it('gross ₦230,000, net ₦186,600 before PAYE; the advance then takes the ₦5,000 left', () => {
    const parts = ['basic', 'housing', 'transport'];
    const payslip = (advanceLeft: bigint) =>
      computePayslip({
        month: '2026-10',
        employedOn: '2020-01-01',
        leftOn: null,
        earnings: [
          { componentId: 'basic', name: 'Basic', amountKobo: naira(150_000n) },
          { componentId: 'housing', name: 'Housing', amountKobo: naira(50_000n) },
          { componentId: 'transport', name: 'Transport', amountKobo: naira(30_000n) },
        ],
        deductions: [
          {
            kind: 'percent_of',
            componentId: 'pension',
            name: 'Pension',
            percentBp: 800n,
            appliesTo: parts,
          },
          {
            kind: 'loan',
            componentId: 'advance',
            name: 'Salary advance',
            loanId: 'l1',
            balanceKobo: naira(advanceLeft),
            monthlyRepaymentKobo: naira(20_000n),
            startMonth: '2026-01',
          },
          { kind: 'fixed', componentId: 'coop', name: 'Cooperative', amountKobo: naira(5_000n) },
        ],
        employerContributions: [],
      });

    const october = payslip(25_000n);
    expect(october.grossKobo).toBe(naira(230_000n));
    expect(october.deductions.map((d) => d.amountKobo)).toEqual([
      naira(18_400n),
      naira(20_000n),
      naira(5_000n),
    ]);
    expect(october.netKobo).toBe(naira(186_600n));
    expect(payslip(5_000n).deductions[1]?.amountKobo).toBe(naira(5_000n));
  });
});

describe('Worked example F: weighted average cost', () => {
  it('average ₦3,300; 75 left worth ₦247,500; profit ₦42,500', () => {
    const opening = receiveStock(EMPTY_STOCK, 40n, naira(120_000n));
    expect(averageCostKobo(opening)).toBe(naira(3_000n));
    expect(stockValue(opening)).toBe(naira(120_000n));

    const bought = receiveStock(opening, 60n, naira(210_000n));
    expect(bought.qtyOnHand).toBe(100n);
    expect(averageCostKobo(bought)).toBe(naira(3_300n));
    expect(stockValue(bought)).toBe(naira(330_000n));

    const sale = sellToStudent(bought, 25n, naira(5_000n));
    expect(sale.ok).toBe(true);
    if (!sale.ok) return;
    expect(sale.value.state.qtyOnHand).toBe(75n);
    expect(averageCostKobo(sale.value.state)).toBe(naira(3_300n));
    expect(stockValue(sale.value.state)).toBe(naira(247_500n));
    expect(sale.value.chargeKobo).toBe(naira(125_000n));
    expect(sale.value.costKobo).toBe(naira(82_500n));
    expect(sale.value.profitKobo).toBe(naira(42_500n));
  });
});

describe('Worked example G: a generator', () => {
  const generator = {
    purchasedOn: '2026-03-15',
    costKobo: naira(4_800_000n),
    residualKobo: naira(300_000n),
    usefulLifeYears: 5,
    depreciates: true,
  };

  it('₦75,000 a month from April; NBV ₦4,125,000 at 31 Dec 2026', () => {
    expect(monthlyDepreciation(generator)).toBe(naira(75_000n));
    expect(netBookValue(generator, '2026-03-31')).toBe(naira(4_800_000n));
    expect(netBookValue(generator, '2026-04-30')).toBe(naira(4_725_000n));
    expect(netBookValue(generator, '2026-12-31')).toBe(naira(4_125_000n));
  });

  it('sold 10 Jun 2027 for ₦3,500,000: 15 months, NBV ₦3,675,000, loss ₦175,000', () => {
    expect(disposalResult(generator, '2027-06-10', naira(3_500_000n))).toEqual({
      months: 15,
      depreciationKobo: naira(1_125_000n),
      nbvKobo: naira(3_675_000n),
      gainLossKobo: -naira(175_000n),
    });
  });
});
