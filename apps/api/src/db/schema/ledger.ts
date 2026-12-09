import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, unique, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { isoDate, kobo, stamp } from './columns.js';
import { billLineKind, entryType, paymentMethod } from './enums.js';
import { discountTypes, feeItems } from './fees.js';
import { moneyAccounts } from './money.js';
import { approvals, shared } from './people.js';
import { classes, students, terms } from './school.js';

export const bills = pgTable(
  'bills',
  {
    ...shared(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id),
    termId: uuid('term_id')
      .notNull()
      .references(() => terms.id),
    classId: uuid('class_id')
      .notNull()
      .references(() => classes.id),
    // A snapshot at generation. Shown on the bill, never posted (rules §4).
    broughtForwardKobo: kobo('brought_forward_kobo').notNull(),
    netKobo: kobo('net_kobo').notNull(),
    generatedAt: stamp('generated_at').notNull().defaultNow(),
    billNo: text('bill_no').notNull().unique(),
  },
  (t) => [unique('bills_student_term').on(t.studentId, t.termId), index('bills_term').on(t.termId)],
);

/**
 * A bill's lines keep their bill order through their UUIDv7 ids, which are made in order on
 * one device; allocation uses that order to break ties (rules §6, step 3).
 * amount_kobo is positive for both kinds: line_kind gives the sign.
 */
export const billLines = pgTable(
  'bill_lines',
  {
    ...shared(),
    billId: uuid('bill_id')
      .notNull()
      .references(() => bills.id),
    feeItemId: uuid('fee_item_id')
      .notNull()
      .references(() => feeItems.id),
    description: text('description').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
    lineKind: billLineKind('line_kind').notNull(),
    discountTypeId: uuid('discount_type_id').references(() => discountTypes.id),
    // Empty for a ₦0 line, which posts nothing.
    ledgerEntryId: uuid('ledger_entry_id')
      .unique()
      .references((): AnyPgColumn => ledgerEntries.id),
  },
  (t) => [
    index('bill_lines_bill').on(t.billId),
    check(
      'bill_lines_amount',
      sql`(${t.lineKind} = 'charge' AND ${t.amountKobo} >= 0) OR (${t.lineKind} = 'discount' AND ${t.amountKobo} > 0)`,
    ),
    check(
      'bill_lines_discount_type',
      sql`(${t.lineKind} = 'discount') = (${t.discountTypeId} IS NOT NULL)`,
    ),
  ],
);

/**
 * The single source of truth for what each student owes (rules §2). Append-only: the
 * database refuses UPDATE and DELETE. Whether an entry has been reversed is worked out from
 * the reversal that points at it (John, 4 Dec 2026), so nothing here ever has to change.
 */
export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    ...shared(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id),
    // The term the entry is posted in. A reversal of a closed-term entry gets the open term.
    termId: uuid('term_id')
      .notNull()
      .references(() => terms.id),
    entryType: entryType('entry_type').notNull(),
    // Signed: positive means the student owes more, negative owes less.
    amountKobo: kobo('amount_kobo').notNull(),
    postedOn: isoDate('posted_on').notNull(),
    feeItemId: uuid('fee_item_id').references(() => feeItems.id),
    sourceType: text('source_type'),
    sourceId: uuid('source_id'),
    // One reversal per entry.
    reversesEntryId: uuid('reverses_entry_id')
      .unique()
      .references((): AnyPgColumn => ledgerEntries.id),
    reason: text('reason'),
  },
  (t) => [
    index('ledger_entries_student_date').on(t.studentId, t.postedOn),
    index('ledger_entries_term').on(t.termId),
    check(
      'ledger_entries_sign',
      sql`(${t.entryType} IN ('charge', 'credit_transfer_out', 'refund') AND ${t.amountKobo} > 0)
        OR (${t.entryType} IN ('discount', 'payment', 'credit_transfer_in', 'write_off') AND ${t.amountKobo} < 0)
        OR (${t.entryType} = 'reversal' AND ${t.amountKobo} <> 0)
        OR (${t.entryType}::text = 'opening_balance' AND ${t.amountKobo} <> 0 AND ${t.feeItemId} IS NULL)`,
    ),
    check(
      'ledger_entries_reversal_link',
      sql`(${t.entryType} = 'reversal') = (${t.reversesEntryId} IS NOT NULL)`,
    ),
    check('ledger_entries_not_self', sql`${t.reversesEntryId} <> ${t.id}`),
    check(
      'ledger_entries_reversal_reason',
      sql`${t.entryType} <> 'reversal' OR coalesce(btrim(${t.reason}), '') <> ''`,
    ),
  ],
);

