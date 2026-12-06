import { describe, expect, it } from 'vitest';
import { newId } from './ids.js';
import {
  bankScheduleLayoutRequest,
  payComponentRequest,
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
