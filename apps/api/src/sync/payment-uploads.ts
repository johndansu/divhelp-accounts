import {
  checkAfterOpening,
  checkPaymentTerm,
  duplicatesFoundOnSync,
  formatReceiptNo,
  normalizeReference,
  parseReceiptNo,
  paymentEntry,
} from '@divhelp/accounting';
import { cancelRefusedPaymentPayload, newId, recordPaymentPayload } from '@divhelp/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { writeAudit } from '../audit/audit.js';
import type { Tx } from '../db/database.js';
import {
  cancelledReceipts,
  cashMovements,
  devices,
  ledgerEntries,
  moneyAccounts,
  payments,
  reviewFlags,
  students,
  terms,
} from '../db/schema/index.js';
import { rebuildAllocations } from '../ledger/student-ledger.js';
import { Refusal, type Saved, type UploadContext } from './context.js';

function parse<T extends z.ZodType>(schema: T, payload: unknown): z.infer<T> {
  const result = schema.safeParse(payload);
  if (!result.success) {
    throw new Refusal(
      `This record is incomplete: ${result.error.issues[0]?.message ?? 'check it'}`,
    );
  }
  return result.data;
}

/** The receipt's sequence, if the number is from this PC's own series (rules §6). */
function ownSequence(device: UploadContext['device'], receiptNo: string): number {
  const receipt = parseReceiptNo(receiptNo);
  if (receipt === null || receipt.prefix !== device.receiptPrefix) {
    throw new Refusal(
      `Receipt ${receiptNo} is not from this PC's series (${device.receiptPrefix}).`,
    );
  }
  return receipt.sequence;
}

/** docs/06 §6: the server remembers the highest receipt number each PC has used. */
async function raiseNextSequence(tx: Tx, deviceId: string, sequence: number): Promise<void> {
  await tx
    .update(devices)
    .set({ receiptNextSeq: sql`GREATEST(${devices.receiptNextSeq}, ${sequence + 1})` })
    .where(eq(devices.id, deviceId));
}

/** For a refused payment: its number was still printed, so it still counts as used. */
export async function seeReceiptNumber(
  tx: Tx,
  device: UploadContext['device'],
  payload: unknown,
): Promise<void> {
  const receiptNo = (payload as { receiptNo?: unknown } | null)?.receiptNo;
  if (typeof receiptNo !== 'string') return;
  const receipt = parseReceiptNo(receiptNo);
  if (receipt !== null && receipt.prefix === device.receiptPrefix) {
    await raiseNextSequence(tx, device.id, receipt.sequence);
  }
}

async function receiptInUse(tx: Tx, receiptNo: string): Promise<boolean> {
  const [payment] = await tx
    .select({ id: payments.id })
    .from(payments)
    .where(eq(payments.receiptNo, receiptNo));
  const [cancelled] = await tx
    .select({ id: cancelledReceipts.id })
    .from(cancelledReceipts)
    .where(eq(cancelledReceipts.receiptNo, receiptNo));
  return payment !== undefined || cancelled !== undefined;
}

