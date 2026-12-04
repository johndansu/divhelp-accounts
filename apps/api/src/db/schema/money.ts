import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  unique,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { isoDate, kobo, stamp } from './columns.js';
import {
  cashSource,
  matchSource,
  moneyAccountKind,
  movementDirection,
  statementLineStatus,
} from './enums.js';
import { shared, users } from './people.js';

/** Full account numbers are printed on bills, so they live in school_settings, not here. */
export const moneyAccounts = pgTable(
  'money_accounts',
  {
    ...shared(),
    name: text('name').notNull(),
    kind: moneyAccountKind('kind').notNull(),
    bankName: text('bank_name'),
    accountNumberLast4: text('account_number_last4'),
    openingBalanceKobo: kobo('opening_balance_kobo')
      .notNull()
      .default(sql`0`),
    openingOn: isoDate('opening_on').notNull(),
    isActive: boolean('is_active').notNull().default(true),
  },
  (t) => [check('money_accounts_last4', sql`${t.accountNumberLast4} ~ '^[0-9]{4}$'`)],
);

/** Append-only. The amount is always positive; the direction gives the sign. */
export const cashMovements = pgTable(
  'cash_movements',
  {
    ...shared(),
    moneyAccountId: uuid('money_account_id')
      .notNull()
      .references(() => moneyAccounts.id),
    direction: movementDirection('direction').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
    postedOn: isoDate('posted_on').notNull(),
    sourceType: cashSource('source_type').notNull(),
    sourceId: uuid('source_id'),
    // Links the two sides of a transfer between accounts.
    transferId: uuid('transfer_id'),
    reversesMovementId: uuid('reverses_movement_id')
      .unique()
      .references((): AnyPgColumn => cashMovements.id),
  },
  (t) => [
    index('cash_movements_account_date').on(t.moneyAccountId, t.postedOn),
    index('cash_movements_source').on(t.sourceType, t.sourceId),
    check('cash_movements_amount', sql`${t.amountKobo} > 0`),
  ],
);

export const reconciliations = pgTable(
  'reconciliations',
  {
    ...shared(),
    moneyAccountId: uuid('money_account_id')
      .notNull()
      .references(() => moneyAccounts.id),
    // The first day of the month.
    month: isoDate('month').notNull(),
    statementBalanceKobo: kobo('statement_balance_kobo').notNull(),
    appBalanceKobo: kobo('app_balance_kobo').notNull(),
    differenceKobo: kobo('difference_kobo').notNull(),
    note: text('note'),
    lockedAt: stamp('locked_at'),
    lockedBy: uuid('locked_by').references(() => users.id),
  },
  (t) => [
    unique('reconciliations_account_month').on(t.moneyAccountId, t.month),
    check('reconciliations_first_of_month', sql`extract(day from ${t.month}) = 1`),
  ],
);

export const bankStatementImports = pgTable('bank_statement_imports', {
  ...shared(),
  moneyAccountId: uuid('money_account_id')
    .notNull()
    .references(() => moneyAccounts.id),
  fileName: text('file_name').notNull(),
  statementFrom: isoDate('statement_from').notNull(),
  statementTo: isoDate('statement_to').notNull(),
  lineCount: integer('line_count').notNull(),
  importedAt: stamp('imported_at').notNull().defaultNow(),
  importedBy: uuid('imported_by')
    .notNull()
    .references(() => users.id),
});

/**
 * Not a money record: a line never changes a balance. Its status changes as it is matched,
 * so it is not append-only; every match, skip and unmatch writes to audit_log instead.
 */
export const bankStatementLines = pgTable(
  'bank_statement_lines',
  {
    ...shared(),
    importId: uuid('import_id')
      .notNull()
      .references(() => bankStatementImports.id),
    moneyAccountId: uuid('money_account_id')
      .notNull()
      .references(() => moneyAccounts.id),
    postedOn: isoDate('posted_on').notNull(),
    narration: text('narration'),
    reference: text('reference'),
    referenceNormalized: text('reference_normalized'),
    direction: movementDirection('direction').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
    // Not unique: two genuine lines can look the same (rules §10).
    lineFingerprint: text('line_fingerprint').notNull(),
    status: statementLineStatus('status').notNull().default('unmatched'),
    skipReason: text('skip_reason'),
    matchedBy: uuid('matched_by').references(() => users.id),
    matchedAt: stamp('matched_at'),
  },
  (t) => [
    index('bank_statement_lines_fingerprint').on(t.lineFingerprint),
    index('bank_statement_lines_account_status').on(t.moneyAccountId, t.status),
    check('bank_statement_lines_amount', sql`${t.amountKobo} > 0`),
    check(
      'bank_statement_lines_skip_reason',
      sql`${t.status} <> 'skipped' OR coalesce(btrim(${t.skipReason}), '') <> ''`,
    ),
  ],
);

export const bankStatementMatches = pgTable(
  'bank_statement_matches',
  {
    ...shared(),
    statementLineId: uuid('statement_line_id')
      .notNull()
      .references(() => bankStatementLines.id),
    sourceType: matchSource('source_type').notNull(),
    sourceId: uuid('source_id').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
  },
  (t) => [
    // A record matches one statement line only.
    unique('bank_statement_matches_source').on(t.sourceType, t.sourceId),
    index('bank_statement_matches_line').on(t.statementLineId),
    check('bank_statement_matches_amount', sql`${t.amountKobo} > 0`),
  ],
);
