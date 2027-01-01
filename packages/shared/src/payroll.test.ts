import { describe, expect, it } from 'vitest';
import { newId } from './ids.js';
import {
  bankScheduleLayoutRequest,
  NIGERIA_TAX_ACT_2025,
  payComponentRequest,
  staffPayRequest,
  staffRequest,
  submitPayrollPayload,
  taxTableRequest,
} from './payroll.js';
import { SYNC_ACTION_PERMISSION } from './sync.js';

const messages = (result: { success: boolean; error?: { issues: { message: string }[] } }) =>
  result.success ? [] : result.error!.issues.map((issue) => issue.message);

describe('staff', () => {
  const good = {
    staffNo: 'DHS-001',
    fullName: 'Ngozi Okafor',
    staffType: 'teaching',
    employedOn: '2024-09-01',
  };

  it('keeps private fields left out, and refuses a bank account that is not 10 digits', () => {
    const parsed = staffRequest.parse(good);
    expect(parsed.bankAccountNumber).toBeUndefined();
    expect(parsed.leftOn).toBeNull();
    expect(staffRequest.parse({ ...good, bankAccountNumber: '' }).bankAccountNumber).toBe('');
    expect(messages(staffRequest.safeParse({ ...good, bankAccountNumber: '12345' }))).toEqual([
      'Enter the 10-digit account number.',
    ]);
  });

  it('refuses leaving before starting', () => {
    expect(messages(staffRequest.safeParse({ ...good, leftOn: '2024-08-31' }))).toEqual([
      'The day they left cannot be before the day they started.',
    ]);
  });
});

describe('pay components', () => {
  const basic = newId();

  it('pay parts are fixed; employer contributions and percentages need a rate and pay parts', () => {
    expect(
      messages(payComponentRequest.safeParse({ name: 'Bonus', kind: 'earning', calc: 'loan' })),
    ).toEqual(['Pay parts are fixed amounts.']);
    expect(
      messages(
        payComponentRequest.safeParse({
          name: 'Employer pension',
          kind: 'employer_contribution',
          calc: 'fixed',
        }),
      ),
    ).toEqual(['An employer contribution is a percentage of pay.']);
    expect(
      messages(
        payComponentRequest.safeParse({ name: 'Pension', kind: 'deduction', calc: 'percent_of' }),
      ),
    ).toEqual(['Enter the percentage.', 'Choose the pay parts it is worked on.']);
    expect(
      payComponentRequest.safeParse({
        name: 'Pension',
        kind: 'deduction',
        calc: 'percent_of',
        percentBp: 800,
        appliesTo: [basic],
      }).success,
    ).toBe(true);
  });
});

describe('PAYE band table', () => {
  it('may start empty, as it ships (rules §11)', () => {
    expect(taxTableRequest.safeParse({ effectiveFrom: '2026-01-01', bands: [] }).success).toBe(
      true,
    );
  });

  it('bands go up in order, and only the last has no limit', () => {
    const result = taxTableRequest.safeParse({
      effectiveFrom: '2026-01-01',
      bands: [
        { upToKobo: '100000000', rateBp: 0 },
        { upToKobo: '50000000', rateBp: 1000 },
        { upToKobo: null, rateBp: 1500 },
        { upToKobo: '900000000', rateBp: 2000 },
      ],
    });
    expect(messages(result)).toEqual([
      'Each band must go higher than the one before.',
      'Only the last band has no upper limit.',
      'The last band has no upper limit.',
    ]);
  });
});

describe('the Nigeria Tax Act 2025 figures (John, 1 Jan 2027)', () => {
  it('are a table the PAYE form can save, with the rent relief', () => {
    const { effectiveFrom, bands, rentRelief } = NIGERIA_TAX_ACT_2025;
    const result = taxTableRequest.safeParse({
      effectiveFrom,
      bands,
      reliefs: [{ kind: 'rent_paid', ...rentRelief }],
    });
    expect(result.success).toBe(true);
    // ₦800,000 at 0%, the next ₦2.2m at 15%, ₦9m at 18%, ₦13m at 21%, ₦25m at 23%, then 25%.
    expect(bands.map((band) => band.upToKobo)).toEqual([
      '80000000',
      '300000000',
      '1200000000',
      '2500000000',
      '5000000000',
      null,
    ]);
    expect(rentRelief).toEqual({ rateBp: 2000, capKobo: '50000000' });
  });
});

describe("a person's pay", () => {
  const row = { payComponentId: newId(), enabled: true };
  it('may carry their yearly rent, in whole kobo, or leave it as it is', () => {
    const base = { effectiveFromMonth: '2026-02-01', rows: [row] };
    expect(staffPayRequest.safeParse({ ...base, yearlyRentKobo: '120000000' }).success).toBe(true);
    expect(staffPayRequest.safeParse({ ...base, yearlyRentKobo: '0' }).success).toBe(true);
    expect(staffPayRequest.parse(base).yearlyRentKobo).toBeUndefined();
    expect(staffPayRequest.safeParse({ ...base, yearlyRentKobo: '12.5' }).success).toBe(false);
  });
});

describe('bank payment file layout', () => {
  it('uses each column once', () => {
    const column = { field: 'amount', header: 'Amount' };
    expect(messages(bankScheduleLayoutRequest.safeParse({ columns: [column, column] }))).toEqual([
      'Each column can be used once.',
    ]);
  });
});

describe('payroll actions', () => {
  it('a submit needs somebody to pay, and each action has its permission', () => {
    const result = submitPayrollPayload.safeParse({
      runId: newId(),
      approvalId: newId(),
      staffCount: 0,
      totalGrossKobo: '1',
      totalNetKobo: '0',
    });
    expect(messages(result)).toEqual(['There is nobody to pay this month.']);
    expect(SYNC_ACTION_PERMISSION['payroll.adjust']).toBe('payroll.prepare');
    expect(SYNC_ACTION_PERMISSION['payroll.mark_paid']).toBe('payroll.mark_paid');
  });
});
