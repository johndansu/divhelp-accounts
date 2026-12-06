import { normalizeReference, sumKobo } from '@divhelp/accounting';
import { wholeNumber, type LocalDb, type SqlValue } from './db.js';
import { readMeta, utcText, writeMeta } from './schema.js';
import { className, fullName, methodName, termLabel } from './students.js';

// What the payment panel (docs/04 A3) and the receipt need, from this PC's copy.

const text = (value: SqlValue | undefined): string => (value == null ? '' : String(value));

export interface MoneyAccount {
  readonly id: string;
  readonly name: string;
  readonly kind: 'bank' | 'cash';
}

export async function moneyAccounts(db: LocalDb): Promise<MoneyAccount[]> {
  const rows = await db.all(
    `SELECT id, name, kind FROM money_accounts WHERE is_active = 1 ORDER BY kind, name`,
  );
  return rows.map((row) => ({
    id: String(row.id),
    name: text(row.name),
    kind: text(row.kind) === 'cash' ? 'cash' : 'bank',
  }));
}

/** "Paid into" remembers the last choice on this PC, one for bank and POS, one for cash. */
export async function lastAccount(db: LocalDb, kind: 'bank' | 'cash'): Promise<string | null> {
  return readMeta(db, `last_account_${kind}`);
}

export async function rememberAccount(
  db: LocalDb,
  kind: 'bank' | 'cash',
  accountId: string,
): Promise<void> {
  await db.batch([writeMeta(`last_account_${kind}`, accountId)]);
}

export interface EarlierPayment {
  readonly id: string;
  readonly receiptNo: string;
  readonly student: string;
  readonly amountKobo: bigint;
  readonly postedOn: string;
}

/** Rules §6: payments into the same account with the same reference, for the warning. */
export async function sameReference(
  db: LocalDb,
  moneyAccountId: string,
  reference: string,
): Promise<EarlierPayment[]> {
  const normalized = normalizeReference(reference);
  if (normalized === '' || moneyAccountId === '') return [];
  const rows = await db.all(
    `SELECT p.id, p.receipt_no, p.amount_kobo, p.posted_on, s.first_name, s.middle_name, s.last_name
       FROM payments p LEFT JOIN students s ON s.id = p.student_id
      WHERE p.money_account_id = ? AND p.reference_normalized = ?
      ORDER BY p.posted_on DESC`,
    [moneyAccountId, normalized],
  );
  return rows.map((row) => ({
    id: String(row.id),
    receiptNo: text(row.receipt_no),
    student: fullName(row),
    amountKobo: wholeNumber(row.amount_kobo ?? 0),
    postedOn: text(row.posted_on),
  }));
}

/**
 * Rules §6, no reference: the same student's payments of the same amount into the same
 * account on the same day, for the likely-repeat warning.
 */
export async function likelyRepeats(
  db: LocalDb,
  input: { studentId: string; moneyAccountId: string; amountKobo: bigint; postedOn: string },
): Promise<EarlierPayment[]> {
  if (input.moneyAccountId === '' || input.postedOn === '' || input.amountKobo <= 0n) return [];
  const rows = await db.all(
    `SELECT p.id, p.receipt_no, p.amount_kobo, p.posted_on, s.first_name, s.middle_name, s.last_name
       FROM payments p LEFT JOIN students s ON s.id = p.student_id
      WHERE p.student_id = ? AND p.money_account_id = ? AND p.posted_on = ?
        AND CAST(p.amount_kobo AS TEXT) = ?
      ORDER BY p.receipt_no`,
    [input.studentId, input.moneyAccountId, input.postedOn, input.amountKobo.toString()],
  );
  return rows.map((row) => ({
    id: String(row.id),
    receiptNo: text(row.receipt_no),
    student: fullName(row),
    amountKobo: wholeNumber(row.amount_kobo ?? 0),
    postedOn: text(row.posted_on),
  }));
}

export interface School {
  readonly name: string;
  readonly address: string;
  readonly phone: string;
}

