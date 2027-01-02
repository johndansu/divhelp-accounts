import {
  allocate,
  owedBreakdown,
  sumKobo,
  type EntryType,
  type LedgerEntry,
} from '@divhelp/accounting';
import {
  addStudentPayload,
  admissionPrefixOf,
  editStudentPayload,
  newId,
  nextAdmissionNo,
  STUDENT_COLUMNS,
  studentDetails,
  type EditStudentPayload,
  type ParentSheetStudent,
  type SheetContext,
  type SheetParent,
  type StudentDetails,
  type StudentDetailsInput,
  type StudentField,
} from '@divhelp/shared';
import {
  BILL_ACTIONS,
  DEBT_ACTIONS,
  LOG_ACTIONS,
  MONEY_ACTIONS,
  PAYROLL_ACTIONS,
  STOCK_ACTIONS,
  TERM_ACTIONS,
} from './actions.js';
import { wholeNumber, type LocalDb, type Row, type SqlValue, type Statement } from './db.js';
import { queueEntry, SaveRefused, type Saver } from './payments.js';
import { insertRow, readMeta, utcText } from './schema.js';

// docs/04 A1 and A2 on the office PC: search, the student's account, and Add student and
// Edit details saved offline (docs/06 §3, §8). All reads come from this PC's copy.

/** A form the rules refuse: a message for each field, saying how to fix it. Nothing was saved. */
export class FormProblems extends Error {
  constructor(readonly fields: Readonly<Record<string, string>>) {
    super('Some fields need fixing.');
  }
}

const TERM_NAMES: Record<string, string> = {
  first: 'First Term',
  second: 'Second Term',
  third: 'Third Term',
};

const text = (value: SqlValue | undefined): string => (value == null ? '' : String(value));
const nullable = (value: SqlValue | undefined): string | null =>
  value == null ? null : String(value);

export function className(name: SqlValue | undefined, arm: SqlValue | undefined): string {
  return `${text(name)}${text(arm)}`;
}

export function fullName(row: Row): string {
  return [row.first_name, row.middle_name, row.last_name]
    .filter((part) => part != null && part !== '')
    .join(' ');
}

// ── Search (A1) ──────────────────────────────────────────────────────────────

export interface StudentHit {
  readonly id: string;
  readonly admissionNo: string;
  readonly name: string;
  readonly className: string;
  readonly balanceKobo: bigint;
  readonly status: string;
}

