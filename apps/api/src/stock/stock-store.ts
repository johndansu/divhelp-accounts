import { formatAvgCost, parseAvgCost, type StockState } from '@divhelp/accounting';
import { newId } from '@divhelp/shared';
import { eq, sql } from 'drizzle-orm';
import type { Tx } from '../db/database.js';
import { inventoryItems, reviewFlags, stockMovements } from '../db/schema/index.js';
import { Refusal } from '../sync/context.js';

// The server's side of rules §13. inventory_items keeps the quantity and the average as a
// cache; every change is a stock movement (append-only) written with them in one
// transaction, the item row locked so two uploads never interleave.

export interface Who {
  readonly userId: string;
  readonly deviceId: string | null;
}

export interface LockedItem {
  readonly id: string;
  readonly name: string;
  readonly unit: string;
  readonly sellingPriceKobo: bigint;
  readonly feeItemId: string | null;
  readonly isActive: boolean;
  readonly state: StockState;
}

/** The item, locked until the transaction ends, or a refusal in words. */
export async function lockItem(tx: Tx, itemId: string): Promise<LockedItem> {
  const [row] = await tx
    .select({
      id: inventoryItems.id,
      name: inventoryItems.name,
      unit: inventoryItems.unit,
      sellingPriceKobo: inventoryItems.sellingPriceKobo,
      feeItemId: inventoryItems.feeItemId,
      isActive: inventoryItems.isActive,
      qtyOnHand: inventoryItems.qtyOnHand,
      avgCostKobo: inventoryItems.avgCostKobo,
    })
    .from(inventoryItems)
    .where(eq(inventoryItems.id, itemId))
    .for('update');
  if (row === undefined) throw new Refusal('This stock item is not on the server. Ask an Admin.');
  return {
    id: row.id,
    name: row.name,
    unit: row.unit,
    sellingPriceKobo: row.sellingPriceKobo,
    feeItemId: row.feeItemId,
    isActive: row.isActive,
    state: { qtyOnHand: BigInt(row.qtyOnHand), avgCost4: parseAvgCost(row.avgCostKobo) },
  };
}

type MovementType = (typeof stockMovements.$inferInsert)['movementType'];

/** One movement and the item's new quantity and average, written together. */
export async function saveMovement(
  tx: Tx,
  who: Who,
  movement: {
    id: string;
    itemId: string;
    type: MovementType;
    qty: bigint;
    unitCostKobo: bigint | null;
    totalCostKobo: bigint | null;
    postedOn: string;
    after: StockState;
    supplier?: string | null;
    studentId?: string | null;
    ledgerEntryId?: string | null;
    issuedTo?: string | null;
    reason?: string | null;
    moneyAccountId?: string | null;
    createdAt?: Date;
  },
): Promise<void> {
  await tx.insert(stockMovements).values({
    id: movement.id,
    itemId: movement.itemId,
    movementType: movement.type,
    qty: Number(movement.qty),
    unitCostKobo: movement.unitCostKobo,
    totalCostKobo: movement.totalCostKobo,
    postedOn: movement.postedOn,
    supplier: movement.supplier ?? null,
    studentId: movement.studentId ?? null,
    ledgerEntryId: movement.ledgerEntryId ?? null,
    issuedTo: movement.issuedTo ?? null,
    reason: movement.reason ?? null,
    moneyAccountId: movement.moneyAccountId ?? null,
    avgCostAfter: formatAvgCost(movement.after.avgCost4),
    qtyAfter: Number(movement.after.qtyOnHand),
    createdBy: who.userId,
    deviceId: who.deviceId,
    ...(movement.createdAt === undefined ? {} : { createdAt: movement.createdAt }),
  });
  await tx
    .update(inventoryItems)
    .set({
      qtyOnHand: Number(movement.after.qtyOnHand),
      avgCostKobo: formatAvgCost(movement.after.avgCost4),
      updatedAt: new Date(),
      version: sql`${inventoryItems.version} + 1`,
    })
    .where(eq(inventoryItems.id, movement.itemId));
}

/**
 * Two PCs sold the last items offline: the server keeps both and an Admin is asked to record
 * the missing stock (rules §13, John, 6 Dec 2026). Returns the words for the PC's Sync status.
 */
export async function flagBelowZero(
  tx: Tx,
  who: Who,
  item: { id: string; name: string; unit: string },
  movementId: string,
  qtyAfter: bigint,
): Promise<string> {
  const reason = `${item.name} is now ${qtyAfter.toString()} on the server: more was sold or issued than was in stock, maybe on two PCs. Both are kept; an Admin records the missing stock with a purchase or a count.`;
  await tx.insert(reviewFlags).values({
    id: newId(),
    kind: 'negative_stock',
    sourceType: 'stock_movements',
    sourceId: movementId,
    relatedIds: [item.id],
    reason,
    createdBy: who.userId,
    deviceId: who.deviceId,
  });
  return reason;
}
