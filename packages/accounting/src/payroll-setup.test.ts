import { describe, expect, it } from 'vitest';
import { computePayslip, type TaxTable } from './payroll.js';
import {
  buildPayslipInput,
  computePayroll,
  loanLineKey,
  loanRemaining,
  parseTaxTable,
  payrollPayouts,
  payrollTotals,
  paySettingsInForce,
  payslipOrder,
  rentInForce,
  taxTableFor,
  type PayComponentSetup,
  type PayslipSetup,
  type StaffLoanSetup,
} from './payroll-setup.js';

const N = 100n;

const component = (
  id: string,
  kind: PayComponentSetup['kind'],
  calc: PayComponentSetup['calc'],
  extra: Partial<PayComponentSetup> = {},
): PayComponentSetup => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  kind,
  calc,
  percentBp: null,
  appliesTo: [],
  isActive: true,
  ...extra,
});

const PAY_PARTS = ['basic', 'housing', 'transport'];
const COMPONENTS: readonly PayComponentSetup[] = [
  component('basic', 'earning', 'fixed'),
  component('housing', 'earning', 'fixed'),
  component('transport', 'earning', 'fixed'),
  component('pension', 'deduction', 'percent_of', { percentBp: 800n, appliesTo: PAY_PARTS }),
  component('loans', 'deduction', 'loan'),
  component('cooperative', 'deduction', 'fixed'),
  component('paye', 'deduction', 'band_table', { appliesTo: PAY_PARTS }),
  component('employer', 'employer_contribution', 'percent_of', {
    percentBp: 1_000n,
    appliesTo: PAY_PARTS,
  }),
];

const pay = (payComponentId: string, naira: bigint | null, effectiveFromMonth = '2026-01') => ({
  payComponentId,
  amountKobo: naira === null ? null : naira * N,
  enabled: true,
  effectiveFromMonth,
});

const advance = (deductedBeforeNaira = 0n): StaffLoanSetup => ({
  loanId: 'adv1',
  kind: 'advance',
  principalKobo: 25_000n * N,
  monthlyRepaymentKobo: 20_000n * N,
  startMonth: '2026-10',
  deductedBeforeKobo: deductedBeforeNaira * N,
});

// A test table only: the school's tax adviser gives the real bands (rules §11).
const testTable: TaxTable = {
  bands: [
    { upToKobo: 1_000_000n * N, rateBp: 0n },
    { upToKobo: null, rateBp: 1_000n },
  ],
  reliefs: [{ kind: 'deduction', componentId: 'pension' }],
};

function setup(extra: Partial<PayslipSetup> = {}): PayslipSetup {
  return {
    month: '2026-10',
    employedOn: '2020-01-01',
    leftOn: null,
    components: COMPONENTS,
    settings: [
      pay('basic', 150_000n),
      pay('housing', 50_000n),
      pay('transport', 30_000n),
      pay('cooperative', 5_000n),
    ],
    adjustments: [],
    loans: [advance()],
    taxTables: [{ effectiveFrom: '2026-01-01', table: testTable }],
    ...extra,
  };
}

const slipOf = (extra: Partial<PayslipSetup> = {}) =>
  computePayslip(buildPayslipInput(setup(extra)));
const amounts = (lines: readonly { componentId: string; amountKobo: bigint | null }[]) =>
  Object.fromEntries(lines.map((line) => [line.componentId, line.amountKobo]));

