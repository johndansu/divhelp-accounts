import { describe, expect, it } from 'vitest';
import {
  canEditPayrollRun,
  computePayslip,
  payeMonthly,
  payrollTransition,
  progressiveTax,
  type DeductionInput,
  type PayslipInput,
  type TaxTable,
} from './payroll.js';

const N = 100n;
const PAY_PARTS = ['basic', 'housing', 'transport'];

const earnings = [
  { componentId: 'basic', name: 'Basic', amountKobo: 150_000n * N },
  { componentId: 'housing', name: 'Housing', amountKobo: 50_000n * N },
  { componentId: 'transport', name: 'Transport', amountKobo: 30_000n * N },
];
const pension: DeductionInput = {
  kind: 'percent_of',
  componentId: 'pension',
  name: 'Pension',
  percentBp: 800n,
  appliesTo: PAY_PARTS,
};
const cooperative: DeductionInput = {
  kind: 'fixed',
  componentId: 'coop',
  name: 'Cooperative',
  amountKobo: 5_000n * N,
};
const advance = (balanceNaira: bigint, startMonth = '2026-09'): DeductionInput => ({
  kind: 'loan',
  componentId: 'advance',
  name: 'Salary advance',
  loanId: 'loan1',
  balanceKobo: balanceNaira * N,
  monthlyRepaymentKobo: 20_000n * N,
  startMonth,
});

// A test table only: real bands come from the school's tax adviser (rules §11).
const testTable: TaxTable = {
  bands: [
    { upToKobo: 1_000_000n * N, rateBp: 0n },
    { upToKobo: 2_000_000n * N, rateBp: 1_000n },
    { upToKobo: null, rateBp: 2_000n },
  ],
  reliefs: [],
};
const paye = (table: TaxTable): DeductionInput => ({
  kind: 'band_table',
  componentId: 'paye',
  name: 'PAYE',
  appliesTo: PAY_PARTS,
  table,
});

function slip(extra: Partial<PayslipInput> = {}) {
  return computePayslip({
    month: '2026-10',
    employedOn: '2020-01-01',
    leftOn: null,
    earnings,
    deductions: [pension, advance(25_000n), cooperative, paye(testTable)],
    employerContributions: [
      {
        componentId: 'pension-er',
        name: 'Employer pension',
        percentBp: 1_000n,
        appliesTo: PAY_PARTS,
      },
    ],
    ...extra,
  });
}