/** Append-only. */
export const payments = pgTable(
  'payments',
  {
    ...shared(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id),
    ledgerEntryId: uuid('ledger_entry_id')
      .notNull()
      .unique()
      .references(() => ledgerEntries.id),
    amountKobo: kobo('amount_kobo').notNull(),
    postedOn: isoDate('posted_on').notNull(),
    method: paymentMethod('method').notNull(),
    moneyAccountId: uuid('money_account_id')
      .notNull()
      .references(() => moneyAccounts.id),
    reference: text('reference'),
    // Uppercase, no spaces (rules §6), for the duplicate check.
    referenceNormalized: text('reference_normalized'),
    receiptNo: text('receipt_no').notNull().unique(),
    payerName: text('payer_name'),
    duplicateOverrideReason: text('duplicate_override_reason'),
  },
  (t) => [
    index('payments_account_reference').on(t.moneyAccountId, t.referenceNormalized),
    index('payments_student').on(t.studentId),
    check('payments_amount', sql`${t.amountKobo} > 0`),
    check('payments_receipt_no', sql`${t.receiptNo} ~ '^[A-Z]+-[0-9]{6,}$'`),
  ],
);

/** Rebuilt whenever a student's ledger changes, so it is the one money table rows leave. */
export const paymentAllocations = pgTable(
  'payment_allocations',
  {
    ...shared(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id),
    chargeEntryId: uuid('charge_entry_id')
      .notNull()
      .references(() => ledgerEntries.id),
    amountKobo: kobo('amount_kobo').notNull(),
  },
  (t) => [
    unique('payment_allocations_pair').on(t.paymentId, t.chargeEntryId),
    index('payment_allocations_charge').on(t.chargeEntryId),
    check('payment_allocations_amount', sql`${t.amountKobo} > 0`),
  ],
);

export const creditTransfers = pgTable(
  'credit_transfers',
  {
    ...shared(),
    fromStudentId: uuid('from_student_id')
      .notNull()
      .references(() => students.id),
    toStudentId: uuid('to_student_id')
      .notNull()
      .references(() => students.id),
    amountKobo: kobo('amount_kobo').notNull(),
    outEntryId: uuid('out_entry_id')
      .notNull()
      .unique()
      .references(() => ledgerEntries.id),
    inEntryId: uuid('in_entry_id')
      .notNull()
      .unique()
      .references(() => ledgerEntries.id),
    approvalId: uuid('approval_id').references(() => approvals.id),
  },
  (t) => [
    check('credit_transfers_amount', sql`${t.amountKobo} > 0`),
    check('credit_transfers_two_students', sql`${t.fromStudentId} <> ${t.toStudentId}`),
  ],
);

export const refunds = pgTable(
  'refunds',
  {
    ...shared(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id),
    amountKobo: kobo('amount_kobo').notNull(),
    ledgerEntryId: uuid('ledger_entry_id')
      .notNull()
      .unique()
      .references(() => ledgerEntries.id),
    moneyAccountId: uuid('money_account_id')
      .notNull()
      .references(() => moneyAccounts.id),
    method: paymentMethod('method').notNull(),
    reference: text('reference'),
    approvalId: uuid('approval_id').references(() => approvals.id),
  },
  (t) => [check('refunds_amount', sql`${t.amountKobo} > 0`)],
);
