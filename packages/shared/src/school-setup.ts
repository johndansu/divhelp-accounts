import { z } from 'zod';

// Setup, School details and letterhead, and Money accounts (docs/04 A11, docs/03: Admin only).
// Both are changed online and reach the office PCs at their next sync (docs/06 §3).

/** Trimmed; an empty box is saved as nothing, so print leaves the line off. */
const optionalText = (max: number, what: string) =>
  z
    .string()
    .trim()
    .max(max, `Keep ${what} under ${max} characters.`)
    .transform((value) => (value === '' ? null : value))
    .nullable();

const requiredText = (max: number, missing: string, what: string) =>
  z
    .string({ message: missing })
    .trim()
    .min(1, missing)
    .max(max, `Keep ${what} under ${max} characters.`);

const optionalEmail = z
  .string()
  .trim()
  .toLowerCase()
  .transform((value) => (value === '' ? null : value))
  .pipe(z.email({ message: 'Enter an email address, for example office@example.com.' }).nullable())
  .nullable();

/** The letterhead school-wide papers carry: reports, statements, the cash book (docs/02). */
export const letterheadRequest = z.object({
  schoolName: requiredText(100, 'Enter the name printed at the top of reports.', 'the name'),
  address: optionalText(200, 'the address'),
  phone: optionalText(40, 'the phone number'),
  email: optionalEmail,
  billFooterText: optionalText(300, 'the note'),
});

/** A Nigerian bank account number (NUBAN) is 10 digits. */
export const bankDetailRequest = z.object({
  bank: requiredText(60, 'Enter the bank, like GTBank.', 'the bank name'),
  accountName: requiredText(100, 'Enter the account name, as the bank shows it.', 'the name'),
  accountNumber: z
    .string({ message: 'Enter the 10-digit account number.' })
    .trim()
    .regex(/^\d{10}$/, 'Enter the 10-digit account number.'),
});

export const SCHOOL_MAX_ADDRESSES = 8;
export const SCHOOL_MAX_BANK_ACCOUNTS = 4;

/**
 * One school's own details, printed on its students' bills, receipts and breakdowns (John,
 * 7 and 8 Dec 2026). The name and crest come with the app: the sign-in screen shows them
 * before anyone signs in (schools.ts), so they are not changed here.
 */
export const schoolDetailsRequest = z.object({
  motto: optionalText(100, 'the motto'),
  addresses: z
    .array(requiredText(200, 'Enter the address or remove the line.', 'each address'))
    .max(SCHOOL_MAX_ADDRESSES, `List at most ${SCHOOL_MAX_ADDRESSES} addresses.`),
  phone: optionalText(40, 'the phone number'),
  email: optionalEmail,
  bankDetails: z
    .array(bankDetailRequest)
    .max(SCHOOL_MAX_BANK_ACCOUNTS, `List at most ${SCHOOL_MAX_BANK_ACCOUNTS} bank accounts.`),
});

export const MONEY_ACCOUNT_KINDS = ['bank', 'cash'] as const;
export type MoneyAccountKind = (typeof MONEY_ACCOUNT_KINDS)[number];

/**
 * A money account (rules §10). A bank account names its bank and the last 4 digits of its
 * number, which is all the app keeps (docs/02); cash in hand has neither. The opening balance
 * is what the account held at the start of its opening date.
 */
export const moneyAccountRequest = z
  .object({
    name: requiredText(60, 'Enter the account name, like GTBank Fees.', 'the name'),
    kind: z.enum(MONEY_ACCOUNT_KINDS, { message: 'Choose Bank account or Cash.' }),
    bankName: optionalText(60, 'the bank name'),
    last4: z
      .string()
      .trim()
      .transform((value) => (value === '' ? null : value))
      .pipe(
        z
          .string()
          .regex(/^\d{4}$/, 'Enter the last 4 digits of the account number.')
          .nullable(),
      )
      .nullable(),
    openingBalanceKobo: z
      .string({ message: 'Enter the opening balance.' })
      .regex(/^(0|[1-9]\d*)$/, 'Enter the opening balance in naira, ₦0 or more.'),
    openingOn: z.iso.date({ message: 'Enter the opening date.' }),
    isActive: z.boolean(),
  })
  .superRefine((account, context) => {
    if (account.kind === 'bank' && account.bankName === null) {
      context.addIssue({
        code: 'custom',
        path: ['bankName'],
        message: 'Enter the bank, like GTBank.',
      });
    }
    if (account.kind === 'bank' && account.last4 === null) {
      context.addIssue({
        code: 'custom',
        path: ['last4'],
        message: 'Enter the last 4 digits of the account number.',
      });
    }
  })
  // Cash has no bank: anything typed before switching to Cash is dropped, not saved.
  .transform((account) =>
    account.kind === 'cash' ? { ...account, bankName: null, last4: null } : account,
  );

export type LetterheadRequest = z.infer<typeof letterheadRequest>;
export type SchoolDetailsRequest = z.infer<typeof schoolDetailsRequest>;
export type MoneyAccountRequest = z.infer<typeof moneyAccountRequest>;