describe('buildPayslipInput (rules §11)', () => {
  it('worked example E from setup: gross ₦230,000, pension ₦18,400, advance ₦20,000, cooperative ₦5,000', () => {
    const payslip = slipOf();
    expect(payslip.grossKobo).toBe(230_000n * N);
    const deductions = amounts(payslip.deductions);
    expect(deductions).toMatchObject({
      pension: 18_400n * N,
      [loanLineKey('adv1')]: 20_000n * N,
      cooperative: 5_000n * N,
    });
    // PAYE: (12 × ₦230,000 − 12 × ₦18,400 − ₦1,000,000) × 10% ÷ 12.
    expect(deductions.paye).toBe(12_826_67n);
    expect(payslip.netKobo).toBe(
      230_000n * N - 18_400n * N - 20_000n * N - 5_000n * N - 12_826_67n,
    );
    expect(amounts(payslip.employerContributions)).toEqual({ employer: 23_000n * N });
    expect(payslip.deductions.find((line) => line.loanId === 'adv1')?.name).toBe(
      'Salary advance repayment',
    );
  });

  it('a loan stops at zero: the next month takes the ₦5,000 left, then nothing', () => {
    const next = slipOf({ month: '2026-11', loans: [advance(20_000n)] });
    const line = next.deductions.find((item) => item.loanId === 'adv1')!;
    expect(line).toMatchObject({ amountKobo: 5_000n * N, loanCleared: true });
    const after = slipOf({ month: '2026-12', loans: [advance(25_000n)] });
    expect(after.deductions.some((item) => item.loanId === 'adv1')).toBe(false);
    expect(loanRemaining({ principalKobo: 10n, deductedBeforeKobo: 15n })).toBe(0n);
  });

  it('leaves out a loan before its start month, and names a loan by its kind', () => {
    const early = slipOf({ month: '2026-09' });
    expect(early.deductions.some((item) => item.loanId === 'adv1')).toBe(false);
    const loan = slipOf({ loans: [{ ...advance(), loanId: 'l2', kind: 'loan' }] });
    expect(loan.deductions.find((item) => item.loanId === 'l2')?.name).toBe('Loan repayment');
  });

  it('uses the latest pay setup in force for the month: a raise from November', () => {
    const settings = [...setup().settings, pay('basic', 180_000n, '2026-11')];
    expect(slipOf({ settings }).grossKobo).toBe(230_000n * N);
    expect(slipOf({ settings, month: '2026-11' }).grossKobo).toBe(260_000n * N);
    // Two rows from the same month: the later one in the list counts.
    const twice = [...settings, pay('basic', 170_000n, '2026-11')];
    expect(slipOf({ settings: twice, month: '2026-11' }).grossKobo).toBe(250_000n * N);
    // An older row later in the list does not undo the raise.
    const older = [pay('basic', 180_000n, '2026-11'), ...setup().settings];
    expect(slipOf({ settings: older, month: '2026-11' }).grossKobo).toBe(260_000n * N);
  });

  it("this month's adjustments: a new amount, a one-off, and a deduction left off", () => {
    const payslip = slipOf({
      components: [...COMPONENTS, component('bonus', 'earning', 'fixed')],
      adjustments: [
        { payComponentId: 'cooperative', amountKobo: 2_000n * N },
        { payComponentId: 'bonus', amountKobo: 10_000n * N },
        { payComponentId: 'pension', amountKobo: null },
        { payComponentId: 'loans', amountKobo: null },
      ],
    });
    expect(payslip.grossKobo).toBe(240_000n * N);
    const deductions = amounts(payslip.deductions);
    expect(deductions.cooperative).toBe(2_000n * N);
    expect(deductions.pension).toBeUndefined();
    expect(Object.keys(deductions).some((key) => key.startsWith('loan:'))).toBe(false);
  });

  it('a fixed deduction left off this month, a fixed pay part with no amount, and a percentage that keeps its rate', () => {
    const payslip = slipOf({
      settings: [...setup().settings, pay('transport', null, '2026-06')],
      adjustments: [
        { payComponentId: 'cooperative', amountKobo: null },
        // An amount means nothing to a percentage: it stays on, at its own rate.
        { payComponentId: 'pension', amountKobo: 1n },
      ],
    });
    expect(payslip.grossKobo).toBe(200_000n * N);
    expect(amounts(payslip.deductions).cooperative).toBeUndefined();
    expect(amounts(payslip.deductions).pension).toBe(16_000n * N);
  });

  it('switched off for the person: no line; a fixed amount of nothing or switched off: no line', () => {
    const payslip = slipOf({
      settings: [
        ...setup().settings,
        { ...pay('employer', null), enabled: false },
        { ...pay('paye', null), enabled: false },
        { ...pay('transport', 30_000n), enabled: false, effectiveFromMonth: '2026-06' },
        pay('cooperative', 0n, '2026-06'),
      ],
    });
    expect(payslip.grossKobo).toBe(200_000n * N);
    expect(payslip.employerContributions).toEqual([]);
    expect(amounts(payslip.deductions).paye).toBeUndefined();
    expect(amounts(payslip.deductions).cooperative).toBeUndefined();
    // Pension is worked on the pay parts this person has.
    expect(amounts(payslip.deductions).pension).toBe(16_000n * N);
  });

  it('leaves out inactive components, and a relief for a deduction the person does not have', () => {
    const payslip = slipOf({
      components: COMPONENTS.map((item) =>
        item.id === 'housing' || item.id === 'pension' ? { ...item, isActive: false } : item,
      ),
    });
    expect(payslip.grossKobo).toBe(180_000n * N);
    // No pension, so no pension relief: (12 × ₦180,000 − ₦1,000,000) × 10% ÷ 12.
    expect(amounts(payslip.deductions).paye).toBe(9_666_67n);
  });

  it('with no tax table in force, there is no PAYE figure and a warning', () => {
    const payslip = slipOf({ taxTables: [] });
    expect(amounts(payslip.deductions).paye).toBeNull();
    expect(payslip.warnings.map((warning) => warning.code)).toEqual(['no_tax_bands']);
  });

  it('refuses setup it cannot use', () => {
    const bad = (item: PayComponentSetup) => () =>
      buildPayslipInput(setup({ components: [...COMPONENTS, item] }));
    expect(bad(component('extra', 'earning', 'percent_of'))).toThrow(RangeError);
    expect(bad(component('er', 'employer_contribution', 'fixed'))).toThrow(RangeError);
    expect(bad(component('er2', 'employer_contribution', 'percent_of'))).toThrow(RangeError);
    expect(bad(component('pct', 'deduction', 'percent_of'))).toThrow(RangeError);
  });
});

