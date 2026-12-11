import {
  checkAfterOpening,
  checkDuplicateReference,
  checkLikelyRepeat,
  formatReceiptNo,
  nextReceiptSequence,
  normalizeReference,
  paymentEntry,
} from '@divhelp/accounting';
import { newId, recordPaymentPayload, type RecordPaymentPayload } from '@divhelp/shared';
import { wholeNumber, type LocalDb, type Statement } from './db.js';
import { insertRow, readMeta, rebuildBalances, utcText, writeMeta } from './schema.js';

/** A save the rules do not allow, in words for the screen. Nothing was saved. */
export class SaveRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface PaymentInput {
  readonly studentId: string;
  readonly amountKobo: bigint;
  readonly postedOn: string;
  readonly method: RecordPaymentPayload['method'];
  readonly moneyAccountId: string;
  readonly reference: string;
  readonly payerName?: string | null;
  /** Given when the accountant saves despite the duplicate or likely-repeat warning (rules §6). */
  readonly overrideReason?: string | null;
}

/** Who is saving, on which PC. */
export interface Saver {
  readonly userId: string;
  readonly deviceId: string;
}

/** The PC's own rows for a payment: the same ids the server will use. */
export function applyPayment(
  payload: RecordPaymentPayload,
  saver: Saver,
  madeAt: Date,
): Statement[] {
  const who = {
    created_at: utcText(madeAt),
    updated_at: utcText(madeAt),
    created_by: saver.userId,
    device_id: saver.deviceId,
    version: 1,
  };
  const amount = BigInt(payload.amountKobo);
  return [
    insertRow('ledger_entries', {
      id: payload.ledgerEntryId,
      ...who,
      student_id: payload.studentId,
      term_id: payload.termId,
      entry_type: 'payment',
      amount_kobo: -amount,
      posted_on: payload.postedOn,
      source_type: 'payment',
      source_id: payload.paymentId,
    }),
    insertRow('payments', {
      id: payload.paymentId,
      ...who,
      student_id: payload.studentId,
      ledger_entry_id: payload.ledgerEntryId,
      amount_kobo: amount,
      posted_on: payload.postedOn,
      method: payload.method,
      money_account_id: payload.moneyAccountId,
      reference: payload.reference === '' ? null : payload.reference,
      reference_normalized: payload.reference === '' ? null : normalizeReference(payload.reference),
      receipt_no: payload.receiptNo,
      payer_name: payload.payerName,
      duplicate_override_reason: payload.overrideReason,
    }),
    insertRow('cash_movements', {
      id: payload.cashMovementId,
      ...who,
      money_account_id: payload.moneyAccountId,
      direction: 'in',
      amount_kobo: amount,
      posted_on: payload.postedOn,
      source_type: 'payment',
      source_id: payload.paymentId,
    }),
    rebuildBalances([payload.studentId]),
  ];
}

/** docs/06 §4: a payment the server refused is taken out of this PC's balances. */
export function removePayment(payload: RecordPaymentPayload): Statement[] {
  return [
    { sql: 'DELETE FROM cash_movements WHERE id = ?', params: [payload.cashMovementId] },
    { sql: 'DELETE FROM payments WHERE id = ?', params: [payload.paymentId] },
    { sql: 'DELETE FROM ledger_entries WHERE id = ?', params: [payload.ledgerEntryId] },
    rebuildBalances([payload.studentId]),
  ];
}

