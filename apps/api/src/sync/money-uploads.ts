import { buildTransfer, checkAfterOpening } from '@divhelp/accounting';
import { recordExpensePayload, recordIncomePayload, recordTransferPayload } from '@divhelp/shared';
import { eq } from 'drizzle-orm';
import { writeAudit } from '../audit/audit.js';
import type { Tx } from '../db/database.js';
import {
  cashMovements,
  expenseCategories,
  expenses,
  incomeCategories,
  moneyAccounts,
  otherIncome,
} from '../db/schema/index.js';
import { insertAsset } from '../stock/stock-uploads.js';
import { parsePayload, Refusal, type Saved, type UploadContext } from './context.js';

// Expenses, other income and transfers saved on an office PC (rules §10, docs/06 §3; John,
// 5 Dec 2026: every one of them works offline). Each is checked again here; when two PCs
// collide, the second is refused with the reason in words. Bank statements and
// reconciliations are saved online instead (security review S5): money/bank.ts.

const who = (context: UploadContext) => ({
  createdBy: context.author.userId,
  deviceId: context.device.id,
  createdAt: context.madeAt,
});

const auditor = (context: UploadContext) => ({
  userId: context.author.userId,
  deviceId: context.device.id,
});

/**
 * The money account a record uses, refused when it is gone or no longer in use. Given the
 * record's date, also refused when that is before the account starts in the app (rules §10,
 * John 11 Dec 2026).
 */
export async function account(tx: Tx, id: string, what: string, postedOn?: string) {
  const [found] = await tx
    .select({
      id: moneyAccounts.id,
      name: moneyAccounts.name,
      kind: moneyAccounts.kind,
      isActive: moneyAccounts.isActive,
      openingBalanceKobo: moneyAccounts.openingBalanceKobo,
      openingOn: moneyAccounts.openingOn,
    })
    .from(moneyAccounts)
    .where(eq(moneyAccounts.id, id));
  if (found === undefined)
    throw new Refusal(`The money account for this ${what} is not on the server.`);
  if (!found.isActive) throw new Refusal(`${found.name} is no longer in use. Ask an Admin.`);
  if (postedOn !== undefined) {
    const opened = checkAfterOpening(found, postedOn);
    if (!opened.ok) throw new Refusal(opened.refusal.message);
  }
  return found;
}

/** Rules §10: an expense takes money out of the account it was paid from. */
export async function recordExpense(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(recordExpensePayload, payload);
  const paidFrom = await account(tx, input.moneyAccountId, 'expense', input.postedOn);
  const [category] = await tx
    .select({
      id: expenseCategories.id,
      isCapital: expenseCategories.isCapital,
      assetCategoryId: expenseCategories.assetCategoryId,
    })
    .from(expenseCategories)
    .where(eq(expenseCategories.id, input.categoryId));
  if (category === undefined)
    throw new Refusal('The expense category is not on the server. Ask an Admin.');
  // Rules §12: a capital category always makes an asset, and an asset always goes under the
  // capital category of its own asset category, so it is never counted as a running cost.
  if (input.asset === null && category.isCapital) {
    throw new Refusal(
      'This category is for assets. Tick "This is an asset" and fill in the asset.',
    );
  }
  if (
    input.asset !== null &&
    (!category.isCapital || category.assetCategoryId !== input.asset.categoryId)
  ) {
    throw new Refusal(
      'The asset category changed on the server. Record it again after this PC syncs.',
    );
  }

  const amountKobo = BigInt(input.amountKobo);
  await tx.insert(expenses).values({
    id: input.expenseId,
    categoryId: input.categoryId,
    amountKobo,
    postedOn: input.postedOn,
    moneyAccountId: paidFrom.id,
    payee: input.payee,
    description: input.description,
    ...who(context),
  });
  // Rules §12: "This is an asset" puts it on the register; the money goes out as an asset
  // purchase, so it is never counted as a running cost.
  if (input.asset !== null) {
    await insertAsset(tx, context, {
      ...input.asset,
      purchasedOn: input.postedOn,
      costKobo: amountKobo,
      residualKobo: BigInt(input.asset.residualKobo),
      supplier: input.payee,
      notes: input.description,
      expenseId: input.expenseId,
    });
    await tx
      .update(expenses)
      .set({ assetId: input.asset.assetId })
      .where(eq(expenses.id, input.expenseId));
  }
  await tx.insert(cashMovements).values({
    id: input.cashMovementId,
    moneyAccountId: paidFrom.id,
    direction: 'out',
    amountKobo,
    postedOn: input.postedOn,
    sourceType: input.asset === null ? 'expense' : 'asset_purchase',
    sourceId: input.expenseId,
    ...who(context),
  });
  await writeAudit(tx, auditor(context), {
    action: 'create',
    entityType: 'expenses',
    entityId: input.expenseId,
    after: { ...input, via: 'sync', syncEntryId: context.entryId },
  });
  return { flag: null };
}

