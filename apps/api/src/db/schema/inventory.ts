import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  numeric,
  pgTable,
  text,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { isoDate, kobo } from './columns.js';
import { stockCountStatus, stockMovementType } from './enums.js';
import { feeItems } from './fees.js';
import { ledgerEntries } from './ledger.js';
import { moneyAccounts } from './money.js';
import { shared, users } from './people.js';
import { students } from './school.js';

/**
 * Average cost keeps four decimal places of a kobo (rules §12). It is read as a string and
 * turned into the scaled bigint packages/accounting uses (AVG_COST_SCALE), never a float.
 */
const avgCost = (name: string) => numeric(name, { precision: 20, scale: 4, mode: 'string' });

export const inventoryItems = pgTable(
  'inventory_items',
  {
    ...shared(),
    sku: text('sku').notNull().unique(),
    name: text('name').notNull(),
    category: text('category'),
    unit: text('unit').notNull(),
    sellingPriceKobo: kobo('selling_price_kobo').notNull(),
    reorderLevel: integer('reorder_level').notNull().default(0),
    // Caches, rebuilt from stock_movements.
    qtyOnHand: integer('qty_on_hand').notNull().default(0),
    avgCostKobo: avgCost('avg_cost_kobo').notNull().default('0'),
    // A fee item of kind "stock", so a sale can go on the student's bill.
    feeItemId: uuid('fee_item_id').references(() => feeItems.id),
    isActive: boolean('is_active').notNull().default(true),
  },
  // No check that qty_on_hand stays at or above zero: two PCs can sell the last items
  // offline, and the server keeps both sales and flags it (rules §13, John, 6 Dec 2026).
  (t) => [check('inventory_items_price', sql`${t.sellingPriceKobo} >= 0`)],
);

/** Append-only. qty is signed: positive in, negative out. */
export const stockMovements = pgTable(
  'stock_movements',
  {
    ...shared(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => inventoryItems.id),
    movementType: stockMovementType('movement_type').notNull(),
    qty: integer('qty').notNull(),
    unitCostKobo: kobo('unit_cost_kobo'),
    totalCostKobo: kobo('total_cost_kobo'),
    postedOn: isoDate('posted_on').notNull(),
    supplier: text('supplier'),
    studentId: uuid('student_id').references(() => students.id),
    ledgerEntryId: uuid('ledger_entry_id').references(() => ledgerEntries.id),
    issuedTo: text('issued_to'),
    reason: text('reason'),
    // A purchase: the account the supplier was paid from (John, 6 Dec 2026).
    moneyAccountId: uuid('money_account_id').references(() => moneyAccounts.id),
    avgCostAfter: avgCost('avg_cost_after'),
    qtyAfter: integer('qty_after'),
  },
  (t) => [
    index('stock_movements_item_date').on(t.itemId, t.postedOn),
    check('stock_movements_qty', sql`${t.qty} <> 0`),
    check(
      'stock_movements_direction',
      sql`(${t.movementType} NOT IN ('purchase', 'opening') OR ${t.qty} > 0)
        AND (${t.movementType} NOT IN ('sale', 'issue') OR ${t.qty} < 0)`,
    ),
    check(
      'stock_movements_sale_student',
      sql`${t.movementType} <> 'sale' OR ${t.studentId} IS NOT NULL`,
    ),
    check('stock_movements_cost', sql`${t.totalCostKobo} IS NULL OR ${t.totalCostKobo} >= 0`),
  ],
);

export const stockCounts = pgTable('stock_counts', {
  ...shared(),
  countedOn: isoDate('counted_on').notNull(),
  status: stockCountStatus('status').notNull().default('open'),
  countedBy: uuid('counted_by').references(() => users.id),
});

export const stockCountLines = pgTable(
  'stock_count_lines',
  {
    ...shared(),
    stockCountId: uuid('stock_count_id')
      .notNull()
      .references(() => stockCounts.id),
    itemId: uuid('item_id')
      .notNull()
      .references(() => inventoryItems.id),
    systemQty: integer('system_qty').notNull(),
    countedQty: integer('counted_qty'),
    adjustmentMovementId: uuid('adjustment_movement_id').references(
      (): AnyPgColumn => stockMovements.id,
    ),
  },
  (t) => [check('stock_count_lines_counted', sql`${t.countedQty} IS NULL OR ${t.countedQty} >= 0`)],
);
