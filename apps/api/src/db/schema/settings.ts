import { sql } from 'drizzle-orm';
import { check, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { stamp } from './columns.js';
import { shared } from './people.js';
import { terms } from './school.js';

/** One row only. */
export const schoolSettings = pgTable(
  'school_settings',
  {
    ...shared(),
    schoolName: text('school_name').notNull(),
    address: text('address'),
    phone: text('phone'),
    email: text('email'),
    logoKey: text('logo_key'),
    billFooterText: text('bill_footer_text'),
    bankDetailsOnBill: jsonb('bank_details_on_bill'),
    currency: text('currency').notNull().default('NGN'),
    currentTermId: uuid('current_term_id').references(() => terms.id),
    approvalThresholds: jsonb('approval_thresholds'),
    // Minutes without activity before the app locks (docs/03: 1 hour on office PCs, John 1 Jan 2027).
    lockOfficePcMinutes: integer('lock_office_pc_minutes').notNull().default(60),
    lockOtherMinutes: integer('lock_other_minutes').notNull().default(30),
    // The bank payment file's columns in order, each { field, header } (John, 6 Dec 2026).
    // Empty until an Admin changes it: the simple layout is used.
    bankScheduleLayout: jsonb('bank_schedule_layout'),
  },
  (t) => [
    uniqueIndex('school_settings_one_row').on(sql`(true)`),
    check('school_settings_ngn', sql`${t.currency} = 'NGN'`),
    check(
      'school_settings_lock_minutes',
      sql`${t.lockOfficePcMinutes} BETWEEN 1 AND 240 AND ${t.lockOtherMinutes} BETWEEN 1 AND 240`,
    ),
  ],
);

/**
 * The nightly check of every student's cached balance against their ledger (rules §2;
 * John, 4 Dec 2026). Written by divhelp_check_balances(); append-only.
 * differences is a list of { student_id, cached_kobo, ledger_kobo }, kobo as strings.
 */
export const balanceChecks = pgTable(
  'balance_checks',
  {
    ...shared(),
    checkedAt: stamp('checked_at').notNull().defaultNow(),
    studentsChecked: integer('students_checked').notNull(),
    differencesFound: integer('differences_found').notNull(),
    differences: jsonb('differences')
      .notNull()
      .default(sql`'[]'::jsonb`),
  },
  (t) => [
    check('balance_checks_counts', sql`${t.differencesFound} BETWEEN 0 AND ${t.studentsChecked}`),
  ],
);