describe('taxTableFor', () => {
  const later: TaxTable = { bands: [{ upToKobo: null, rateBp: 500n }], reliefs: [] };

  it('takes the latest table starting on or before the last day of the month', () => {
    const versions = [
      { effectiveFrom: '2026-10-15', table: later },
      { effectiveFrom: '2026-01-01', table: testTable },
      { effectiveFrom: '2026-12-01', table: { bands: [], reliefs: [] } },
    ];
    expect(taxTableFor('2026-09', versions)).toBe(testTable);
    expect(taxTableFor('2026-10', versions)).toBe(later);
    expect(taxTableFor('2026-02', [{ effectiveFrom: '2026-02-28', table: later }])).toBe(later);
    expect(taxTableFor('2025-12', versions)).toEqual({ bands: [], reliefs: [] });
  });
});

describe('payrollPayouts (rules §11, John 6 Dec 2026)', () => {
  it('net pay for each payslip and one total per deduction, never loan repayments', () => {
    const line = (payComponentId: string, naira: bigint, isLoan = false) => ({
      payComponentId,
      amountKobo: naira * N,
      isLoan,
    });
    const result = payrollPayouts([
      {
        payslipId: 'p1',
        netKobo: 170_000n * N,
        deductions: [line('pension', 18_400n), line('loans', 20_000n, true), line('coop', 5_000n)],
      },
      {
        payslipId: 'p2',
        netKobo: 90_000n * N,
        deductions: [line('pension', 8_000n), line('coop', 0n)],
      },
      { payslipId: 'p3', netKobo: 0n, deductions: [] },
    ]);
    expect(result).toEqual({
      netPay: [
        { payslipId: 'p1', amountKobo: 170_000n * N },
        { payslipId: 'p2', amountKobo: 90_000n * N },
      ],
      remittances: [
        { payComponentId: 'pension', amountKobo: 26_400n * N },
        { payComponentId: 'coop', amountKobo: 5_000n * N },
      ],
      totalKobo: 291_400n * N,
    });
  });
});