const likeEscape = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`);

/**
 * Search as you type, by any part of the name or the admission number, in any order
 * ("okafor chi"). An exact admission number comes first, then names that start with what
 * was typed. Students who left come after those still at school.
 */
export async function searchStudents(
  db: LocalDb,
  typed: string,
  limit = 12,
): Promise<StudentHit[]> {
  const words = typed.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5);
  if (words.length === 0) return [];
  // A number the student had before Grade 6 to JSS 1 still finds them (John, 7 Dec 2026).
  const before = `coalesce((SELECT group_concat(p.admission_no, ' ') FROM previous_admission_numbers p WHERE p.student_id = s.id), '')`;
  const haystack = `lower(s.first_name || ' ' || coalesce(s.middle_name, '') || ' ' || s.last_name || ' ' || s.admission_no || ' ' || ${before})`;
  const whole = typed.trim().toUpperCase();
  const first = likeEscape(words[0] as string);
  const rows = await db.all(
    `SELECT s.id, s.admission_no, s.first_name, s.middle_name, s.last_name, s.balance_kobo,
            s.status, c.name AS class_name, c.arm
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
      WHERE ${words.map(() => `${haystack} LIKE ? ESCAPE '\\'`).join(' AND ')}
      ORDER BY CASE
                 WHEN upper(s.admission_no) = ? OR upper(${before}) = ? THEN 0
                 WHEN upper(s.admission_no) LIKE ? ESCAPE '\\' THEN 1
                 WHEN lower(s.first_name) LIKE ? ESCAPE '\\' OR lower(s.last_name) LIKE ? ESCAPE '\\' THEN 2
                 ELSE 3
               END,
               s.status <> 'active', s.last_name, s.first_name, s.admission_no
      LIMIT ?`,
    [
      ...words.map((word) => `%${likeEscape(word)}%`),
      whole,
      whole,
      `${likeEscape(whole)}%`,
      `${first}%`,
      `${first}%`,
      limit,
    ],
  );
  return rows.map((row) => ({
    id: String(row.id),
    admissionNo: text(row.admission_no),
    name: fullName(row),
    className: className(row.class_name, row.arm),
    balanceKobo: wholeNumber(row.balance_kobo ?? 0),
    status: text(row.status),
  }));
}

/** A1 "Today": the signed-in accountant's own payments since midnight on this PC. */
export async function todaySummary(
  db: LocalDb,
  userId: string,
  now: Date,
): Promise<{ count: number; totalKobo: bigint }> {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const rows = await db.all(
    `SELECT p.amount_kobo FROM payments p
      WHERE p.created_by = ? AND p.created_at >= ?
        AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = p.ledger_entry_id)`,
    [userId, utcText(midnight)],
  );
  return {
    count: rows.length,
    totalKobo: sumKobo(rows.map((row) => wholeNumber(row.amount_kobo ?? 0))),
  };
}

// ── The student's account (A2) ───────────────────────────────────────────────

export interface Guardian {
  readonly id: string;
  readonly fullName: string;
  readonly relationship: string | null;
  readonly phone: string | null;
}

export interface BillLine {
  readonly entryId: string;
  readonly description: string;
  readonly netKobo: bigint;
  readonly paidKobo: bigint;
  readonly outstandingKobo: bigint;
}

/** One term of the breakdown for parents: only what is still unpaid. */
export interface OwedTermLines {
  readonly termId: string;
  readonly label: string;
  readonly owedKobo: bigint;
  readonly lines: readonly BillLine[];
}

export interface SessionPayment {
  readonly id: string;
  readonly postedOn: string;
  readonly receiptNo: string | null;
  readonly method: string;
  /** Positive: what was paid. */
  readonly amountKobo: bigint;
}

export interface HistoryRow {
  readonly id: string;
  readonly postedOn: string;
  readonly kind: string;
  readonly detail: string;
  /** Signed, as in the ledger: positive adds to what is owed. */
  readonly amountKobo: bigint;
  readonly receiptNo: string | null;
  readonly paymentId: string | null;
  /** The reversal that cancelled this row, if any. */
  readonly reversedBy: string | null;
  /** For a reversal: the row it cancels. */
  readonly reverses: string | null;
}

export interface PrintedBill {
  readonly billNo: string;
  /** When it was made, and the day to pay by: the first day of the term (John, 8 Dec 2026). */
  readonly issuedOn: string;
  readonly payBy: string;
  readonly lines: readonly {
    readonly description: string;
    readonly lineKind: 'charge' | 'discount';
    readonly amountKobo: bigint;
  }[];
  readonly netKobo: bigint;
  readonly broughtForwardKobo: bigint;
}

export interface StudentAccount {
  readonly id: string;
  readonly name: string;
  readonly details: StudentDetailsInput & { readonly admissionNo: string };
  /** Numbers the student had before, oldest first (Grade 6 to JSS 1, John, 7 Dec 2026). */
  readonly previousNumbers: readonly string[];
  readonly className: string;
  readonly status: string;
  readonly guardian: Guardian | null;
  readonly balanceKobo: bigint;
  readonly term: { readonly id: string; readonly label: string } | null;
  /** This term's bill as posted, for the printed bill (docs/10 §2.1); null before it is made. */
  readonly printedBill: PrintedBill | null;
  /** This term's bill: each charge after its own discounts, what is paid and what is left. */
  readonly bill: readonly BillLine[];
  /** Every entry, newest first (docs/04 A2). */
  readonly history: readonly HistoryRow[];
  /**
   * The breakdown for parents (docs/04 A5, John 6 Dec 2026): what is still unpaid, oldest
   * term first. The parts add up to `owedKobo`, the sum of the ledger.
   */
  readonly owed: {
    readonly owedKobo: bigint;
    readonly otherKobo: bigint;
    readonly terms: readonly OwedTermLines[];
  };
  /** Payments this session that still stand, oldest first. */
  readonly sessionPayments: readonly SessionPayment[];
}

export async function termLabel(db: LocalDb, termId: string): Promise<string> {
  const [row] = await db.all(
    `SELECT t.name, s.name AS session_name FROM terms t
       LEFT JOIN academic_sessions s ON s.id = t.session_id WHERE t.id = ?`,
    [termId],
  );
  if (row === undefined) return '';
  return [TERM_NAMES[text(row.name)] ?? text(row.name), text(row.session_name)]
    .filter(Boolean)
    .join(' ');
}

const METHOD_NAMES: Record<string, string> = {
  bank_transfer: 'Bank transfer',
  cash: 'Cash',
  pos: 'POS',
};

export function methodName(method: string): string {
  return METHOD_NAMES[method] ?? method;
}

export async function studentAccount(
  db: LocalDb,
  studentId: string,
): Promise<StudentAccount | null> {
  const [student] = await db.all(
    `SELECT s.*, c.name AS class_name, c.arm FROM students s
       LEFT JOIN classes c ON c.id = s.class_id WHERE s.id = ?`,
    [studentId],
  );
  if (student === undefined) return null;
  const [guardianRow] = await db.all(
    `SELECT g.id, g.full_name, g.relationship, g.phone FROM student_guardians sg
       JOIN guardians g ON g.id = sg.guardian_id
      WHERE sg.student_id = ? ORDER BY sg.is_primary DESC, sg.created_at LIMIT 1`,
    [studentId],
  );
  const guardian: Guardian | null =
    guardianRow === undefined
      ? null
      : {
          id: String(guardianRow.id),
          fullName: text(guardianRow.full_name),
          relationship: nullable(guardianRow.relationship),
          phone: nullable(guardianRow.phone),
        };

  const [openTerm] = await db.all(`SELECT id FROM terms WHERE status = 'open' LIMIT 1`);
  const terms = await db.all(`SELECT id, session_id FROM terms ORDER BY starts_on, id`);
  const priorities = await db.all(`SELECT id, priority FROM fee_items`);
  const rows = await db.all(
    `SELECT e.id, e.term_id, e.entry_type, e.amount_kobo, e.posted_on, e.fee_item_id,
            e.reverses_entry_id, e.reason, e.created_at,
            bl.description AS line_description, bl.bill_id,
            p.id AS payment_id, p.receipt_no, p.method, p.reference, ma.name AS account_name,
            op.receipt_no AS reversed_receipt_no
       FROM ledger_entries e
       LEFT JOIN bill_lines bl ON bl.ledger_entry_id = e.id
       LEFT JOIN payments p ON p.ledger_entry_id = e.id
       LEFT JOIN money_accounts ma ON ma.id = p.money_account_id
       LEFT JOIN payments op ON op.ledger_entry_id = e.reverses_entry_id
      WHERE e.student_id = ?
      ORDER BY e.posted_on DESC, e.created_at DESC, e.id DESC`,
    [studentId],
  );

  const entries: LedgerEntry[] = rows.map((row) => ({
    id: String(row.id),
    termId: text(row.term_id),
    entryType: text(row.entry_type) as EntryType,
    amountKobo: wholeNumber(row.amount_kobo ?? 0),
    postedOn: text(row.posted_on),
    feeItemId: nullable(row.fee_item_id),
    reversesEntryId: nullable(row.reverses_entry_id),
  }));
  const allocationInput = {
    entries,
    termRank: new Map(terms.map((row, index) => [String(row.id), index])),
    feeItemPriority: new Map(
      priorities.map((row) => [String(row.id), Number(row.priority ?? Number.MAX_SAFE_INTEGER)]),
    ),
  };
  const allocation = allocate(allocationInput);
  const description = new Map(rows.map((row) => [String(row.id), text(row.line_description)]));
  const termId = openTerm === undefined ? null : String(openTerm.id);
  const bill: BillLine[] = allocation.charges
    .filter((charge) => charge.termId === termId)
    .map((charge) => ({
      entryId: charge.entryId,
      description: description.get(charge.entryId) || 'Charge',
      netKobo: charge.netKobo,
      paidKobo: charge.paidKobo,
      outstandingKobo: charge.outstandingKobo,
    }));

  const reversalOf = new Map(
    rows
      .filter((row) => row.reverses_entry_id != null)
      .map((row) => [String(row.reverses_entry_id), String(row.id)]),
  );
  const labels = new Map<string, string>();
  for (const id of new Set(entries.map((entry) => entry.termId))) {
    labels.set(id, await termLabel(db, id));
  }

  const breakdown = owedBreakdown(allocationInput);
  const owed = {
    owedKobo: breakdown.owedKobo,
    otherKobo: breakdown.otherKobo,
    terms: breakdown.terms.map((term) => ({
      termId: term.termId,
      label: labels.get(term.termId) ?? '',
      owedKobo: term.owedKobo,
      lines: term.lines.map((line) => ({
        entryId: line.entryId,
        description: description.get(line.entryId) || 'Charge',
        netKobo: line.netKobo,
        paidKobo: line.paidKobo,
        outstandingKobo: line.outstandingKobo,
      })),
    })),
  };

  // This session: the open term's, or the latest term's when none is open.
  const sessionOf = new Map(terms.map((row) => [String(row.id), text(row.session_id)]));
  const sessionTermId = termId ?? (terms.length === 0 ? null : String(terms[terms.length - 1]?.id));
  const session = sessionTermId === null ? null : sessionOf.get(sessionTermId);
  const sessionPayments: SessionPayment[] = rows
    .filter(
      (row) =>
        text(row.entry_type) === 'payment' &&
        !reversalOf.has(String(row.id)) &&
        session != null &&
        sessionOf.get(text(row.term_id)) === session,
    )
    .map((row) => ({
      id: String(row.id),
      postedOn: text(row.posted_on),
      receiptNo: nullable(row.receipt_no),
      method: methodName(text(row.method)),
      amountKobo: -wholeNumber(row.amount_kobo ?? 0),
    }))
    .reverse();

  // A bill's charges and discounts read as one row, as on the printed bill (docs/04 A2).
  const history: HistoryRow[] = [];
  const billRows = new Map<string, { index: number; ids: string[] }>();
  for (const row of rows) {
    const id = String(row.id);
    const type = text(row.entry_type);
    const amountKobo = wholeNumber(row.amount_kobo ?? 0);
    const billId = nullable(row.bill_id);
    if (billId !== null && (type === 'charge' || type === 'discount') && !reversalOf.has(id)) {
      const known = billRows.get(billId);
      if (known !== undefined) {
        const existing = history[known.index] as HistoryRow;
        history[known.index] = { ...existing, amountKobo: existing.amountKobo + amountKobo };
        known.ids.push(id);
        continue;
      }
      billRows.set(billId, { index: history.length, ids: [id] });
      history.push({
        id,
        postedOn: text(row.posted_on),
        kind: 'Bill',
        detail: labels.get(text(row.term_id)) ?? '',
        amountKobo,
        receiptNo: null,
        paymentId: null,
        reversedBy: null,
        reverses: null,
      });
      continue;
    }
    history.push({
      id,
      postedOn: text(row.posted_on),
      ...describe(row, type),
      amountKobo,
      receiptNo: nullable(row.receipt_no),
      paymentId: nullable(row.payment_id),
      reversedBy: reversalOf.get(id) ?? null,
      reverses: nullable(row.reverses_entry_id),
    });
  }

  const previous = await db.all(
    `SELECT admission_no FROM previous_admission_numbers WHERE student_id = ? ORDER BY replaced_on`,
    [studentId],
  );
  const [billRow] =
    termId === null
      ? []
      : await db.all(
          `SELECT b.id, b.bill_no, b.generated_at, b.created_at, b.net_kobo, b.brought_forward_kobo,
                  t.starts_on
             FROM bills b JOIN terms t ON t.id = b.term_id
            WHERE b.student_id = ? AND b.term_id = ?`,
          [studentId, termId],
        );
  // UUIDv7 ids keep the order the lines were posted in: the bill's own order.
  const billLines =
    billRow === undefined
      ? []
      : await db.all(
          // A line reversed in the bill's own term is off the bill (an optional item removed).
          `SELECT bl.description, bl.line_kind, bl.amount_kobo
             FROM bill_lines bl JOIN bills b ON b.id = bl.bill_id
            WHERE bl.bill_id = ?
              AND NOT EXISTS (SELECT 1 FROM ledger_entries r
                               WHERE r.reverses_entry_id = bl.ledger_entry_id AND r.term_id = b.term_id)
            ORDER BY bl.id`,
          [String(billRow.id)],
        );
  const printedBill: PrintedBill | null =
    billRow === undefined
      ? null
      : {
          billNo: text(billRow.bill_no),
          issuedOn: (text(billRow.generated_at) || text(billRow.created_at)).slice(0, 10),
          payBy: text(billRow.starts_on).slice(0, 10),
          lines: billLines.map((line) => ({
            description: text(line.description),
            lineKind: text(line.line_kind) === 'discount' ? 'discount' : 'charge',
            amountKobo: wholeNumber(line.amount_kobo ?? 0),
          })),
          netKobo: wholeNumber(billRow.net_kobo ?? 0),
          broughtForwardKobo: wholeNumber(billRow.brought_forward_kobo ?? 0),
        };

  return {
    id: studentId,
    name: fullName(student),
    previousNumbers: previous.map((row) => text(row.admission_no)),
    details: {
      admissionNo: text(student.admission_no),
      firstName: text(student.first_name),
      middleName: text(student.middle_name),
      lastName: text(student.last_name),
      gender: text(student.gender),
      dateOfBirth: text(student.date_of_birth),
      classId: text(student.class_id),
      admittedOn: text(student.admitted_on),
      guardianName: guardian?.fullName ?? '',
      guardianRelationship: guardian?.relationship ?? '',
      guardianPhone: guardian?.phone ?? '',
    },
    className: className(student.class_name, student.arm),
    status: text(student.status),
    guardian,
    balanceKobo: wholeNumber(student.balance_kobo ?? 0),
    term:
      termId === null
        ? null
        : { id: termId, label: labels.get(termId) ?? (await termLabel(db, termId)) },
    printedBill,
    bill,
    history,
    owed,
    sessionPayments,
  };
}

/** Printing in bulk: the accounts in the order given, skipping any this PC no longer has. */
export async function studentAccounts(
  db: LocalDb,
  studentIds: readonly string[],
): Promise<StudentAccount[]> {
  const accounts: StudentAccount[] = [];
  for (const id of studentIds) {
    const account = await studentAccount(db, id);
    if (account !== null) accounts.push(account);
  }
  return accounts;
}

function describe(row: Row, type: string): { kind: string; detail: string } {
  switch (type) {
    case 'payment':
      return {
        kind: 'Payment',
        detail: [methodName(text(row.method)), text(row.account_name), text(row.reference)]
          .filter(Boolean)
          .join(' · '),
      };
    case 'reversal':
      return {
        kind: 'Reversal',
        detail: [
          row.reversed_receipt_no == null ? '' : `of receipt ${text(row.reversed_receipt_no)}`,
          text(row.reason),
        ]
          .filter(Boolean)
          .join(' · '),
      };
    case 'charge':
      return { kind: 'Charge', detail: text(row.line_description) };
    case 'discount':
      return { kind: 'Discount', detail: text(row.line_description) };
    case 'credit_transfer_in':
      return { kind: 'Credit moved in', detail: text(row.reason) };
    case 'credit_transfer_out':
      return { kind: 'Credit moved out', detail: text(row.reason) };
    case 'refund':
      return { kind: 'Refund', detail: text(row.reason) };
    case 'write_off':
      return { kind: 'Written off', detail: text(row.reason) };
    default:
      return { kind: type, detail: '' };
  }
}

// ── Lists the forms need ─────────────────────────────────────────────────────

export async function activeClasses(db: LocalDb): Promise<{ id: string; name: string }[]> {
  const rows = await db.all(
    `SELECT id, name, arm FROM classes WHERE is_active = 1 ORDER BY level_order, arm, name`,
  );
  return rows.map((row) => ({ id: String(row.id), name: className(row.name, row.arm) }));
}

/** What a student's next admission number depends on: their class's school, and when they joined. */
export interface AdmissionFor {
  readonly classId?: string | null | undefined;
  readonly admittedOn?: string | null | undefined;
}

/**
 * The next admission number for this student (John, 7 Dec 2026): DHS or DHC by their class's
 * school, the year they joined, then that school's count, which never starts again. From the
 * numbers on this PC. Empty until the class is chosen.
 */
export async function suggestAdmissionNo(
  db: LocalDb,
  student: AdmissionFor,
  now: Date,
): Promise<string> {
  if (!student.classId) return '';
  const [klass] = await db.all(`SELECT school_id FROM classes WHERE id = ?`, [student.classId]);
  const prefix = admissionPrefixOf(text(klass?.school_id));
  if (prefix === null) return '';
  const joined = /^(\d{4})-/.exec(student.admittedOn ?? '')?.[1];
  const year = joined === undefined ? now.getFullYear() : Number.parseInt(joined, 10);
  // Old numbers count too, so none is given twice.
  const rows = await db.all(
    `SELECT admission_no FROM students WHERE admission_no LIKE ?
     UNION ALL SELECT admission_no FROM previous_admission_numbers WHERE admission_no LIKE ?`,
    [`${prefix}/%`, `${prefix}/%`],
  );
  return nextAdmissionNo(
    rows.map((row) => text(row.admission_no)),
    prefix,
    year,
  );
}

/** For Sync status: the next free number for a new student the server refused. */
export async function suggestAdmissionNoAgain(
  db: LocalDb,
  queueId: string,
  now: Date,
): Promise<string> {
  const [row] = await db.all(`SELECT payload FROM _queue WHERE id = ?`, [queueId]);
  if (row === undefined) return '';
  const parsed = addStudentPayload.safeParse(JSON.parse(text(row.payload)));
  return parsed.success ? suggestAdmissionNo(db, parsed.data.details, now) : '';
}

// ── Add student and Edit details, offline (docs/06 §3, §8) ───────────────────

function problemsOf(issues: readonly { path: PropertyKey[]; message: string }[]): FormProblems {
  const fields: Record<string, string> = {};
  for (const issue of issues) {
    const key = String(issue.path[0] ?? 'form');
    fields[key] ??= issue.message;
  }
  return new FormProblems(fields);
}

async function checkAdmissionNo(
  db: LocalDb,
  admissionNo: string,
  studentId: string | null,
  student: AdmissionFor,
  now: Date,
): Promise<void> {
  const [taken] = await db.all(
    `SELECT first_name, middle_name, last_name FROM students WHERE admission_no = ? AND id <> ?`,
    [admissionNo, studentId ?? ''],
  );
  const [before] =
    taken === undefined
      ? await db.all(
          `SELECT s.first_name, s.middle_name, s.last_name FROM previous_admission_numbers p
             JOIN students s ON s.id = p.student_id
            WHERE p.admission_no = ? AND p.student_id <> ?`,
          [admissionNo, studentId ?? ''],
        )
      : [];
  if (taken !== undefined || before !== undefined) {
    const free = await suggestAdmissionNo(db, student, now);
    const why =
      taken !== undefined
        ? `${admissionNo} is already used by ${fullName(taken)}.`
        : `${admissionNo} was ${fullName(before as Row)}'s number before.`;
    throw new FormProblems({
      admissionNo: `${why}${free === '' ? '' : ` The next free number is ${free}.`}`,
    });
  }
}