describe('computePayslip', () => {
  it('S1 (worked example E): gross, deductions and net', () => {
    const result = slip();
    expect(result.grossKobo).toBe(230_000n * N);
    const byId = Object.fromEntries(result.deductions.map((d) => [d.componentId, d.amountKobo]));
    expect(byId.pension).toBe(18_400n * N);
    expect(byId.advance).toBe(20_000n * N);
    expect(byId.coop).toBe(5_000n * N);
    // Yearly taxable 12 × 230,000 = 2,760,000: 1,000,000 at 0%, 1,000,000 at 10%, 760,000 at 20%.
    expect(byId.paye).toBe(21_000n * N); // (0 + 100,000 + 152,000) ÷ 12
    expect(result.netKobo).toBe(186_600n * N - (byId.paye ?? 0n));
  });

  it('S2: the advance takes what is left, then stops and is cleared', () => {
    const second = slip({ deductions: [advance(5_000n)] });
    expect(second.deductions[0]).toMatchObject({
      amountKobo: 5_000n * N,
      loanBalanceAfterKobo: 0n,
      loanCleared: true,
    });
    const third = slip({ deductions: [advance(0n)] });
    expect(third.deductions[0]).toMatchObject({ amountKobo: 0n, loanCleared: true });
    const first = slip({ deductions: [advance(25_000n)] });
    expect(first.deductions[0]).toMatchObject({
      loanBalanceAfterKobo: 5_000n * N,
      loanCleared: false,
    });
  });

  it('takes no loan repayment before its start month', () => {
    const early = slip({ deductions: [advance(25_000n, '2026-11')] });
    expect(early.deductions[0]).toMatchObject({
      amountKobo: 0n,
      loanBalanceAfterKobo: 25_000n * N,
    });
  });

  it('S3: employer pension is shown, not taken from net pay', () => {
    const result = slip({ deductions: [] });
    expect(result.employerContributions[0]?.amountKobo).toBe(23_000n * N);
    expect(result.netKobo).toBe(230_000n * N);
  });

  it('S4: with an empty band table there is no PAYE figure, and a warning', () => {
    const result = slip({ deductions: [paye({ bands: [], reliefs: [] })] });
    expect(result.deductions[0]?.amountKobo).toBeNull();
    expect(result.warnings.map((w) => w.code)).toEqual(['no_tax_bands']);
    expect(result.netKobo).toBe(230_000n * N);
  });

  it('pro-rates each earning line on its own, and pension on the pro-rated pay', () => {
    // docs/11 open question 3 and John's answer on question 4.
    const result = slip({ employedOn: '2026-10-10', deductions: [pension, cooperative] });
    expect(result.daysEmployed).toBe(22);
    expect(result.daysInMonth).toBe(31);
    expect(result.earnings.map((e) => e.amountKobo)).toEqual([10_645_161n, 3_548_387n, 2_129_032n]);
    expect(result.grossKobo).toBe(16_322_580n); // ₦163,225.80
    const byId = Object.fromEntries(result.deductions.map((d) => [d.componentId, d.amountKobo]));
    expect(byId.pension).toBe(1_305_806n); // 8% of 16,322,580 = 1,305,806.4
    expect(byId.coop).toBe(5_000n * N); // fixed deductions are not pro-rated
  });

  it('pays nothing for a month the staff member was not employed', () => {
    const result = slip({ employedOn: '2026-11-01', deductions: [] });
    expect(result.daysEmployed).toBe(0);
    expect(result.grossKobo).toBe(0n);
  });

  it('warns when deductions are more than gross pay', () => {
    const big: DeductionInput = {
      kind: 'fixed',
      componentId: 'big',
      name: 'Big',
      amountKobo: 300_000n * N,
    };
    expect(slip({ deductions: [big] }).warnings.map((w) => w.code)).toEqual(['net_below_zero']);
  });

  it('refuses bad set-up data', () => {
    expect(() => slip({ earnings: [{ componentId: 'b', name: 'B', amountKobo: -1n }] })).toThrow(
      RangeError,
    );
    expect(() =>
      slip({ deductions: [{ kind: 'fixed', componentId: 'f', name: 'F', amountKobo: -1n }] }),
    ).toThrow(RangeError);
    expect(() =>
      slip({ deductions: [{ ...pension, appliesTo: ['bonus'] } as DeductionInput] }),
    ).toThrow(RangeError);
  });
});

describe('progressiveTax', () => {
  it('works band by band on a yearly amount, giving kobo × basis points', () => {
    expect(progressiveTax(2_760_000n * N, testTable.bands)).toBe(25_200_000n * 10_000n);
    expect(progressiveTax(500_000n * N, testTable.bands)).toBe(0n);
    expect(progressiveTax(0n, testTable.bands)).toBe(0n);
  });

  it('refuses a table with no top band, or bands out of order', () => {
    expect(() => progressiveTax(1n, [{ upToKobo: 10n, rateBp: 100n }])).toThrow(RangeError);
    expect(() =>
      progressiveTax(1n, [
        { upToKobo: 10n, rateBp: 100n },
        { upToKobo: 5n, rateBp: 100n },
        { upToKobo: null, rateBp: 100n },
      ]),
    ).toThrow(RangeError);
    expect(() => progressiveTax(1n, [{ upToKobo: null, rateBp: -1n }])).toThrow(RangeError);
  });
});