describe('parseTaxTable', () => {
  it('reads bands and every kind of relief as docs/02 stores them', () => {
    expect(
      parseTaxTable(
        [
          { up_to_kobo: '100000000', rate_bp: 0 },
          { up_to_kobo: null, rate_bp: 1500 },
        ],
        [
          { kind: 'fixed_yearly', amount_kobo: '20000000' },
          { kind: 'percent_of_yearly_gross', rate_bp: 2000, cap_kobo: null },
          { kind: 'percent_of_yearly_gross', rate_bp: 100, cap_kobo: '5000' },
          { kind: 'deduction', component_id: 'pension' },
          { kind: 'rent_paid', rate_bp: 2000, cap_kobo: '50000000' },
          { kind: 'rent_paid', rate_bp: 2000, cap_kobo: null },
        ],
      ),
    ).toEqual({
      bands: [
        { upToKobo: 100_000_000n, rateBp: 0n },
        { upToKobo: null, rateBp: 1_500n },
      ],
      reliefs: [
        { kind: 'fixed_yearly', amountKobo: 20_000_000n },
        { kind: 'percent_of_yearly_gross', rateBp: 2_000n, capKobo: null },
        { kind: 'percent_of_yearly_gross', rateBp: 100n, capKobo: 5_000n },
        { kind: 'deduction', componentId: 'pension' },
        { kind: 'rent_paid', rateBp: 2_000n, capKobo: 50_000_000n },
        { kind: 'rent_paid', rateBp: 2_000n, capKobo: null },
      ],
    });
    expect(parseTaxTable(null, undefined)).toEqual({ bands: [], reliefs: [] });
  });

  it('refuses what it cannot read, rather than guess', () => {
    expect(() => parseTaxTable({}, [])).toThrow(RangeError);
    expect(() => parseTaxTable([{ up_to_kobo: 12.5, rate_bp: 0 }], [])).toThrow(RangeError);
    expect(() => parseTaxTable([{ up_to_kobo: null, rate_bp: 1.5 }], [])).toThrow(RangeError);
    expect(() => parseTaxTable([], [{ kind: 'deduction' }])).toThrow(RangeError);
    expect(() => parseTaxTable([], [{ kind: 'mystery' }])).toThrow(RangeError);
  });
});

describe('payslipOrder', () => {
  it('pay parts first, then deductions, then employer contributions, each in the order made', () => {
    const order = payslipOrder([
      component('b-employer', 'employer_contribution', 'percent_of'),
      component('c-pension', 'deduction', 'percent_of'),
      component('b-housing', 'earning', 'fixed'),
      component('a-basic', 'earning', 'fixed'),
      component('a-paye', 'deduction', 'band_table'),
      component('a-paye', 'deduction', 'band_table'),
    ]);
    expect(order.map((item) => item.id)).toEqual([
      'a-basic',
      'b-housing',
      'a-paye',
      'a-paye',
      'c-pension',
      'b-employer',
    ]);
  });
});

