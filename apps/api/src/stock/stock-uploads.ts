import {
  adjustStock,
  countLineAdjustment,
  issueStock,
  latestEditWins,
  receiveStock,
  roundHalfUp,
  sellToStudent,
} from '@divhelp/accounting';
import {
  addAssetPayload,
  adjustStockPayload,
  disposeAssetPayload,
  editAssetPayload,
  issueStockPayload,
  needsApproval,
  postStockCountPayload,
  purchaseStockPayload,
  saveStockCountPayload,
  sellStockPayload,
  startStockCountPayload,
  STOCK_CHANGED_MESSAGE,
} from '@divhelp/shared';
import { ConflictException } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { requestApproval } from '../approvals/approvals.service.js';
import { writeAudit } from '../audit/audit.js';
import { activeStudent, openTermFor } from '../billing/bill-changes.js';
import { lockStudent, setNet } from '../billing/bill-store.js';
import type { Tx } from '../db/database.js';
import {
  assetCategories,
  assets,
  billLines,
  bills,
  cashMovements,
  fieldEdits,
  ledgerEntries,
  stockCountLines,
  stockCounts,
} from '../db/schema/index.js';
import { rebuildAllocations } from '../ledger/student-ledger.js';
import { approvalThresholds } from '../settings/settings.controller.js';
import { account } from '../sync/money-uploads.js';
import { parsePayload, Refusal, type Saved, type UploadContext } from '../sync/context.js';
import { flagBelowZero, lockItem, saveMovement, type Who } from './stock-store.js';

// Stock and assets saved on an office PC (docs/06 §3; John, 6 Dec 2026: everything but setup
// works offline). Each action is checked again here. A stock-out that takes the server below
// zero is kept and flagged (rules §13); anything else that clashes is refused in words and
// its PC takes it back.

const who = (context: UploadContext): Who & { deviceId: string } => ({
  userId: context.author.userId,
  deviceId: context.device.id,
});

const via = (context: UploadContext) => ({ via: 'sync', syncEntryId: context.entryId });

function usable(item: { name: string; isActive: boolean }): void {
  if (!item.isActive) throw new Refusal(`${item.name} is no longer stocked. Ask an Admin.`);
}

/** Rules §13: stock in at its cost, paid from an account (John, 6 Dec 2026). */
export async function purchaseStock(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(purchaseStockPayload, payload);
  const item = await lockItem(tx, input.itemId);
  usable(item);
  const paidFrom = await account(tx, input.moneyAccountId, 'purchase', input.postedOn);
  const qty = BigInt(input.qty);
  const totalCostKobo = BigInt(input.totalCostKobo);
  const after = receiveStock(item.state, qty, totalCostKobo);
  await saveMovement(tx, who(context), {
    id: input.movementId,
    itemId: item.id,
    type: 'purchase',
    qty,
    unitCostKobo: roundHalfUp(totalCostKobo, qty),
    totalCostKobo,
    postedOn: input.postedOn,
    after,
    supplier: input.supplier,
    moneyAccountId: paidFrom.id,
  });
  await tx.insert(cashMovements).values({
    id: input.cashMovementId,
    moneyAccountId: paidFrom.id,
    direction: 'out',
    amountKobo: totalCostKobo,
    postedOn: input.postedOn,
    sourceType: 'stock_purchase',
    sourceId: input.movementId,
    createdBy: context.author.userId,
    deviceId: context.device.id,
  });
  await writeAudit(tx, who(context), {
    action: 'create',
    entityType: 'stock_movements',
    entityId: input.movementId,
    after: { ...input, type: 'purchase', ...via(context) },
  });
  return { flag: null };
}