/** The letterhead, from Setup > School details. */
export async function schoolDetails(db: LocalDb): Promise<School> {
  const [school] = await db.all(`SELECT school_name, address, phone FROM school_settings LIMIT 1`);
  return {
    name: text(school?.school_name) || 'Divhelp',
    address: text(school?.address),
    phone: text(school?.phone),
  };
}

export interface ReceiptData {
  readonly paymentId: string;
  readonly receiptNo: string;
  readonly school: School;
  readonly studentId: string;
  readonly student: string;
  readonly admissionNo: string;
  readonly className: string;
  readonly amountKobo: bigint;
  readonly postedOn: string;
  readonly method: string;
  readonly account: string;
  readonly reference: string;
  readonly term: string;
  /** What the student owed, or held as credit, once this payment was saved. */
  readonly balanceAfterKobo: bigint;
  readonly recordedBy: string;
  readonly recordedAt: string;
  /** Rules §8: a reprinted receipt for a reversed payment is stamped VOID. */
  readonly void: boolean;
}

export async function receiptData(db: LocalDb, paymentId: string): Promise<ReceiptData | null> {
  const [row] = await db.all(
    `SELECT p.*, s.admission_no, s.first_name, s.middle_name, s.last_name,
            c.name AS class_name, c.arm, ma.name AS account_name, u.full_name AS recorded_by,
            e.term_id,
            EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = p.ledger_entry_id) AS reversed
       FROM payments p
       LEFT JOIN students s ON s.id = p.student_id
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN money_accounts ma ON ma.id = p.money_account_id
       LEFT JOIN users u ON u.id = p.created_by
       LEFT JOIN ledger_entries e ON e.id = p.ledger_entry_id
      WHERE p.id = ?`,
    [paymentId],
  );
  if (row === undefined) return null;
  // The account as it stood once this payment was saved: everything entered up to then.
  const entries = await db.all(
    `SELECT amount_kobo FROM ledger_entries WHERE student_id = ? AND created_at <= ?`,
    [text(row.student_id), text(row.created_at)],
  );
  return {
    paymentId,
    receiptNo: text(row.receipt_no),
    school: await schoolDetails(db),
    studentId: text(row.student_id),
    student: fullName(row),
    admissionNo: text(row.admission_no),
    className: className(row.class_name, row.arm),
    amountKobo: wholeNumber(row.amount_kobo ?? 0),
    postedOn: text(row.posted_on),
    method: methodName(text(row.method)),
    account: text(row.account_name),
    reference: text(row.reference),
    term: row.term_id == null ? '' : await termLabel(db, text(row.term_id)),
    balanceAfterKobo: sumKobo(entries.map((entry) => wholeNumber(entry.amount_kobo ?? 0))),
    recordedBy: text(row.recorded_by),
    recordedAt: text(row.created_at),
    void: Number(row.reversed ?? 0) === 1,
  };
}

/**
 * Print receipts for a day (docs/04 A6, John 6 Dec 2026): every receipt recorded on that
 * day on this PC's clock, from any PC, in receipt number order, for the office file.
 * Reversed ones are included and print with VOID, so the file has no gaps.
 */
export async function receiptsRecordedOn(db: LocalDb, isoDate: string): Promise<ReceiptData[]> {
  // created_at is UTC; the day is the office's own, so its edges are local midnights.
  const start = new Date(`${isoDate}T00:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const edge = (date: Date) => utcText(date).slice(0, 19);
  const rows = await db.all(
    `SELECT id FROM payments
      WHERE substr(created_at, 1, 19) >= ? AND substr(created_at, 1, 19) < ?
      ORDER BY receipt_no, id`,
    [edge(start), edge(end)],
  );
  const receipts: ReceiptData[] = [];
  for (const row of rows) {
    const receipt = await receiptData(db, String(row.id));
    if (receipt !== null) receipts.push(receipt);
  }
  return receipts;
}

/** The student's most recent payment, for Print receipt on A2. */
export async function lastPaymentId(db: LocalDb, studentId: string): Promise<string | null> {
  const [row] = await db.all(
    `SELECT id FROM payments WHERE student_id = ? ORDER BY posted_on DESC, created_at DESC LIMIT 1`,
    [studentId],
  );
  return row === undefined ? null : String(row.id);
}