describe('computePayroll (rules §11)', () => {
  const person = (staffId: string, extra: Partial<PayslipSetup> = {}) => {
    const { employedOn, leftOn, settings, adjustments, loans } = setup(extra);
    return { staffId, employedOn, leftOn, settings, adjustments, loans };
  };

  it('pays everyone employed in the month who has pay, in the order given', () => {
    const slips = computePayroll({
      month: '2026-10',
      components: COMPONENTS,
      taxTables: [{ effectiveFrom: '2026-01-01', table: testTable }],
      people: [
        person('ngozi'),
        // Starts in November: no payslip for October.
        person('joins', { employedOn: '2026-11-02' }),
        // Left in September.
        person('left', { employedOn: '2020-01-01', leftOn: '2026-09-30' }),
        // Nothing set up yet.
        person('unpaid', { settings: [], loans: [] }),
        person('tunde', { loans: [] }),
      ],
    });
    expect(slips.map((slip) => slip.staffId)).toEqual(['ngozi', 'tunde']);
    expect(slips[0]!.payslip).toEqual(slipOf());
    expect(payrollTotals(slips.map((slip) => slip.payslip))).toEqual({
      staffCount: 2,
      grossKobo: 460_000n * N,
      netKobo: 2n * slipOf().netKobo + 20_000n * N,
    });
  });

  it("works each person's PAYE with their own rent", () => {
    const table: TaxTable = {
      ...testTable,
      reliefs: [...testTable.reliefs, { kind: 'rent_paid', rateBp: 2_000n, capKobo: 500_000n * N }],
    };
    const rents = [{ yearlyRentKobo: 1_200_000n * N, effectiveFromMonth: '2026-01' }];
    const slips = computePayroll({
      month: '2026-10',
      components: COMPONENTS,
      taxTables: [{ effectiveFrom: '2026-01-01', table }],
      people: [{ ...person('renter'), rents }, person('owner')],
    });
    expect(slips.map((slip) => amounts(slip.payslip.deductions).paye)).toEqual([
      1_082_667n,
      1_282_667n,
    ]);
  });

  it('totals an empty month as nothing', () => {
    expect(payrollTotals([])).toEqual({ staffCount: 0, grossKobo: 0n, netKobo: 0n });
  });
});

describe('paySettingsInForce', () => {
  it("gives each item's latest setting from the month or before", () => {
    const rows = [
      pay('basic', 150_000n),
      pay('basic', 180_000n, '2026-11'),
      pay('housing', 50_000n),
    ];
    expect(paySettingsInForce(rows, '2026-10').get('basic')?.amountKobo).toBe(150_000n * N);
    expect(paySettingsInForce(rows, '2026-12').get('basic')?.amountKobo).toBe(180_000n * N);
    expect(paySettingsInForce(rows, '2025-12').size).toBe(0);
  });
});

describe('rentInForce (rent relief, John 1 Jan 2027)', () => {
  const rents = [
    { yearlyRentKobo: 1_200_000n * N, effectiveFromMonth: '2026-01' },
    { yearlyRentKobo: 1_500_000n * N, effectiveFromMonth: '2026-11' },
    { yearlyRentKobo: 1_000_000n * N, effectiveFromMonth: '2026-11' },
    // Listed after, but from an earlier month: it does not replace November's.
    { yearlyRentKobo: 900_000n * N, effectiveFromMonth: '2026-03' },
  ];

  it('gives the latest from the month or before, and 0 when there is none', () => {
    expect(rentInForce(rents, '2026-10')).toBe(900_000n * N);
    expect(rentInForce(rents, '2026-02')).toBe(1_200_000n * N);
    // Two from the same month: the one saved last.
    expect(rentInForce(rents, '2026-12')).toBe(1_000_000n * N);
    expect(rentInForce(rents, '2025-12')).toBe(0n);
    expect(rentInForce([], '2026-10')).toBe(0n);
  });

  it('takes the rent relief off before PAYE on the payslip', () => {
    const withRent: TaxTable = {
      ...testTable,
      reliefs: [...testTable.reliefs, { kind: 'rent_paid', rateBp: 2_000n, capKobo: 500_000n * N }],
    };
    const taxTables = [{ effectiveFrom: '2026-01-01', table: withRent }];
    // 2,760,000 − 220,800 pension = 2,539,200; over 1,000,000 at 10% = 153,920 a year.
    expect(amounts(slipOf({ taxTables }).deductions).paye).toBe(1_282_667n);
    // With rent ₦1,200,000, relief 240,000: 2,299,200; 129,920 a year, 10,826.67 a month.
    const rents = [{ yearlyRentKobo: 1_200_000n * N, effectiveFromMonth: '2026-01' }];
    expect(amounts(slipOf({ taxTables, rents }).deductions).paye).toBe(1_082_667n);
  });
});