/** Stock issued to a class or department. Past zero on the server: kept, and flagged. */
export async function issueStockTo(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(issueStockPayload, payload);
  const item = await lockItem(tx, input.itemId);
  usable(item);
  const issued = issueStock(item.state, BigInt(input.qty), { allowBelowZero: true });
  /* c8 ignore next -- allowBelowZero never refuses */
  if (!issued.ok) throw new Refusal(issued.refusal.message);
  await saveMovement(tx, who(context), {
    id: input.movementId,
    itemId: item.id,
    type: 'issue',
    qty: -BigInt(input.qty),
    unitCostKobo: null,
    totalCostKobo: issued.value.costKobo,
    postedOn: input.postedOn,
    after: issued.value.state,
    issuedTo: input.issuedTo,
    reason: input.reason,
  });
  await writeAudit(tx, who(context), {
    action: 'create',
    entityType: 'stock_movements',
    entityId: input.movementId,
    after: { ...input, type: 'issue', ...via(context) },
  });
  const flag = issued.value.belowZero
    ? await flagBelowZero(tx, who(context), item, input.movementId, issued.value.state.qtyOnHand)
    : null;
  return { flag };
}

/**
 * Rules §13: the charge at the selling price goes on the student's ledger, and on this term's
 * bill when there is one; the stock goes out at the average cost.
 */
export async function sellStock(tx: Tx, context: UploadContext, payload: unknown): Promise<Saved> {
  const input = parsePayload(sellStockPayload, payload);
  await openTermFor(tx, input.termId);
  await lockStudent(tx, input.studentId);
  await activeStudent(tx, input.studentId);
  const item = await lockItem(tx, input.itemId);
  usable(item);
  if (item.feeItemId === null) {
    throw new Refusal(`${item.name} cannot be charged to a student yet. Ask an Admin.`);
  }
  const qty = BigInt(input.qty);
  const sold = sellToStudent(item.state, qty, item.sellingPriceKobo, { allowBelowZero: true });
  /* c8 ignore next -- allowBelowZero never refuses */
  if (!sold.ok) throw new Refusal(sold.refusal.message);
  if (sold.value.chargeKobo !== BigInt(input.chargeKobo)) {
    throw new Refusal(
      `The selling price of ${item.name} changed. Sell it again after this PC syncs.`,
    );
  }

  const [bill] = await tx
    .select({ id: bills.id, netKobo: bills.netKobo })
    .from(bills)
    .where(and(eq(bills.studentId, input.studentId), eq(bills.termId, input.termId)));
  if (bill === undefined && input.billLineId !== null) {
    throw new Refusal("This student's bill is not on the server. Ask an Admin.");
  }
  const lineId = bill === undefined ? null : (input.billLineId ?? input.movementId);
  const description = `${item.name} × ${input.qty.toLocaleString('en-NG')}`;
  await tx.insert(ledgerEntries).values({
    id: input.ledgerEntryId,
    studentId: input.studentId,
    termId: input.termId,
    entryType: 'charge',
    amountKobo: sold.value.chargeKobo,
    postedOn: input.postedOn,
    feeItemId: item.feeItemId,
    sourceType: lineId === null ? 'stock_movements' : 'bill_line',
    sourceId: lineId ?? input.movementId,
    reason: description,
    createdBy: context.author.userId,
    deviceId: context.device.id,
  });
  if (bill !== undefined && lineId !== null) {
    await tx.insert(billLines).values({
      id: lineId,
      billId: bill.id,
      feeItemId: item.feeItemId,
      description,
      amountKobo: sold.value.chargeKobo,
      lineKind: 'charge',
      ledgerEntryId: input.ledgerEntryId,
      createdBy: context.author.userId,
      deviceId: context.device.id,
    });
    await setNet(tx, bill.id, bill.netKobo + sold.value.chargeKobo);
  }
  await saveMovement(tx, who(context), {
    id: input.movementId,
    itemId: item.id,
    type: 'sale',
    qty: -qty,
    unitCostKobo: null,
    totalCostKobo: sold.value.costKobo,
    postedOn: input.postedOn,
    after: sold.value.state,
    studentId: input.studentId,
    ledgerEntryId: input.ledgerEntryId,
  });
  await rebuildAllocations(tx, input.studentId, who(context));
  await writeAudit(tx, who(context), {
    action: 'create',
    entityType: 'stock_movements',
    entityId: input.movementId,
    after: { ...input, type: 'sale', ...via(context) },
  });
  const flag = sold.value.belowZero
    ? await flagBelowZero(tx, who(context), item, input.movementId, sold.value.state.qtyOnHand)
    : null;
  return { flag };
}

