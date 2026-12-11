import {
  accountBalance,
  buildTransfer,
  checkAfterOpening,
  checkReconciliation,
  checkStatementMatch,
  linesToImport,
  monthBounds,
  normalizeReference,
  reconciliationDifference,
  statementLineKey,
  type MatchSource,
} from '@divhelp/accounting';
import {
  importStatementPayload,
  matchStatementLinePayload,
  recordExpensePayload,
  recordIncomePayload,
  recordTransferPayload,
  saveReconciliationPayload,
  skipStatementLinePayload,
} from '@divhelp/shared';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { writeAudit } from '../audit/audit.js';
import type { Tx } from '../db/database.js';
import {
  bankStatementImports,
  bankStatementLines,
  bankStatementMatches,
  cashMovements,
  expenseCategories,
  expenses,
  incomeCategories,
  moneyAccounts,
  otherIncome,
  reconciliations,
} from '../db/schema/index.js';
import { lagosToday } from '../ledger/student-ledger.js';
import { lineFingerprint } from '../money/fingerprint.js';
import { insertAsset } from '../stock/stock-uploads.js';
import { parsePayload, Refusal, type Saved, type UploadContext } from './context.js';

// Expenses, other income, transfers, bank statements and reconciliations saved on an office
// PC (rules §10, docs/06 §3; John, 5 Dec 2026: every one of them works offline). Each is
// checked again here; when two PCs collide, the second is refused with the reason in words.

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

/**
 * Rules §10: a statement's lines become a checklist; they change no balance. A line the server
 * already holds (the same statement imported on another PC) refuses the whole import, so the
 * PC imports the file again after its next sync and only the new lines are added.
 */
export async function importStatement(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(importStatementPayload, payload);
  const bank = await account(tx, input.moneyAccountId, 'statement');
  if (bank.kind !== 'bank') throw new Refusal('Statements are imported for bank accounts only.');
  // Two PCs importing into one account wait for each other, so both cannot pass the check.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`statement:${bank.id}`}))`);

  const lines = input.lines.map((line) => ({
    ...line,
    moneyAccountId: bank.id,
    amountKobo: BigInt(line.amountKobo),
  }));
  const dates = lines.map((line) => line.postedOn).sort();
  const statementFrom = dates[0] as string;
  const statementTo = dates.at(-1) as string;

  const held = await tx
    .select({
      moneyAccountId: bankStatementLines.moneyAccountId,
      postedOn: bankStatementLines.postedOn,
      direction: bankStatementLines.direction,
      amountKobo: bankStatementLines.amountKobo,
      reference: bankStatementLines.reference,
      narration: bankStatementLines.narration,
    })
    .from(bankStatementLines)
    .where(
      and(
        eq(bankStatementLines.moneyAccountId, bank.id),
        sql`${bankStatementLines.postedOn} BETWEEN ${statementFrom} AND ${statementTo}`,
      ),
    );
  const heldKeys = held.map((line) =>
    statementLineKey({ ...line, reference: line.reference ?? '', narration: line.narration ?? '' }),
  );
  const fresh = linesToImport(heldKeys, lines);
  if (fresh.length < lines.length) {
    throw new Refusal(
      `${lines.length - fresh.length} of these lines were already imported for ${bank.name} from another PC. Import the statement again after this PC syncs: only the new lines will be added.`,
    );
  }

  await tx.insert(bankStatementImports).values({
    id: input.importId,
    moneyAccountId: bank.id,
    fileName: input.fileName,
    statementFrom,
    statementTo,
    lineCount: lines.length,
    importedAt: context.madeAt,
    importedBy: context.author.userId,
    ...who(context),
  });
  for (let start = 0; start < lines.length; start += 500) {
    await tx.insert(bankStatementLines).values(
      lines.slice(start, start + 500).map((line) => ({
        id: line.lineId,
        importId: input.importId,
        moneyAccountId: bank.id,
        postedOn: line.postedOn,
        narration: line.narration === '' ? null : line.narration,
        reference: line.reference === '' ? null : line.reference,
        referenceNormalized: line.reference === '' ? null : normalizeReference(line.reference),
        direction: line.direction,
        amountKobo: line.amountKobo,
        lineFingerprint: lineFingerprint(statementLineKey(line)),
        ...who(context),
      })),
    );
  }
  await writeAudit(tx, auditor(context), {
    action: 'create',
    entityType: 'bank_statement_imports',
    entityId: input.importId,
    after: {
      moneyAccountId: bank.id,
      fileName: input.fileName,
      statementFrom,
      statementTo,
      lineCount: lines.length,
      via: 'sync',
      syncEntryId: context.entryId,
    },
  });
  return { flag: null };
}