async function openTermId(db: LocalDb): Promise<string | null> {
  const [term] = await db.all(`SELECT id FROM terms WHERE status = 'open' LIMIT 1`);
  return term === undefined ? null : String(term.id);
}

async function ready(db: LocalDb): Promise<void> {
  if ((await readMeta(db, 'ready')) !== '1') {
    throw new SaveRefused(
      'not_ready',
      'This PC is still getting its first copy of the records. Connect to the internet.',
    );
  }
}

function who(saver: Saver, madeAt: Date): Record<string, SqlValue> {
  return {
    created_at: utcText(madeAt),
    updated_at: utcText(madeAt),
    created_by: saver.userId,
    device_id: saver.deviceId,
    version: 1,
  };
}

/** What Add student writes on this PC, and its queue entry (docs/06 §3). */
function addStudentStatements(
  details: StudentDetails,
  termId: string | null,
  saver: Saver,
  now: Date,
): { studentId: string; queueId: string; statements: Statement[] } {
  const payload = addStudentPayload.parse({
    studentId: newId(),
    guardianId: newId(),
    studentGuardianId: newId(),
    classHistoryId: newId(),
    termId,
    details,
  });
  const queued = queueEntry({
    action: 'student.add',
    payload,
    saver,
    madeAt: now,
    creates: [payload.studentId, payload.guardianId, payload.studentGuardianId],
    uses: [],
  });
  const stamp = who(saver, now);
  const statements: Statement[] = [
    insertRow('guardians', {
      id: payload.guardianId,
      ...stamp,
      full_name: details.guardianName,
      relationship: details.guardianRelationship,
      phone: details.guardianPhone,
    }),
    insertRow('students', {
      id: payload.studentId,
      ...stamp,
      admission_no: details.admissionNo,
      first_name: details.firstName,
      middle_name: details.middleName,
      last_name: details.lastName,
      gender: details.gender,
      date_of_birth: details.dateOfBirth,
      class_id: details.classId,
      status: 'active',
      admitted_on: details.admittedOn,
      balance_kobo: 0n,
    }),
    insertRow('student_guardians', {
      id: payload.studentGuardianId,
      ...stamp,
      student_id: payload.studentId,
      guardian_id: payload.guardianId,
      is_primary: 1,
    }),
    queued.statement,
  ];
  if (payload.termId !== null) {
    statements.push(
      insertRow('student_class_history', {
        id: payload.classHistoryId,
        ...stamp,
        student_id: payload.studentId,
        class_id: details.classId,
        term_id: payload.termId,
      }),
    );
  }
  return { studentId: payload.studentId, queueId: queued.id, statements };
}