/** An adjustment made now, by the PC's author or by whoever approved it. */
export async function postAdjustment(
  tx: Tx,
  by: Who,
  details: {
    movementId: string;
    itemId: string;
    qtyChange: number;
    reason: string;
    postedOn: string;
    countLineId?: string | null;
  },
): Promise<string | null> {
  const item = await lockItem(tx, details.itemId);
  const adjusted = adjustStock(item.state, BigInt(details.qtyChange), details.reason, {
    allowBelowZero: true,
  });
  /* c8 ignore next -- the reason was checked when it was asked for */
  if (!adjusted.ok) throw new Refusal(adjusted.refusal.message);
  await saveMovement(tx, by, {
    id: details.movementId,
    itemId: item.id,
    type: details.countLineId == null ? 'adjustment' : 'count_adjustment',
    qty: BigInt(details.qtyChange),
    unitCostKobo: null,
    totalCostKobo: adjusted.value.valueKobo,
    postedOn: details.postedOn,
    after: adjusted.value.state,
    reason: details.reason,
  });
  if (details.countLineId != null) {
    await tx
      .update(stockCountLines)
      .set({
        adjustmentMovementId: details.movementId,
        updatedAt: new Date(),
        version: sql`${stockCountLines.version} + 1`,
      })
      .where(eq(stockCountLines.id, details.countLineId));
  }
  return adjusted.value.belowZero
    ? flagBelowZero(tx, by, item, details.movementId, adjusted.value.state.qtyOnHand)
    : null;
}

/** An adjustment that waits for approval: one at a time per item (docs/02). */
async function askToAdjust(
  tx: Tx,
  context: UploadContext,
  approvalId: string,
  item: { id: string; name: string },
  details: Record<string, unknown> & { qtyChange: number },
  valueKobo: bigint,
): Promise<void> {
  try {
    await requestApproval(tx, who(context), {
      id: approvalId,
      kind: 'stock_adjustment',
      entityType: 'inventory_items',
      entityId: item.id,
      requestedAt: context.madeAt,
      payload: {
        action: 'stock.adjust_large',
        ...details,
        itemName: item.name,
        valueKobo: valueKobo.toString(),
      },
    });
  } catch (error) {
    if (error instanceof ConflictException) {
      throw new Refusal(`An adjustment of ${item.name} already waits for approval.`);
    }
    throw error;
  }
}

/** Rules §13: with a reason; above the threshold in value it waits for approval. */
export async function adjustStockItem(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(adjustStockPayload, payload);
  const item = await lockItem(tx, input.itemId);
  usable(item);
  const { stockAdjustmentKobo } = await approvalThresholds(tx);
  const adjusted = adjustStock(item.state, BigInt(input.qtyChange), input.reason, {
    allowBelowZero: true,
    thresholdKobo: stockAdjustmentKobo,
  });
  /* c8 ignore next -- the payload already needs a reason */
  if (!adjusted.ok) throw new Refusal(adjusted.refusal.message);
  const asks =
    adjusted.value.needsApproval || needsApproval(context.author.role, 'stock.adjust_small');
  if (asks !== (input.approvalId !== null)) throw new Refusal(STOCK_CHANGED_MESSAGE);

  const details = {
    movementId: input.movementId,
    itemId: input.itemId,
    qtyChange: input.qtyChange,
    reason: input.reason,
    postedOn: input.postedOn,
  };
  if (input.approvalId !== null) {
    await askToAdjust(tx, context, input.approvalId, item, details, adjusted.value.valueKobo);
    return { flag: null };
  }
  const flag = await postAdjustment(tx, who(context), details);
  await writeAudit(tx, who(context), {
    action: 'create',
    entityType: 'stock_movements',
    entityId: input.movementId,
    after: { ...details, type: 'adjustment', ...via(context) },
  });
  return { flag };
}