async function openLine(tx: Tx, lineId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`line:${lineId}`}))`);
  const [line] = await tx
    .select()
    .from(bankStatementLines)
    .where(eq(bankStatementLines.id, lineId));
  if (line === undefined) throw new Refusal('This statement line is not on the server.');
  if (line.status !== 'unmatched') {
    throw new Refusal(
      line.status === 'matched'
        ? 'This statement line was already matched on another PC.'
        : 'This statement line was already skipped on another PC.',
    );
  }
  return line;
}

/**
 * The cash movement behind each record: for a transfer the side itself, for anything else the
 * record's own movement (not a reversal of it).
 */
async function movementsFor(
  tx: Tx,
  matches: readonly { sourceType: MatchSource; sourceId: string }[],
) {
  const conditions = matches.map((match) =>
    match.sourceType === 'transfer'
      ? and(eq(cashMovements.id, match.sourceId), eq(cashMovements.sourceType, 'transfer'))
      : and(
          eq(cashMovements.sourceType, match.sourceType),
          eq(cashMovements.sourceId, match.sourceId),
          isNull(cashMovements.reversesMovementId),
        ),
  );
  const rows = await tx
    .select()
    .from(cashMovements)
    .where(or(...conditions));
  const reversals = await tx
    .select({ reverses: cashMovements.reversesMovementId })
    .from(cashMovements)
    .where(
      inArray(
        cashMovements.reversesMovementId,
        rows.map((row) => row.id),
      ),
    );
  const reversed = new Set(reversals.map((row) => row.reverses));
  return matches.map((match) => {
    const row = rows.find((movement) =>
      match.sourceType === 'transfer'
        ? movement.id === match.sourceId
        : movement.sourceType === match.sourceType && movement.sourceId === match.sourceId,
    );
    if (row === undefined) throw new Refusal('A record chosen for this line is not on the server.');
    if (reversed.has(row.id)) throw new Refusal('A record chosen for this line has been reversed.');
    return row;
  });
}

/** Rules §10: the records add up to the line exactly, on the same account and the same way. */
export async function matchStatementLine(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(matchStatementLinePayload, payload);
  const line = await openLine(tx, input.lineId);
  const movements = await movementsFor(tx, input.matches);
  if (movements.some((movement) => movement.moneyAccountId !== line.moneyAccountId)) {
    throw new Refusal('A record chosen for this line is on a different account.');
  }
  if (movements.some((movement) => movement.direction !== line.direction)) {
    throw new Refusal(
      line.direction === 'in'
        ? 'Money in can only be matched to money into the account.'
        : 'Money out can only be matched to money out of the account.',
    );
  }
  const alreadyMatched = await tx
    .select({
      sourceType: bankStatementMatches.sourceType,
      sourceId: bankStatementMatches.sourceId,
    })
    .from(bankStatementMatches)
    .where(
      inArray(
        bankStatementMatches.sourceId,
        input.matches.map((match) => match.sourceId),
      ),
    );
  const records = input.matches.map((match, at) => ({
    sourceType: match.sourceType,
    sourceId: match.sourceId,
    amountKobo: (movements[at] as (typeof movements)[number]).amountKobo,
  }));
  const check = checkStatementMatch({
    line: {
      moneyAccountId: line.moneyAccountId,
      postedOn: line.postedOn,
      direction: line.direction,
      amountKobo: line.amountKobo,
      reference: line.reference ?? '',
      narration: line.narration ?? '',
    },
    records,
    alreadyMatched,
  });
  if (!check.ok) {
    throw new Refusal(
      check.refusal.code === 'already_matched'
        ? 'A record chosen for this line was already matched to another line, maybe on another PC.'
        : check.refusal.message,
    );
  }

  await tx.insert(bankStatementMatches).values(
    input.matches.map((match, at) => ({
      id: match.matchId,
      statementLineId: line.id,
      sourceType: match.sourceType,
      sourceId: match.sourceId,
      amountKobo: (records[at] as (typeof records)[number]).amountKobo,
      ...who(context),
    })),
  );
  await tx
    .update(bankStatementLines)
    .set({ status: 'matched', matchedBy: context.author.userId, matchedAt: context.madeAt })
    .where(eq(bankStatementLines.id, line.id));
  await writeAudit(tx, auditor(context), {
    action: 'edit',
    entityType: 'bank_statement_lines',
    entityId: line.id,
    before: { status: 'unmatched' },
    after: {
      status: 'matched',
      matches: input.matches.map(({ sourceType, sourceId }) => ({ sourceType, sourceId })),
      via: 'sync',
      syncEntryId: context.entryId,
    },
  });
  return { flag: null };
}

/** A line that needs no record (rules §10): skipped with the reason, kept on the list. */
export async function skipStatementLine(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(skipStatementLinePayload, payload);
  const line = await openLine(tx, input.lineId);
  await tx
    .update(bankStatementLines)
    .set({
      status: 'skipped',
      skipReason: input.reason,
      matchedBy: context.author.userId,
      matchedAt: context.madeAt,
    })
    .where(eq(bankStatementLines.id, line.id));
  await writeAudit(tx, auditor(context), {
    action: 'edit',
    entityType: 'bank_statement_lines',
    entityId: line.id,
    before: { status: 'unmatched' },
    after: { status: 'skipped', via: 'sync', syncEntryId: context.entryId },
    reason: input.reason,
  });
  return { flag: null };
}

/**
 * Rules §10: a month's reconciliation, saved once and locked. The app balance is worked out
 * again here; if records from other PCs changed it, the PC reconciles again after it syncs,
 * so nobody signs off a figure they did not see.
 */
export async function saveReconciliation(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(saveReconciliationPayload, payload);
  const bank = await account(tx, input.moneyAccountId, 'reconciliation');
  if (bank.kind !== 'bank')
    throw new Refusal('Only bank accounts are reconciled with a statement.');
  const { last } = monthBounds(input.month.slice(0, 7));
  if (last >= lagosToday(context.madeAt)) {
    throw new Refusal('A month can be reconciled once it has ended.');
  }
  const monthName = new Date(`${input.month}T00:00:00Z`).toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const [saved] = await tx
    .select({ id: reconciliations.id })
    .from(reconciliations)
    .where(
      and(eq(reconciliations.moneyAccountId, bank.id), eq(reconciliations.month, input.month)),
    );
  if (saved !== undefined) {
    throw new Refusal(`${bank.name} for ${monthName} was already reconciled, maybe on another PC.`);
  }

  const movements = await tx
    .select({
      moneyAccountId: cashMovements.moneyAccountId,
      direction: cashMovements.direction,
      amountKobo: cashMovements.amountKobo,
      postedOn: cashMovements.postedOn,
      sourceType: cashMovements.sourceType,
    })
    .from(cashMovements)
    .where(
      and(eq(cashMovements.moneyAccountId, bank.id), sql`${cashMovements.postedOn} <= ${last}`),
    );
  const appBalanceKobo = accountBalance({
    openingKobo: bank.openingBalanceKobo,
    openingOn: bank.openingOn,
    movements,
    asOf: last,
  });
  if (appBalanceKobo !== BigInt(input.appBalanceKobo)) {
    throw new Refusal(
      `Other PCs recorded money for ${bank.name} in ${monthName} since this PC last synced. Reconcile the month again after the sync.`,
    );
  }
  const statementBalanceKobo = BigInt(input.statementBalanceKobo);
  const differenceKobo = reconciliationDifference(statementBalanceKobo, appBalanceKobo);
  const check = checkReconciliation({ differenceKobo, note: input.note });
  if (!check.ok) throw new Refusal(check.refusal.message);

  await tx.insert(reconciliations).values({
    id: input.reconciliationId,
    moneyAccountId: bank.id,
    month: input.month,
    statementBalanceKobo,
    appBalanceKobo,
    differenceKobo,
    note: input.note,
    lockedAt: context.madeAt,
    lockedBy: context.author.userId,
    ...who(context),
  });
  await writeAudit(tx, auditor(context), {
    action: 'create',
    entityType: 'reconciliations',
    entityId: input.reconciliationId,
    after: {
      moneyAccountId: bank.id,
      month: input.month,
      statementBalanceKobo: input.statementBalanceKobo,
      appBalanceKobo: input.appBalanceKobo,
      differenceKobo: differenceKobo.toString(),
      via: 'sync',
      syncEntryId: context.entryId,
    },
    reason: input.note,
  });
  return { flag: null };
}