export async function addStudent(
  db: LocalDb,
  form: StudentDetailsInput,
  saver: Saver,
  now: Date,
): Promise<{ studentId: string; queueId: string }> {
  await ready(db);
  const parsed = studentDetails.safeParse(form);
  if (!parsed.success) throw problemsOf(parsed.error.issues);
  const details = parsed.data;
  await checkAdmissionNo(db, details.admissionNo, null, details, now);
  const added = addStudentStatements(details, await openTermId(db), saver, now);
  await db.batch(added.statements);
  return { studentId: added.studentId, queueId: added.queueId };
}

// ── Add from a sheet (docs/04 A1, John, 9 Dec 2026) ──────────────────────────

/** What the sheet's rows are checked against: this PC's classes, numbers and students. */
export async function sheetContext(db: LocalDb, today: string): Promise<SheetContext> {
  const [classes, numbers, students] = await Promise.all([
    db.all(
      `SELECT id, name, arm, school_id FROM classes WHERE is_active = 1
        ORDER BY level_order, arm, name`,
    ),
    db.all(
      `SELECT admission_no FROM students
       UNION ALL SELECT admission_no FROM previous_admission_numbers`,
    ),
    db.all(
      `SELECT first_name, middle_name, last_name, class_id, admission_no FROM students
        WHERE status = 'active'`,
    ),
  ]);
  return {
    classes: classes.map((row) => ({
      id: text(row.id),
      name: className(row.name, row.arm),
      schoolId: text(row.school_id),
    })),
    numbersInUse: numbers.map((row) => text(row.admission_no)),
    students: students.map((row) => ({
      name: fullName(row),
      classId: text(row.class_id),
      admissionNo: text(row.admission_no),
    })),
    today,
  };
}