/** The count and its lines, with the quantity each item had on the PC at that moment. */
export async function startStockCount(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(startStockCountPayload, payload);
  const [open] = await tx
    .select({ id: stockCounts.id })
    .from(stockCounts)
    .where(eq(stockCounts.status, 'open'))
    .limit(1);
  if (open !== undefined) {
    throw new Refusal('A stock count is already open, maybe from another PC. Finish that one.');
  }
  await tx.insert(stockCounts).values({
    id: input.countId,
    countedOn: input.countedOn,
    status: 'open',
    countedBy: context.author.userId,
    createdBy: context.author.userId,
    deviceId: context.device.id,
  });
  await tx.insert(stockCountLines).values(
    input.lines.map((line) => ({
      id: line.lineId,
      stockCountId: input.countId,
      itemId: line.itemId,
      systemQty: line.systemQty,
      createdBy: context.author.userId,
      deviceId: context.device.id,
    })),
  );
  await writeAudit(tx, who(context), {
    action: 'create',
    entityType: 'stock_counts',
    entityId: input.countId,
    after: { countedOn: input.countedOn, lines: input.lines.length, ...via(context) },
  });
  return { flag: null };
}

async function openCount(tx: Tx, countId: string) {
  const [count] = await tx
    .select({ id: stockCounts.id, status: stockCounts.status })
    .from(stockCounts)
    .where(eq(stockCounts.id, countId))
    .for('update');
  if (count === undefined) throw new Refusal('This stock count is not on the server.');
  if (count.status !== 'open') {
    throw new Refusal('This stock count was already posted, maybe on another PC.');
  }
  return count;
}

/** Quantities found so far. The latest to arrive wins for each line. */
export async function saveStockCount(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(saveStockCountPayload, payload);
  await openCount(tx, input.countId);
  for (const line of input.lines) {
    const saved = await tx
      .update(stockCountLines)
      .set({
        countedQty: line.countedQty,
        updatedAt: new Date(),
        version: sql`${stockCountLines.version} + 1`,
      })
      .where(
        and(eq(stockCountLines.id, line.lineId), eq(stockCountLines.stockCountId, input.countId)),
      )
      .returning({ id: stockCountLines.id });
    if (saved.length === 0) throw new Refusal('A line of this stock count is not on the server.');
  }
  return { flag: null };
}

/**
 * Rules §13: one adjustment per counted line with a difference. A line worth more than the
 * threshold waits for approval (John, 6 Dec 2026). The PC must have seen the same lines.
 */
export async function postStockCount(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(postStockCountPayload, payload);
  await openCount(tx, input.countId);
  const lines = await tx
    .select({
      id: stockCountLines.id,
      itemId: stockCountLines.itemId,
      systemQty: stockCountLines.systemQty,
      countedQty: stockCountLines.countedQty,
    })
    .from(stockCountLines)
    .where(eq(stockCountLines.stockCountId, input.countId));
  const { stockAdjustmentKobo } = await approvalThresholds(tx);
  const given = new Map(input.adjustments.map((row) => [row.lineId, row]));
  const flags: string[] = [];
  let posted = 0;
  for (const line of lines) {
    if (line.countedQty === null) continue;
    const item = await lockItem(tx, line.itemId);
    const difference = countLineAdjustment(
      item.state,
      { systemQty: BigInt(line.systemQty), countedQty: BigInt(line.countedQty) },
      { thresholdKobo: stockAdjustmentKobo },
    );
    const ids = given.get(line.id);
    given.delete(line.id);
    if (difference === null) {
      if (ids !== undefined) throw new Refusal(STOCK_CHANGED_MESSAGE);
      continue;
    }
    if (ids === undefined || difference.needsApproval !== (ids.approvalId !== null)) {
      throw new Refusal(STOCK_CHANGED_MESSAGE);
    }
    const details = {
      movementId: ids.movementId,
      itemId: line.itemId,
      qtyChange: Number(difference.qtyChange),
      reason: `Stock count on ${input.postedOn}`,
      postedOn: input.postedOn,
      countLineId: line.id,
    };
    if (ids.approvalId !== null) {
      await askToAdjust(tx, context, ids.approvalId, item, details, difference.valueKobo);
      continue;
    }
    const flag = await postAdjustment(tx, who(context), details);
    if (flag !== null) flags.push(flag);
    posted += 1;
  }
  if (given.size > 0) throw new Refusal(STOCK_CHANGED_MESSAGE);
  await tx
    .update(stockCounts)
    .set({ status: 'posted', updatedAt: new Date(), version: sql`${stockCounts.version} + 1` })
    .where(eq(stockCounts.id, input.countId));
  await writeAudit(tx, who(context), {
    action: 'create',
    entityType: 'stock_counts',
    entityId: input.countId,
    after: {
      status: 'posted',
      adjusted: posted,
      waiting: input.adjustments.length - posted,
      ...via(context),
    },
  });
  return { flag: flags.length === 0 ? null : flags.join(' ') };
}