export function queueEntry(input: {
  action: string;
  payload: unknown;
  saver: Saver;
  madeAt: Date;
  creates: readonly string[];
  uses: readonly string[];
}): { id: string; statement: Statement } {
  const id = newId();
  return {
    id,
    statement: {
      sql: `INSERT INTO _queue (id, action, author_id, made_at, payload, creates, uses)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [
        id,
        input.action,
        input.saver.userId,
        input.madeAt.toISOString(),
        JSON.stringify(input.payload),
        JSON.stringify(input.creates),
        JSON.stringify(input.uses),
      ],
    },
  };
}

/**
 * Rules §10 (John, 11 Dec 2026): money is never dated before its account starts in the app.
 * Used by every save that moves money in or out of an account.
 */
export async function checkAccountOpened(
  db: LocalDb,
  moneyAccountId: string,
  postedOn: string,
): Promise<void> {
  const [account] = await db.all('SELECT name, opening_on FROM money_accounts WHERE id = ?', [
    moneyAccountId,
  ]);
  if (account === undefined) return; // Each save says itself when the account is missing.
  const opened = checkAfterOpening(
    { name: String(account.name), openingOn: String(account.opening_on) },
    postedOn,
  );
  if (!opened.ok) throw new SaveRefused(opened.refusal.code, opened.refusal.message);
}

/** The receipt number this PC gives next (docs/06 §6). */
export async function nextReceipt(db: LocalDb): Promise<{ receiptNo: string; sequence: number }> {
  const deviceId = await readMeta(db, 'device_id');
  const prefix = await readMeta(db, 'receipt_prefix');
  if (deviceId === null || prefix === null) {
    throw new SaveRefused(
      'not_office_pc',
      'This PC is not registered to give receipts. Ask an Admin.',
    );
  }
  const local = await readMeta(db, 'receipt_next');
  const [device] = await db.all('SELECT receipt_next_seq FROM devices WHERE id = ?', [deviceId]);
  const sequence = nextReceiptSequence({
    local: local === null ? null : Number.parseInt(local, 10),
    serverNext: device === undefined ? 1 : Number.parseInt(String(device.receipt_next_seq), 10),
  });
  return { receiptNo: formatReceiptNo(prefix, sequence), sequence };
}

/**
 * Rules §6, offline: checked here against this PC's copy, saved with its receipt number,
 * and queued for the server, all in one local transaction (docs/06 §3).
 */
export async function recordPayment(
  db: LocalDb,
  input: PaymentInput,
  saver: Saver,
  now: Date,
): Promise<{ paymentId: string; receiptNo: string; queueId: string }> {
  if ((await readMeta(db, 'ready')) !== '1') {
    throw new SaveRefused(
      'not_ready',
      'This PC is still getting its first copy of the records. Connect to the internet.',
    );
  }
  const [term] = await db.all(`SELECT id FROM terms WHERE status = 'open'`);
  if (term === undefined)
    throw new SaveRefused('no_open_term', 'No term is open, so payments cannot be recorded.');
  const entry = paymentEntry({
    amountKobo: input.amountKobo,
    postedOn: input.postedOn,
    termId: term.id as string,
  });
  if (!entry.ok) throw new SaveRefused(entry.refusal.code, entry.refusal.message);
  await checkAccountOpened(db, input.moneyAccountId, input.postedOn);

  const reference = input.reference.trim();
  const sameReference =
    reference === ''
      ? []
      : await db.all(
          'SELECT id, money_account_id, reference_normalized FROM payments WHERE money_account_id = ? AND reference_normalized = ?',
          [input.moneyAccountId, normalizeReference(reference)],
        );
  const duplicate = checkDuplicateReference({
    moneyAccountId: input.moneyAccountId,
    reference,
    existing: sameReference.map((row) => ({
      moneyAccountId: row.money_account_id as string,
      referenceNormalized: row.reference_normalized as string,
    })),
    overrideReason: input.overrideReason ?? null,
  });
  if (!duplicate.ok) throw new SaveRefused(duplicate.refusal.code, duplicate.refusal.message);

  // Rules §6, no reference: a transfer or POS payment with no reference is checked for a
  // likely repeat instead (a bank alert SMS often has no reference).
  let overrideReason = duplicate.value.overrideReason;
  if (reference === '' && input.method !== 'cash') {
    const sameDay = await db.all(
      `SELECT student_id, money_account_id, amount_kobo, posted_on FROM payments
        WHERE student_id = ? AND money_account_id = ? AND posted_on = ?`,
      [input.studentId, input.moneyAccountId, input.postedOn],
    );
    const repeat = checkLikelyRepeat({
      studentId: input.studentId,
      moneyAccountId: input.moneyAccountId,
      amountKobo: input.amountKobo,
      postedOn: input.postedOn,
      existing: sameDay.map((row) => ({
        studentId: row.student_id as string,
        moneyAccountId: row.money_account_id as string,
        amountKobo: wholeNumber(row.amount_kobo ?? 0),
        postedOn: row.posted_on as string,
      })),
      overrideReason: input.overrideReason ?? null,
    });
    if (!repeat.ok) throw new SaveRefused(repeat.refusal.code, repeat.refusal.message);
    overrideReason = repeat.value.overrideReason;
  }

  const { receiptNo, sequence } = await nextReceipt(db);
  const payload = recordPaymentPayload.parse({
    paymentId: newId(),
    ledgerEntryId: newId(),
    cashMovementId: newId(),
    studentId: input.studentId,
    termId: term.id,
    moneyAccountId: input.moneyAccountId,
    amountKobo: input.amountKobo.toString(),
    postedOn: input.postedOn,
    method: input.method,
    reference,
    payerName: input.payerName ?? null,
    receiptNo,
    overrideReason,
    overrodePaymentIds: duplicate.value.duplicate
      ? sameReference.map((row) => row.id as string)
      : [],
  });
  const queued = queueEntry({
    action: 'payment.record',
    payload,
    saver,
    madeAt: now,
    creates: [payload.paymentId, payload.ledgerEntryId, payload.cashMovementId],
    uses: [payload.studentId],
  });
  await db.batch([
    ...applyPayment(payload, saver, now),
    writeMeta('receipt_next', String(sequence + 1)),
    queued.statement,
  ]);
  return { paymentId: payload.paymentId, receiptNo, queueId: queued.id };
}

async function refusedPayment(db: LocalDb, queueId: string): Promise<RecordPaymentPayload> {
  const [row] = await db.all(`SELECT action, status, resolved, payload FROM _queue WHERE id = ?`, [
    queueId,
  ]);
  if (row?.action !== 'payment.record' || row.status !== 'refused') {
    throw new SaveRefused(
      'not_refused',
      'Only a payment the server refused can be sent again or cancelled.',
    );
  }
  if (row.resolved !== 0) {
    throw new SaveRefused(
      'already_resolved',
      'This payment has already been sent again or cancelled.',
    );
  }
  return recordPaymentPayload.parse(JSON.parse(row.payload as string));
}

/** docs/06 §4: once an Admin has fixed the cause, the same payment goes again, same receipt. */
export async function sendRefusedAgain(
  db: LocalDb,
  queueId: string,
  saver: Saver,
  now: Date,
): Promise<string> {
  const payload = await refusedPayment(db, queueId);
  const queued = queueEntry({
    action: 'payment.record',
    payload,
    saver,
    madeAt: now,
    creates: [payload.paymentId, payload.ledgerEntryId, payload.cashMovementId],
    uses: [payload.studentId],
  });
  await db.batch([
    // A payment held back for a refused student is still on this PC; one the server refused
    // was taken off. Either way it is put back once.
    ...removePayment(payload),
    ...applyPayment(payload, saver, now),
    { sql: `UPDATE _queue SET resolved = 1 WHERE id = ?`, params: [queueId] },
    queued.statement,
  ]);
  return queued.id;
}

/** docs/06 §4 (John, 4 Dec 2026): an Admin cancels it; the server keeps the receipt number. */
export async function cancelRefused(
  db: LocalDb,
  queueId: string,
  reason: string,
  saver: Saver,
  now: Date,
): Promise<string> {
  const payload = await refusedPayment(db, queueId);
  const queued = queueEntry({
    action: 'receipt.cancel_refused',
    payload: { paymentId: payload.paymentId, receiptNo: payload.receiptNo, reason },
    saver,
    madeAt: now,
    creates: [],
    uses: [],
  });
  await db.batch([
    queued.statement,
    { sql: `UPDATE _queue SET resolved = 1 WHERE id = ?`, params: [queueId] },
  ]);
  return queued.id;
}

/** For screens and tests: a student's balance on this PC, from its ledger copy. */
export async function localBalance(db: LocalDb, studentId: string): Promise<bigint> {
  const [row] = await db.all('SELECT balance_kobo FROM students WHERE id = ?', [studentId]);
  if (row === undefined) throw new Error('No such student on this PC.');
  return wholeNumber(row.balance_kobo ?? 0);
}