/**
 * Every student of a checked sheet, added at once as if each was typed into Add student: one
 * queue entry each, so they reach the server as students added by hand do. All or none.
 */
export async function addStudents(
  db: LocalDb,
  students: readonly StudentDetails[],
  saver: Saver,
  now: Date,
): Promise<number> {
  await ready(db);
  // Checked again here: another save on this PC may have used a number since the check.
  const used = new Set(
    (
      await db.all(
        `SELECT admission_no FROM students
         UNION ALL SELECT admission_no FROM previous_admission_numbers`,
      )
    ).map((row) => text(row.admission_no)),
  );
  const clash = students.find((student) => used.has(student.admissionNo));
  if (clash !== undefined) {
    throw new SaveRefused(
      'number_taken',
      `${clash.admissionNo} was used on this PC since the sheet was checked. Choose the sheet again.`,
    );
  }
  const termId = await openTermId(db);
  await db.batch(
    students.flatMap(
      (details) =>
        addStudentStatements(studentDetails.parse(details), termId, saver, now).statements,
    ),
  );
  return students.length;
}

/** What an edit sets on the PC's copy. Also used to put back an edit the server refused. */
export function applyStudentFields(
  edit: Pick<EditStudentPayload, 'studentId' | 'guardianId' | 'termId' | 'classHistoryId'> & {
    newStudentGuardianId?: string | null;
  },
  values: Partial<Record<StudentField, SqlValue>>,
  saver: Saver,
  madeAt: Date,
): Statement[] {
  const statements: Statement[] = [];
  const studentSets: string[] = [];
  const studentParams: SqlValue[] = [];
  const guardianSets: string[] = [];
  const guardianParams: SqlValue[] = [];
  for (const [field, value] of Object.entries(values) as [StudentField, SqlValue][]) {
    const target = STUDENT_COLUMNS[field];
    if (target.table === 'students') {
      studentSets.push(`"${target.column}" = ?`);
      studentParams.push(value);
    } else {
      guardianSets.push(`"${target.column}" = ?`);
      guardianParams.push(value);
    }
  }
  const stamped = `updated_at = ?, version = version + 1`;
  if (studentSets.length > 0) {
    statements.push({
      sql: `UPDATE students SET ${studentSets.join(', ')}, ${stamped} WHERE id = ?`,
      params: [...studentParams, utcText(madeAt), edit.studentId],
    });
  }
  if (guardianSets.length > 0 && edit.guardianId !== null) {
    if (edit.newStudentGuardianId) {
      const stamp = who(saver, madeAt);
      statements.push(
        {
          sql: `INSERT INTO guardians (id, created_at, updated_at, created_by, device_id, version, full_name)
                SELECT ?, ?, ?, ?, ?, 1, '' WHERE NOT EXISTS (SELECT 1 FROM guardians WHERE id = ?)`,
          params: [
            edit.guardianId,
            stamp.created_at as string,
            stamp.updated_at as string,
            saver.userId,
            saver.deviceId,
            edit.guardianId,
          ],
        },
        {
          sql: `INSERT INTO student_guardians (id, created_at, updated_at, created_by, device_id, version, student_id, guardian_id, is_primary)
                SELECT ?, ?, ?, ?, ?, 1, ?, ?, 1 WHERE NOT EXISTS (SELECT 1 FROM student_guardians WHERE id = ?)`,
          params: [
            edit.newStudentGuardianId,
            stamp.created_at as string,
            stamp.updated_at as string,
            saver.userId,
            saver.deviceId,
            edit.studentId,
            edit.guardianId,
            edit.newStudentGuardianId,
          ],
        },
      );
    }
    statements.push({
      sql: `UPDATE guardians SET ${guardianSets.join(', ')}, ${stamped} WHERE id = ?`,
      params: [...guardianParams, utcText(madeAt), edit.guardianId],
    });
  }
  if (values.classId != null && edit.termId != null && edit.classHistoryId != null) {
    const stamp = who(saver, madeAt);
    statements.push(
      {
        sql: `UPDATE student_class_history SET class_id = ?, updated_at = ? WHERE student_id = ? AND term_id = ?`,
        params: [values.classId, utcText(madeAt), edit.studentId, edit.termId],
      },
      {
        sql: `INSERT INTO student_class_history (id, created_at, updated_at, created_by, device_id, version, student_id, class_id, term_id)
              SELECT ?, ?, ?, ?, ?, 1, ?, ?, ? WHERE NOT EXISTS
                (SELECT 1 FROM student_class_history WHERE student_id = ? AND term_id = ?)`,
        params: [
          edit.classHistoryId,
          stamp.created_at as string,
          stamp.updated_at as string,
          saver.userId,
          saver.deviceId,
          edit.studentId,
          values.classId,
          edit.termId,
          edit.studentId,
          edit.termId,
        ],
      },
    );
  }
  return statements;
}