async function category(tx: Tx, categoryId: string) {
  const [found] = await tx
    .select({
      id: assetCategories.id,
      tagCode: assetCategories.tagCode,
      depreciates: assetCategories.depreciates,
    })
    .from(assetCategories)
    .where(eq(assetCategories.id, categoryId));
  if (found === undefined) throw new Refusal('The asset category is not on the server.');
  return found;
}

/** A tag starts with its category's code and is unique (rules §14, John 6 Dec 2026). */
async function tagFree(tx: Tx, tagCode: string, tagStart: string): Promise<void> {
  if (!tagCode.startsWith(`${tagStart}-`)) {
    throw new Refusal(`The tag ${tagCode} does not match its category (${tagStart}).`);
  }
  const [taken] = await tx
    .select({ id: assets.id })
    .from(assets)
    .where(eq(assets.tagCode, tagCode));
  if (taken !== undefined) throw new Refusal(`The tag ${tagCode} is already used.`);
}

export interface NewAsset {
  readonly assetId: string;
  readonly tagCode: string;
  readonly categoryId: string;
  readonly name: string;
  readonly purchasedOn: string;
  readonly costKobo: bigint;
  readonly residualKobo: bigint;
  readonly usefulLifeYears: number;
  readonly location: string | null;
  readonly responsiblePerson: string | null;
  readonly supplier: string | null;
  readonly notes: string | null;
  readonly expenseId: string | null;
}

/** Puts an asset on the register; used by Add asset and by an expense marked as an asset. */
export async function insertAsset(tx: Tx, context: UploadContext, asset: NewAsset) {
  const found = await category(tx, asset.categoryId);
  await tagFree(tx, asset.tagCode, found.tagCode);
  if (asset.residualKobo > asset.costKobo) {
    throw new Refusal('The value at the end cannot be more than the cost.');
  }
  await tx.insert(assets).values({
    id: asset.assetId,
    tagCode: asset.tagCode,
    name: asset.name,
    categoryId: asset.categoryId,
    purchasedOn: asset.purchasedOn,
    costKobo: asset.costKobo,
    residualKobo: asset.residualKobo,
    usefulLifeYears: asset.usefulLifeYears,
    location: asset.location,
    responsiblePerson: asset.responsiblePerson,
    supplier: asset.supplier,
    expenseId: asset.expenseId,
    notes: asset.notes,
    createdBy: context.author.userId,
    deviceId: context.device.id,
  });
  await writeAudit(tx, who(context), {
    action: 'create',
    entityType: 'assets',
    entityId: asset.assetId,
    after: {
      ...asset,
      costKobo: asset.costKobo.toString(),
      residualKobo: asset.residualKobo.toString(),
      ...via(context),
    },
  });
}

/** Rules §14: straight onto the register, with no money (John, 6 Dec 2026). */
export async function addAsset(tx: Tx, context: UploadContext, payload: unknown): Promise<Saved> {
  const input = parsePayload(addAssetPayload, payload);
  await insertAsset(tx, context, {
    ...input,
    costKobo: BigInt(input.costKobo),
    residualKobo: BigInt(input.residualKobo),
    expenseId: null,
  });
  return { flag: null };
}

const ASSET_FIELDS = {
  name: 'name',
  location: 'location',
  responsiblePerson: 'responsiblePerson',
  supplier: 'supplier',
  notes: 'notes',
} as const;
type AssetField = keyof typeof ASSET_FIELDS;

