import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { isoDate, kobo } from './columns.js';
import { assetStatus, disposalKind } from './enums.js';
import { moneyAccounts } from './money.js';
import { approvals, shared } from './people.js';

// Expenses, other income and assets share a file because an asset bought through Expenses
// points at its expense, and that expense points back at the asset.

export const assetCategories = pgTable(
  'asset_categories',
  {
    ...shared(),
    name: text('name').notNull(),
    // The start of each tag in this category, "DHC-GEN" → "DHC-GEN-A004" (John, 6 Dec 2026).
    tagCode: text('tag_code').notNull().unique(),
    usefulLifeYears: integer('useful_life_years').notNull(),
    // False for land.
    depreciates: boolean('depreciates').notNull().default(true),
  },
  (t) => [
    check('asset_categories_life', sql`${t.usefulLifeYears} > 0`),
    check('asset_categories_tag_code', sql`${t.tagCode} ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$'`),
  ],
);

export const expenseCategories = pgTable(
  'expense_categories',
  {
    ...shared(),
    name: text('name').notNull(),
    isCapital: boolean('is_capital').notNull().default(false),
    assetCategoryId: uuid('asset_category_id').references(() => assetCategories.id),
    isActive: boolean('is_active').notNull().default(true),
  },
  (t) => [check('expense_categories_capital', sql`${t.isCapital} OR ${t.assetCategoryId} IS NULL`)],
);

export const expenses = pgTable(
  'expenses',
  {
    ...shared(),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => expenseCategories.id),
    amountKobo: kobo('amount_kobo').notNull(),
    postedOn: isoDate('posted_on').notNull(),
    moneyAccountId: uuid('money_account_id')
      .notNull()
      .references(() => moneyAccounts.id),
    payee: text('payee'),
    description: text('description'),
    receiptPhotoKey: text('receipt_photo_key'),
    // When capital.
    assetId: uuid('asset_id').references((): AnyPgColumn => assets.id),
  },
  (t) => [
    index('expenses_date').on(t.postedOn),
    check('expenses_amount', sql`${t.amountKobo} > 0`),
  ],
);

export const incomeCategories = pgTable('income_categories', {
  ...shared(),
  name: text('name').notNull(),
  isActive: boolean('is_active').notNull().default(true),
});

export const otherIncome = pgTable(
  'other_income',
  {
    ...shared(),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => incomeCategories.id),
    amountKobo: kobo('amount_kobo').notNull(),
    postedOn: isoDate('posted_on').notNull(),
    moneyAccountId: uuid('money_account_id')
      .notNull()
      .references(() => moneyAccounts.id),
    payer: text('payer'),
    description: text('description'),
  },
  (t) => [check('other_income_amount', sql`${t.amountKobo} > 0`)],
);

/** Depreciation is worked out on demand from these fields (rules §13), never stored. */
export const assets = pgTable(
  'assets',
  {
    ...shared(),
    tagCode: text('tag_code').notNull().unique(),
    name: text('name').notNull(),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => assetCategories.id),
    purchasedOn: isoDate('purchased_on').notNull(),
    costKobo: kobo('cost_kobo').notNull(),
    residualKobo: kobo('residual_kobo')
      .notNull()
      .default(sql`0`),
    // Copied from the category, and can be changed.
    usefulLifeYears: integer('useful_life_years').notNull(),
    location: text('location'),
    responsiblePerson: text('responsible_person'),
    supplier: text('supplier'),
    expenseId: uuid('expense_id').references((): AnyPgColumn => expenses.id),
    status: assetStatus('status').notNull().default('in_use'),
    notes: text('notes'),
  },
  (t) => [
    check('assets_cost', sql`${t.costKobo} > 0`),
    check('assets_residual', sql`${t.residualKobo} >= 0 AND ${t.residualKobo} <= ${t.costKobo}`),
    check('assets_life', sql`${t.usefulLifeYears} > 0`),
  ],
);

export const assetDisposals = pgTable(
  'asset_disposals',
  {
    ...shared(),
    assetId: uuid('asset_id')
      .notNull()
      .unique()
      .references(() => assets.id),
    disposedOn: isoDate('disposed_on').notNull(),
    kind: disposalKind('kind').notNull(),
    proceedsKobo: kobo('proceeds_kobo')
      .notNull()
      .default(sql`0`),
    nbvAtDisposalKobo: kobo('nbv_at_disposal_kobo').notNull(),
    gainLossKobo: kobo('gain_loss_kobo').notNull(),
    moneyAccountId: uuid('money_account_id').references(() => moneyAccounts.id),
    approvalId: uuid('approval_id').references(() => approvals.id),
  },
  (t) => [check('asset_disposals_proceeds', sql`${t.proceedsKobo} >= 0`)],
);