/** The queue payload of an edit, plus what the PC had before, to put back on a refusal. */
export type QueuedEdit = EditStudentPayload & {
  readonly localBefore: Partial<Record<StudentField, SqlValue>>;
};

const sameValue = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

export async function editStudent(
  db: LocalDb,
  studentId: string,
  form: StudentDetailsInput,
  saver: Saver,
  now: Date,
): Promise<{ queueId: string; changed: StudentField[] }> {
  await ready(db);
  const account = await studentAccount(db, studentId);
  if (account === null) throw new SaveRefused('no_student', 'This student is not on this PC.');
  const parsed = studentDetails.safeParse(form);
  if (!parsed.success) throw problemsOf(parsed.error.issues);
  // Field by field, so one odd old value (a phone typed before this app) cannot hide the rest.
  const before: Partial<Record<StudentField, unknown>> = {};
  for (const field of Object.keys(STUDENT_COLUMNS) as StudentField[]) {
    const raw = account.details[field];
    const tidy = studentDetails.shape[field].safeParse(raw);
    before[field] = tidy.success ? tidy.data : raw === '' ? null : raw;
  }
  const changes: Partial<Record<StudentField, unknown>> = {};
  const localBefore: Partial<Record<StudentField, SqlValue>> = {};
  for (const field of Object.keys(STUDENT_COLUMNS) as StudentField[]) {
    if (!sameValue(parsed.data[field], before[field])) {
      changes[field] = parsed.data[field];
      localBefore[field] = (before[field] ?? null) as SqlValue;
    }
  }
  const changed = Object.keys(changes) as StudentField[];
  if (changed.length === 0) throw new SaveRefused('no_changes', 'Nothing was changed.');
  if (changes.admissionNo !== undefined) {
    await checkAdmissionNo(db, changes.admissionNo as string, studentId, parsed.data, now);
  }
  const guardianChanged = changed.some((field) => STUDENT_COLUMNS[field].table === 'guardians');
  const newGuardian = guardianChanged && account.guardian === null;
  const termId = changes.classId !== undefined ? await openTermId(db) : null;
  const payload = editStudentPayload.parse({
    studentId,
    changes,
    guardianId: guardianChanged ? (account.guardian?.id ?? newId()) : null,
    newStudentGuardianId: newGuardian ? newId() : null,
    classHistoryId: termId === null ? null : newId(),
    termId,
  });
  const queued = queueEntry({
    action: 'student.edit',
    payload: { ...payload, localBefore } satisfies QueuedEdit,
    saver,
    madeAt: now,
    creates: newGuardian
      ? [payload.guardianId as string, payload.newStudentGuardianId as string]
      : [],
    uses: [studentId],
  });
  await db.batch([
    ...applyStudentFields(
      payload,
      payload.changes as Partial<Record<StudentField, SqlValue>>,
      saver,
      now,
    ),
    queued.statement,
  ]);
  return { queueId: queued.id, changed };
}