/** docs/06 §8: the latest edit wins, field by field; the audit log keeps the earlier values. */
export async function editAsset(tx: Tx, context: UploadContext, payload: unknown): Promise<Saved> {
  const input = parsePayload(editAssetPayload, payload);
  const [asset] = await tx.select().from(assets).where(eq(assets.id, input.assetId)).for('update');
  if (asset === undefined) throw new Refusal('This asset is not on the server.');
  const fields = (Object.keys(input.changes) as AssetField[]).filter(
    (field) => field in ASSET_FIELDS,
  );
  const last = await tx
    .select({ field: fieldEdits.field, editedAt: fieldEdits.editedAt })
    .from(fieldEdits)
    .where(
      and(
        eq(fieldEdits.tableName, 'assets'),
        eq(fieldEdits.rowId, asset.id),
        inArray(fieldEdits.field, fields),
      ),
    );
  const decided = latestEditWins({
    fields,
    editedAt: context.madeAt,
    lastEdited: new Map(last.map((row) => [row.field, row.editedAt])),
  });
  const apply = decided.apply as AssetField[];
  if (apply.length === 0) return { flag: null };
  const set: Partial<typeof assets.$inferInsert> = {};
  const before: Record<string, unknown> = {};
  for (const field of apply) {
    before[field] = asset[ASSET_FIELDS[field]];
    (set as Record<string, unknown>)[ASSET_FIELDS[field]] = input.changes[field];
  }
  await tx
    .update(assets)
    .set({ ...set, updatedAt: new Date(), version: sql`${assets.version} + 1` })
    .where(eq(assets.id, asset.id));
  for (const field of apply) {
    const row = {
      tableName: 'assets',
      rowId: asset.id,
      field,
      editedAt: context.madeAt,
      editedBy: context.author.userId,
      deviceId: context.device.id,
      syncEntryId: context.entryId,
    };
    await tx
      .insert(fieldEdits)
      .values(row)
      .onConflictDoUpdate({
        target: [fieldEdits.tableName, fieldEdits.rowId, fieldEdits.field],
        set: {
          editedAt: row.editedAt,
          editedBy: row.editedBy,
          deviceId: row.deviceId,
          syncEntryId: row.syncEntryId,
        },
      });
  }
  await writeAudit(tx, who(context), {
    action: 'edit',
    entityType: 'assets',
    entityId: asset.id,
    before,
    after: { ...set, ...via(context) },
  });
  return { flag: null };
}

/** Rules §14: always a request; the Proprietor decides (docs/03). */
export async function disposeAsset(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(disposeAssetPayload, payload);
  const [asset] = await tx
    .select({
      id: assets.id,
      name: assets.name,
      tagCode: assets.tagCode,
      status: assets.status,
      purchasedOn: assets.purchasedOn,
    })
    .from(assets)
    .where(eq(assets.id, input.assetId));
  if (asset === undefined) throw new Refusal('This asset is not on the server.');
  if (asset.status !== 'in_use') throw new Refusal(`${asset.name} was already disposed of.`);
  if (input.disposedOn < asset.purchasedOn) {
    throw new Refusal('An asset cannot be disposed of before it was bought.');
  }
  if (input.moneyAccountId !== null)
    await account(tx, input.moneyAccountId, 'sale', input.disposedOn);
  try {
    await requestApproval(tx, who(context), {
      id: input.approvalId,
      kind: 'asset_disposal',
      entityType: 'assets',
      entityId: asset.id,
      requestedAt: context.madeAt,
      payload: {
        action: 'asset.dispose',
        assetId: asset.id,
        assetName: asset.name,
        tagCode: asset.tagCode,
        disposedOn: input.disposedOn,
        kind: input.kind,
        proceedsKobo: input.proceedsKobo,
        moneyAccountId: input.moneyAccountId,
        reason: input.reason,
      },
    });
  } catch (error) {
    if (error instanceof ConflictException) {
      throw new Refusal(`Disposing of ${asset.name} already waits for approval.`);
    }
    throw error;
  }
  return { flag: null };
}