/** A payment saved offline (rules §6), checked again against the server's data. */
export async function recordPayment(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parse(recordPaymentPayload, payload);
  const sequence = ownSequence(context.device, input.receiptNo);
  // Two uploads touching the same account's references wait for each other here, so two
  // PCs' copies of one bank alert cannot both slip past the duplicate check.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${input.moneyAccountId}))`);
  await raiseNextSequence(tx, context.device.id, sequence);

  if (await receiptInUse(tx, input.receiptNo)) {
    throw new Refusal(`Receipt ${input.receiptNo} has already been used.`);
  }
  const [student] = await tx
    .select({ id: students.id })
    .from(students)
    .where(eq(students.id, input.studentId));
  if (student === undefined) throw new Refusal('This student is not on the server. Ask an Admin.');

  const [account] = await tx
    .select({
      name: moneyAccounts.name,
      isActive: moneyAccounts.isActive,
      openingOn: moneyAccounts.openingOn,
    })
    .from(moneyAccounts)
    .where(eq(moneyAccounts.id, input.moneyAccountId));
  if (account === undefined)
    throw new Refusal('The money account for this payment is not on the server.');
  if (!account.isActive) {
    throw new Refusal(`${account.name} is no longer in use. Ask an Admin.`);
  }
  const opened = checkAfterOpening(account, input.postedOn);
  if (!opened.ok) throw new Refusal(opened.refusal.message);

  const [term] = await tx
    .select({ id: terms.id, status: terms.status })
    .from(terms)
    .where(eq(terms.id, input.termId));
  const [open] = await tx.select({ id: terms.id }).from(terms).where(eq(terms.status, 'open'));
  // A payment taken in a term that closed before it arrived goes in the open term (John,
  // 7 Dec 2026). The PC picks the change up when it next downloads.
  const termCheck = checkPaymentTerm(term, open?.id ?? null);
  if (!termCheck.ok) throw new Refusal(termCheck.refusal.message);

  const entry = paymentEntry({
    amountKobo: BigInt(input.amountKobo),
    postedOn: input.postedOn,
    termId: termCheck.value,
  });
  if (!entry.ok) throw new Refusal(entry.refusal.message);

  const referenceNormalized = input.reference === '' ? null : normalizeReference(input.reference);
  const sameReference =
    referenceNormalized === null
      ? []
      : await tx
          .select({
            id: payments.id,
            moneyAccountId: payments.moneyAccountId,
            referenceNormalized: payments.referenceNormalized,
            receiptNo: payments.receiptNo,
          })
          .from(payments)
          .where(
            and(
              eq(payments.moneyAccountId, input.moneyAccountId),
              eq(payments.referenceNormalized, referenceNormalized),
            ),
          );
  const duplicates = duplicatesFoundOnSync({
    moneyAccountId: input.moneyAccountId,
    reference: input.reference,
    overrodeIds: input.overrodePaymentIds,
    saved: sameReference.map((payment) => ({
      ...payment,
      referenceNormalized: payment.referenceNormalized ?? '',
    })),
  });

  const who = {
    createdBy: context.author.userId,
    deviceId: context.device.id,
    createdAt: context.madeAt,
  };
  await tx.insert(ledgerEntries).values({
    id: input.ledgerEntryId,
    studentId: input.studentId,
    termId: entry.value.termId,
    entryType: 'payment',
    amountKobo: entry.value.amountKobo,
    postedOn: entry.value.postedOn,
    sourceType: 'payment',
    sourceId: input.paymentId,
    ...who,
  });
  await tx.insert(payments).values({
    id: input.paymentId,
    studentId: input.studentId,
    ledgerEntryId: input.ledgerEntryId,
    amountKobo: BigInt(input.amountKobo),
    postedOn: input.postedOn,
    method: input.method,
    moneyAccountId: input.moneyAccountId,
    reference: input.reference === '' ? null : input.reference,
    referenceNormalized,
    receiptNo: input.receiptNo,
    payerName: input.payerName,
    duplicateOverrideReason: input.overrideReason,
    ...who,
  });
  await tx.insert(cashMovements).values({
    id: input.cashMovementId,
    moneyAccountId: input.moneyAccountId,
    direction: 'in',
    amountKobo: BigInt(input.amountKobo),
    postedOn: input.postedOn,
    sourceType: 'payment',
    sourceId: input.paymentId,
    ...who,
  });
  const author = { userId: context.author.userId, deviceId: context.device.id };
  await rebuildAllocations(tx, input.studentId, author);
  await writeAudit(tx, author, {
    action: 'create',
    entityType: 'payments',
    entityId: input.paymentId,
    after: {
      receiptNo: input.receiptNo,
      amountKobo: input.amountKobo,
      postedOn: input.postedOn,
      method: input.method,
      moneyAccountId: input.moneyAccountId,
      via: 'sync',
      syncEntryId: context.entryId,
    },
    reason: input.overrideReason,
  });

  if (duplicates.length === 0) return { flag: null };
  // Rules §6: both are kept, and an Admin looks at the second.
  const receipts = sameReference
    .filter((payment) => duplicates.includes(payment.id))
    .map((payment) => payment.receiptNo)
    .join(', ');
  const flag = `Same reference as receipt ${receipts} into ${account.name}. Both are kept; an Admin will check them.`;
  await tx.insert(reviewFlags).values({
    id: newId(),
    kind: 'duplicate_reference',
    sourceType: 'payments',
    sourceId: input.paymentId,
    relatedIds: duplicates,
    reason: flag,
    ...who,
  });
  return { flag };
}

/** docs/06 §4 (John, 4 Dec 2026): an Admin cancels a refused payment; its number is kept. */
export async function cancelRefusedPayment(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parse(cancelRefusedPaymentPayload, payload);
  const sequence = ownSequence(context.device, input.receiptNo);
  const [accepted] = await tx
    .select({ id: payments.id })
    .from(payments)
    .where(eq(payments.id, input.paymentId));
  if (accepted !== undefined) {
    throw new Refusal('This payment was accepted, so it cannot be cancelled. Reverse it instead.');
  }
  if (await receiptInUse(tx, input.receiptNo)) {
    throw new Refusal(`Receipt ${input.receiptNo} has already been used or cancelled.`);
  }
  await raiseNextSequence(tx, context.device.id, sequence);
  const id = newId();
  const who = {
    createdBy: context.author.userId,
    deviceId: context.device.id,
    createdAt: context.madeAt,
  };
  await tx.insert(cancelledReceipts).values({
    id,
    receiptNo: formatReceiptNo(context.device.receiptPrefix, sequence),
    issuedOnDeviceId: context.device.id,
    paymentId: input.paymentId,
    reason: input.reason,
    ...who,
  });
  await writeAudit(
    tx,
    { userId: context.author.userId, deviceId: context.device.id },
    {
      action: 'create',
      entityType: 'cancelled_receipts',
      entityId: id,
      after: { receiptNo: input.receiptNo, paymentId: input.paymentId, via: 'sync' },
      reason: input.reason,
    },
  );
  return { flag: null };
}