// ── Parent details from a sheet (docs/04 A1, John, 2 Jan 2027) ───────────────────────────

/** A student for the Parent details list: every active one, in class order. */
export interface ParentListStudent extends ParentSheetStudent {
  readonly classId: string | null;
}

export async function parentSheetStudents(db: LocalDb): Promise<ParentListStudent[]> {
  await ready(db);
  const rows = await db.all(
    `SELECT s.id, s.admission_no, s.first_name, s.middle_name, s.last_name, s.class_id,
            c.name AS class_name, c.arm,
            EXISTS (SELECT 1 FROM student_guardians sg WHERE sg.student_id = s.id) AS has_parent
       FROM students s LEFT JOIN classes c ON c.id = s.class_id
      WHERE s.status = 'active'
      ORDER BY c.level_order, c.arm, c.name, s.last_name, s.first_name, s.admission_no`,
  );
  return rows.map((row) => ({
    id: String(row.id),
    admissionNo: text(row.admission_no),
    name: fullName(row),
    classId: nullable(row.class_id),
    className: className(row.class_name, row.arm),
    hasParent: Boolean(row.has_parent),
  }));
}

/**
 * The parents of a checked sheet, saved at once, each as the Edit details of a student with no
 * parent yet: one queue entry each, so they reach the server as edits made by hand. All or none.
 */
export async function addParents(
  db: LocalDb,
  parents: readonly SheetParent[],
  saver: Saver,
  now: Date,
): Promise<number> {
  await ready(db);
  // Checked again here: someone may have added a parent on this PC since the sheet was checked.
  const withParent = new Set(
    (await db.all(`SELECT DISTINCT student_id FROM student_guardians`)).map((row) =>
      text(row.student_id),
    ),
  );
  const taken = parents.find((parent) => withParent.has(parent.studentId));
  if (taken !== undefined) {
    throw new SaveRefused(
      'has_parent',
      `${taken.name} was given parent details on this PC since the sheet was checked. Choose the sheet again.`,
    );
  }
  const statements: Statement[] = [];
  for (const parent of parents) {
    const changes: Partial<Record<StudentField, string>> = {
      guardianName: parent.guardianName,
      guardianPhone: parent.guardianPhone,
    };
    if (parent.guardianRelationship !== null) {
      changes.guardianRelationship = parent.guardianRelationship;
    }
    const payload = editStudentPayload.parse({
      studentId: parent.studentId,
      changes,
      guardianId: newId(),
      newStudentGuardianId: newId(),
      classHistoryId: null,
      termId: null,
    });
    const localBefore = Object.fromEntries(
      Object.keys(changes).map((field) => [field, null]),
    ) as Partial<Record<StudentField, SqlValue>>;
    const queued = queueEntry({
      action: 'student.edit',
      payload: { ...payload, localBefore } satisfies QueuedEdit,
      saver,
      madeAt: now,
      creates: [payload.guardianId as string, payload.newStudentGuardianId as string],
      uses: [parent.studentId],
    });
    statements.push(
      ...applyStudentFields(
        payload,
        payload.changes as Partial<Record<StudentField, SqlValue>>,
        saver,
        now,
      ),
      queued.statement,
    );
  }
  await db.batch(statements);
  return parents.length;
}

