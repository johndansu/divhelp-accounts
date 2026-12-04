import { allocate, type EntryType, type LedgerEntry, type TermStatus } from '@divhelp/accounting';
import { newId } from '@divhelp/shared';
import { asc, eq, inArray } from 'drizzle-orm';
import type { Actor } from '../auth/actor.js';
import type { Tx } from '../db/database.js';
import {
  feeItems,
  ledgerEntries,
  paymentAllocations,
  payments,
  terms,
} from '../db/schema/index.js';

/** Today's business date in Lagos, where the school is, whatever the server's clock zone. */
export function lagosToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(now);
}

export function toLedgerEntry(row: typeof ledgerEntries.$inferSelect): LedgerEntry {
  return {
    id: row.id,
    termId: row.termId,
    entryType: row.entryType as EntryType,
    amountKobo: row.amountKobo,
    postedOn: row.postedOn,
    feeItemId: row.feeItemId,
    reversesEntryId: row.reversesEntryId,
    reason: row.reason,
  };
}

/** What the rules need about terms: each one's status and its place in time. */
export async function loadTerms(tx: Tx) {
  const rows = await tx
    .select({ id: terms.id, status: terms.status })
    .from(terms)
    .orderBy(asc(terms.startsOn));
  return {
    termStatus: new Map<string, TermStatus>(rows.map((term) => [term.id, term.status])),
    termRank: new Map(rows.map((term, index) => [term.id, index])),
    openTermId: rows.find((term) => term.status === 'open')?.id ?? null,
  };
}

export async function studentEntries(tx: Tx, studentId: string): Promise<LedgerEntry[]> {
  const rows = await tx
    .select()
    .from(ledgerEntries)
    .where(eq(ledgerEntries.studentId, studentId))
    .orderBy(asc(ledgerEntries.id));
  return rows.map(toLedgerEntry);
}

/**
 * Rules §6: which charges each payment pays for, rebuilt from scratch from the student's
 * ledger whenever it changes, inside the same transaction as that change.
 */
export async function rebuildAllocations(
  tx: Tx,
  studentId: string,
  actor: Pick<Actor, 'userId' | 'deviceId'>,
): Promise<void> {
  const entries = await studentEntries(tx, studentId);
  const { termRank } = await loadTerms(tx);
  const priorities = await tx
    .select({ id: feeItems.id, priority: feeItems.priority })
    .from(feeItems);
  const result = allocate({
    entries,
    termRank,
    feeItemPriority: new Map(priorities.map((item) => [item.id, item.priority])),
  });

  const studentPayments = await tx
    .select({ id: payments.id, ledgerEntryId: payments.ledgerEntryId })
    .from(payments)
    .where(eq(payments.studentId, studentId));
  const paymentOfEntry = new Map(
    studentPayments.map((payment) => [payment.ledgerEntryId, payment.id]),
  );
  if (studentPayments.length > 0) {
    await tx.delete(paymentAllocations).where(
      inArray(
        paymentAllocations.paymentId,
        studentPayments.map((payment) => payment.id),
      ),
    );
  }

  const totals = new Map<
    string,
    { paymentId: string; chargeEntryId: string; amountKobo: bigint }
  >();
  for (const allocation of result.allocations) {
    const paymentId = paymentOfEntry.get(allocation.fromEntryId);
    if (paymentId === undefined) continue;
    const key = `${paymentId}|${allocation.toEntryId}`;
    const row = totals.get(key) ?? {
      paymentId,
      chargeEntryId: allocation.toEntryId,
      amountKobo: 0n,
    };
    row.amountKobo += allocation.amountKobo;
    totals.set(key, row);
  }
  if (totals.size > 0) {
    await tx.insert(paymentAllocations).values(
      [...totals.values()].map((row) => ({
        id: newId(),
        ...row,
        createdBy: actor.userId,
        deviceId: actor.deviceId,
      })),
    );
  }
}