/** Rules §10: other income puts money into the account it was paid into. */
export async function recordIncome(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(recordIncomePayload, payload);
  const paidInto = await account(tx, input.moneyAccountId, 'income', input.postedOn);
  const [category] = await tx
    .select({ id: incomeCategories.id })
    .from(incomeCategories)
    .where(eq(incomeCategories.id, input.categoryId));
  if (category === undefined)
    throw new Refusal('The income category is not on the server. Ask an Admin.');

  const amountKobo = BigInt(input.amountKobo);
  await tx.insert(otherIncome).values({
    id: input.incomeId,
    categoryId: input.categoryId,
    amountKobo,
    postedOn: input.postedOn,
    moneyAccountId: paidInto.id,
    payer: input.payer,
    description: input.description,
    ...who(context),
  });
  await tx.insert(cashMovements).values({
    id: input.cashMovementId,
    moneyAccountId: paidInto.id,
    direction: 'in',
    amountKobo,
    postedOn: input.postedOn,
    sourceType: 'other_income',
    sourceId: input.incomeId,
    ...who(context),
  });
  await writeAudit(tx, auditor(context), {
    action: 'create',
    entityType: 'other_income',
    entityId: input.incomeId,
    after: { ...input, via: 'sync', syncEntryId: context.entryId },
  });
  return { flag: null };
}

/** Rules §10: a transfer is two linked movements, neither income nor expense. */
export async function recordTransfer(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(recordTransferPayload, payload);
  const from = await account(tx, input.fromAccountId, 'transfer', input.postedOn);
  const to = await account(tx, input.toAccountId, 'transfer', input.postedOn);
  const built = buildTransfer({
    fromAccountId: from.id,
    toAccountId: to.id,
    amountKobo: BigInt(input.amountKobo),
    postedOn: input.postedOn,
    transferId: input.transferId,
  });
  if (!built.ok) throw new Refusal(built.refusal.message);
  const [out, into] = built.value;
  for (const [movement, id] of [
    [out, input.outMovementId],
    [into, input.inMovementId],
  ] as const) {
    await tx.insert(cashMovements).values({
      id,
      moneyAccountId: movement.moneyAccountId,
      direction: movement.direction,
      amountKobo: movement.amountKobo,
      postedOn: movement.postedOn,
      sourceType: 'transfer',
      sourceId: null,
      transferId: input.transferId,
      ...who(context),
    });
  }
  await writeAudit(tx, auditor(context), {
    action: 'create',
    entityType: 'cash_movements',
    entityId: input.outMovementId,
    after: {
      transferId: input.transferId,
      from: from.name,
      to: to.name,
      amountKobo: input.amountKobo,
      postedOn: input.postedOn,
      via: 'sync',
      syncEntryId: context.entryId,
    },
  });
  return { flag: null };
}