describe('payeMonthly', () => {
  it('takes reliefs off the yearly pay before the bands, and rounds once', () => {
    const table: TaxTable = {
      bands: [
        { upToKobo: 800_000n * N, rateBp: 0n },
        { upToKobo: null, rateBp: 1_500n },
      ],
      reliefs: [
        { kind: 'fixed_yearly', amountKobo: 200_000n * N },
        { kind: 'percent_of_yearly_gross', rateBp: 1_000n, capKobo: 100_000n * N },
        { kind: 'percent_of_yearly_gross', rateBp: 100n, capKobo: null },
        { kind: 'deduction', componentId: 'pension' },
      ],
    };
    const result = payeMonthly({
      monthlyTaxableKobo: 230_000n * N,
      monthlyGrossKobo: 230_000n * N,
      deductionsKobo: new Map([['pension', 18_400n * N]]),
      table,
    });
    // Yearly 2,760,000 − 200,000 − 100,000 (10% capped) − 27,600 (1%) − 220,800 (pension × 12)
    // = 2,211,600. Tax = (2,211,600 − 800,000) × 15% = 211,740. Monthly 17,645.
    expect(result).toBe(1_764_500n);
  });

  describe('rent relief (Nigeria Tax Act 2025, John 1 Jan 2027)', () => {
    // The 2026 bands, as the PAYE setup fills them in: cumulative yearly limits.
    const bands2026 = [
      { upToKobo: 800_000n * N, rateBp: 0n },
      { upToKobo: 3_000_000n * N, rateBp: 1_500n },
      { upToKobo: 12_000_000n * N, rateBp: 1_800n },
      { upToKobo: 25_000_000n * N, rateBp: 2_100n },
      { upToKobo: 50_000_000n * N, rateBp: 2_300n },
      { upToKobo: null, rateBp: 2_500n },
    ];
    const table: TaxTable = {
      bands: bands2026,
      reliefs: [
        { kind: 'deduction', componentId: 'pension' },
        { kind: 'rent_paid', rateBp: 2_000n, capKobo: 500_000n * N },
      ],
    };
    // Worked example E's pay: ₦230,000 a month, pension ₦18,400.
    const paye = (yearlyRentKobo?: bigint) =>
      payeMonthly({
        monthlyTaxableKobo: 230_000n * N,
        monthlyGrossKobo: 230_000n * N,
        deductionsKobo: new Map([['pension', 18_400n * N]]),
        yearlyRentKobo,
        table,
      });

    it('with no rent, takes nothing off for it', () => {
      // 2,760,000 − 220,800 pension = 2,539,200. (2,539,200 − 800,000) × 15% = 260,880 a year.
      expect(paye()).toBe(21_740n * N);
      expect(paye(0n)).toBe(21_740n * N);
    });

    it('takes 20% of the yearly rent off before the bands', () => {
      // Rent ₦1,200,000: relief 240,000. 2,539,200 − 240,000 = 2,299,200.
      // (2,299,200 − 800,000) × 15% = 224,880 a year, 18,740 a month.
      expect(paye(1_200_000n * N)).toBe(18_740n * N);
    });

    it('takes at most ₦500,000, however high the rent', () => {
      // Rent ₦3,000,000: 20% is 600,000, capped at 500,000. 2,039,200 taxable.
      // (2,039,200 − 800,000) × 15% = 185,880 a year, 15,490 a month.
      expect(paye(3_000_000n * N)).toBe(15_490n * N);
      expect(paye(2_500_000n * N)).toBe(15_490n * N);
    });

    it('rounds once, from a rent that leaves a fraction of a kobo', () => {
      // Rent ₦1,000,000.05: relief 200,000.01. Taxable 2,339,199.99; tax 230,879.9985 a year,
      // 19,239.99987... a month, which rounds to 19,240.00.
      expect(paye(100_000_005n)).toBe(1_924_000n);
    });

    it('works across the higher bands', () => {
      // ₦1,250,000 a month, no pension or rent: 15,000,000 a year.
      // 0 + 2,200,000 × 15% + 9,000,000 × 18% + 3,000,000 × 21% = 2,580,000 a year.
      expect(
        payeMonthly({
          monthlyTaxableKobo: 1_250_000n * N,
          monthlyGrossKobo: 1_250_000n * N,
          deductionsKobo: new Map(),
          table: { bands: bands2026, reliefs: [] },
        }),
      ).toBe(215_000n * N);
    });

    it('has no cap when the table sets none, and refuses a negative rent', () => {
      const uncapped: TaxTable = {
        bands: bands2026,
        reliefs: [{ kind: 'rent_paid', rateBp: 2_000n, capKobo: null }],
      };
      // 2,760,000 − 600,000 = 2,160,000. (2,160,000 − 800,000) × 15% = 204,000 a year.
      expect(
        payeMonthly({
          monthlyTaxableKobo: 230_000n * N,
          monthlyGrossKobo: 230_000n * N,
          deductionsKobo: new Map(),
          yearlyRentKobo: 3_000_000n * N,
          table: uncapped,
        }),
      ).toBe(17_000n * N);
      expect(() => paye(-1n)).toThrow(RangeError);
    });

    it("reaches the payslip from the person's yearly rent", () => {
      const slip = computePayslip({
        month: '2026-02',
        employedOn: '2020-01-06',
        leftOn: null,
        earnings,
        deductions: [
          pension,
          { kind: 'band_table', componentId: 'paye', name: 'PAYE', appliesTo: PAY_PARTS, table },
        ],
        employerContributions: [],
        yearlyRentKobo: 1_200_000n * N,
      });
      expect(slip.deductions.find((line) => line.componentId === 'paye')?.amountKobo).toBe(
        18_740n * N,
      );
    });
  });

  it('never goes below zero when reliefs are larger than pay', () => {
    expect(
      payeMonthly({
        monthlyTaxableKobo: 10n,
        monthlyGrossKobo: 10n,
        deductionsKobo: new Map(),
        table: {
          bands: [{ upToKobo: null, rateBp: 1_000n }],
          reliefs: [{ kind: 'fixed_yearly', amountKobo: 1_000n }],
        },
      }),
    ).toBe(0n);
  });

  it('is null with no bands, and refuses a relief for a deduction it does not have', () => {
    const base = {
      monthlyTaxableKobo: 10n,
      monthlyGrossKobo: 10n,
      deductionsKobo: new Map<string, bigint>(),
    };
    expect(payeMonthly({ ...base, table: { bands: [], reliefs: [] } })).toBeNull();
    expect(() =>
      payeMonthly({
        ...base,
        table: {
          bands: [{ upToKobo: null, rateBp: 1n }],
          reliefs: [{ kind: 'deduction', componentId: 'x' }],
        },
      }),
    ).toThrow(RangeError);
  });
});

describe('payroll run', () => {
  it('S5: only a draft can be edited', () => {
    expect(canEditPayrollRun('draft')).toBe(true);
    for (const status of ['submitted', 'approved', 'paid'] as const) {
      expect(canEditPayrollRun(status)).toBe(false);
    }
  });

  it('moves draft → submitted → approved → paid, and a rejection goes back to draft', () => {
    expect(payrollTransition('draft', 'submit')).toEqual({ ok: true, value: 'submitted' });
    expect(payrollTransition('submitted', 'approve')).toEqual({ ok: true, value: 'approved' });
    expect(payrollTransition('submitted', 'reject')).toEqual({ ok: true, value: 'draft' });
    expect(payrollTransition('approved', 'mark_paid')).toEqual({ ok: true, value: 'paid' });
    expect(payrollTransition('draft', 'approve')).toMatchObject({
      ok: false,
      refusal: { code: 'wrong_status' },
    });
    expect(payrollTransition('paid', 'submit')).toMatchObject({
      ok: false,
      refusal: { code: 'wrong_status' },
    });
  });
});