/** For the engine: an edit still waiting is put back after a download refreshed the row. */
export function reapplyWaitingEdit(payloadText: string, saver: Saver, madeAt: Date): Statement[] {
  const parsed = editStudentPayload.safeParse(JSON.parse(payloadText));
  if (!parsed.success) return [];
  return applyStudentFields(
    { ...parsed.data, newStudentGuardianId: null },
    parsed.data.changes as Partial<Record<StudentField, SqlValue>>,
    saver,
    madeAt,
  );
}

/** For the engine: the server refused an edit, so the PC's copy goes back to what it had. */
export function undoRefusedEdit(payloadText: string, saver: Saver, madeAt: Date): Statement[] {
  const raw = JSON.parse(payloadText) as Partial<QueuedEdit>;
  const parsed = editStudentPayload.safeParse(raw);
  if (!parsed.success || raw.localBefore === undefined) return [];
  return applyStudentFields(
    { ...parsed.data, newStudentGuardianId: null, classHistoryId: null },
    raw.localBefore,
    saver,
    madeAt,
  );
}

/**
 * docs/06 §4, for a new student the server refused (two PCs gave the same admission number
 * offline): an Admin gives another number and sends it again, with the same ids. The work
 * that was held back because it needed this student goes again too.
 */
export async function sendStudentAgain(
  db: LocalDb,
  queueId: string,
  admissionNo: string | null,
  saver: Saver,
  now: Date,
): Promise<string> {
  const [row] = await db.all(`SELECT action, status, resolved, payload FROM _queue WHERE id = ?`, [
    queueId,
  ]);
  if (row?.action !== 'student.add' || row.status !== 'refused' || row.resolved !== 0) {
    throw new SaveRefused(
      'not_refused',
      'Only a new student the server refused can be sent again.',
    );
  }
  const payload = addStudentPayload.parse(JSON.parse(text(row.payload)));
  let details = payload.details;
  if (admissionNo !== null) {
    const parsed = studentDetails.safeParse({ ...details, admissionNo });
    if (!parsed.success) throw problemsOf(parsed.error.issues);
    await checkAdmissionNo(db, parsed.data.admissionNo, payload.studentId, parsed.data, now);
    details = parsed.data;
  }
  const resent = { ...payload, details };
  const queued = queueEntry({
    action: 'student.add',
    payload: resent,
    saver,
    madeAt: now,
    creates: [payload.studentId, payload.guardianId, payload.studentGuardianId],
    uses: [],
  });
  const held = await db.all(
    `SELECT id, action, author_id, made_at, payload, creates, uses FROM _queue
      WHERE status = 'refused' AND resolved = 0 AND reason = ? ORDER BY seq`,
    [HELD_BACK],
  );
  const dependents = held.filter((entry) =>
    (JSON.parse(text(entry.uses)) as string[]).includes(payload.studentId),
  );
  await db.batch([
    {
      sql: `UPDATE students SET admission_no = ? WHERE id = ?`,
      params: [details.admissionNo, payload.studentId],
    },
    { sql: `UPDATE _queue SET resolved = 1 WHERE id = ?`, params: [queueId] },
    queued.statement,
    ...dependents.flatMap((entry) => [
      { sql: `UPDATE _queue SET resolved = 1 WHERE id = ?`, params: [text(entry.id)] },
      {
        sql: `INSERT INTO _queue (id, action, author_id, made_at, payload, creates, uses)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        params: [
          newId(),
          text(entry.action),
          text(entry.author_id),
          text(entry.made_at),
          text(entry.payload),
          text(entry.creates),
          text(entry.uses),
        ],
      },
    ]),
  ]);
  return queued.id;
}

/**
 * A refused edit has already been undone on this PC (undoRefusedEdit). An Admin marks it as
 * seen so it leaves Needs attention; the change can be made again in Edit details.
 */
export async function acknowledgeRefusedEdit(db: LocalDb, queueId: string): Promise<void> {
  const [row] = await db.all(`SELECT action, status, resolved FROM _queue WHERE id = ?`, [queueId]);
  // A refused edit, money record, bill change, write-off request, payroll or stock change:
  // each was already undone.
  // A refused export log changed nothing here.
  const undone =
    row?.action === 'student.edit' ||
    MONEY_ACTIONS.has(String(row?.action)) ||
    BILL_ACTIONS.has(String(row?.action)) ||
    DEBT_ACTIONS.has(String(row?.action)) ||
    LOG_ACTIONS.has(String(row?.action)) ||
    PAYROLL_ACTIONS.has(String(row?.action)) ||
    STOCK_ACTIONS.has(String(row?.action)) ||
    TERM_ACTIONS.has(String(row?.action));
  if (!undone || row?.status !== 'refused' || row.resolved !== 0) {
    throw new SaveRefused('not_refused', 'Only an edit the server refused can be marked as seen.');
  }
  await db.batch([{ sql: `UPDATE _queue SET resolved = 1 WHERE id = ?`, params: [queueId] }]);
}

/** The engine's words for work held back because something it needs was refused. */
export const HELD_BACK = 'This depends on an item the server did not accept.';
