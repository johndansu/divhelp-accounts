import { describe, expect, it } from 'vitest';
import { letterheadRequest, moneyAccountRequest, schoolDetailsRequest } from './school-setup.js';

// Setup, School details and letterhead, and Money accounts (docs/04 A11).

const firstProblem = (result: { success: boolean; error?: { issues: { message: string }[] } }) =>
  result.success ? null : (result.error?.issues[0]?.message ?? null);

describe('letterheadRequest', () => {
  it('saves an empty box as nothing, so print leaves the line off', () => {
    expect(
      letterheadRequest.parse({
        schoolName: ' Div-Help ',
        address: '',
        phone: ' ',
        email: '',
        billFooterText: null,
      }),
    ).toEqual({
      schoolName: 'Div-Help',
      address: null,
      phone: null,
      email: null,
      billFooterText: null,
    });
  });

  it('needs a name and a real email', () => {
    const base = { schoolName: 'Div-Help', address: null, phone: null, billFooterText: null };
    expect(
      firstProblem(letterheadRequest.safeParse({ ...base, schoolName: '', email: null })),
    ).toBe('Enter the name printed at the top of reports.');
    expect(firstProblem(letterheadRequest.safeParse({ ...base, email: 'office' }))).toBe(
      'Enter an email address, for example office@example.com.',
    );
    expect(letterheadRequest.parse({ ...base, email: 'Office@Example.com' }).email).toBe(
      'office@example.com',
    );
  });
});

describe('schoolDetailsRequest', () => {
  const details = { motto: null, addresses: [], phone: null, email: null, bankDetails: [] };

  it('takes a bank account only with its 10-digit number', () => {
    const bank = { bank: 'GTBank', accountName: 'Div-Help College', accountNumber: '012345678' };
    expect(firstProblem(schoolDetailsRequest.safeParse({ ...details, bankDetails: [bank] }))).toBe(
      'Enter the 10-digit account number.',
    );
    expect(
      schoolDetailsRequest.parse({
        ...details,
        bankDetails: [{ ...bank, accountNumber: ' 0123456789 ' }],
      }).bankDetails,
    ).toEqual([{ ...bank, accountNumber: '0123456789' }]);
  });

  it('refuses an empty address line and too many sites', () => {
    expect(firstProblem(schoolDetailsRequest.safeParse({ ...details, addresses: [' '] }))).toBe(
      'Enter the address or remove the line.',
    );
    expect(
      schoolDetailsRequest.safeParse({ ...details, addresses: Array(9).fill('1 Street') }).success,
    ).toBe(false);
  });
});

describe('moneyAccountRequest', () => {
  const bank = {
    name: 'GTBank Fees',
    kind: 'bank',
    bankName: 'GTBank',
    last4: '4821',
    openingBalanceKobo: '125000000',
    openingOn: '2026-09-01',
    isActive: true,
  };

  it('needs the bank and the last 4 digits for a bank account', () => {
    expect(firstProblem(moneyAccountRequest.safeParse({ ...bank, bankName: '' }))).toBe(
      'Enter the bank, like GTBank.',
    );
    expect(firstProblem(moneyAccountRequest.safeParse({ ...bank, last4: '' }))).toBe(
      'Enter the last 4 digits of the account number.',
    );
    expect(firstProblem(moneyAccountRequest.safeParse({ ...bank, last4: '48210' }))).toBe(
      'Enter the last 4 digits of the account number.',
    );
  });

  it('drops the bank and number from cash, and refuses a negative or fractional opening balance', () => {
    expect(moneyAccountRequest.parse({ ...bank, kind: 'cash' })).toMatchObject({
      bankName: null,
      last4: null,
    });
    for (const openingBalanceKobo of ['-1', '1.5', '']) {
      expect(moneyAccountRequest.safeParse({ ...bank, openingBalanceKobo }).success).toBe(false);
    }
  });
});
