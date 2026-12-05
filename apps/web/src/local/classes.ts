import { sumKobo } from '@divhelp/accounting';
import { wholeNumber, type LocalDb, type SqlValue } from './db.js';
import { className, fullName, termLabel } from './students.js';

// docs/04 A4: one class, its students' bills and the class totals, from this PC's copy.

const text = (value: SqlValue | undefined): string => (value == null ? '' : String(value));
const kobo = (value: SqlValue | undefined): bigint => wholeNumber(value ?? 0);

export interface ClassSummary {
  readonly id: string;
  readonly name: string;
  readonly students: number;
}

/** Classes in use, in school order, with how many active students each has. */
export async function classList(db: LocalDb): Promise<ClassSummary[]> {
  const rows = await db.all(
    `SELECT c.id, c.name, c.arm,
            (SELECT count(*) FROM students s WHERE s.class_id = c.id AND s.status = 'active') AS n
       FROM classes c WHERE c.is_active = 1 ORDER BY c.level_order, c.arm, c.name`,
  );
  return rows.map((row) => ({
    id: String(row.id),
    name: className(row.name, row.arm),
    students: Number(row.n ?? 0),
  }));
}

export interface ClassRow {
  readonly studentId: string;
  readonly name: string;
  readonly admissionNo: string;
  readonly left: boolean;
  /** This term's bill total, or null when the student has no bill yet. */
  readonly billKobo: bigint | null;
  /** Paid towards anything this term: payments posted in the term, less any reversed. */
  readonly paidKobo: bigint;
  readonly balanceKobo: bigint;
}

export interface ClassView {
  readonly id: string;
  readonly name: string;
  readonly termLabel: string | null;
  readonly rows: readonly ClassRow[];
  readonly totals: {
    readonly billKobo: bigint;
    readonly paidKobo: bigint;
    readonly balanceKobo: bigint;
  };
}

/**
 * The class's active students, and anyone billed in this class this term who has since
 * left, each with their bill, what they paid this term and their balance.
 */
export async function classView(db: LocalDb, classId: string): Promise<ClassView | null> {
  const [klass] = await db.all(`SELECT id, name, arm FROM classes WHERE id = ?`, [classId]);
  if (klass === undefined) return null;
  const [term] = await db.all(`SELECT id FROM terms WHERE status = 'open' LIMIT 1`);
  const termId = term === undefined ? '' : String(term.id);
  const students = await db.all(
    `SELECT s.id, s.first_name, s.middle_name, s.last_name, s.admission_no, s.status,
            s.balance_kobo, b.net_kobo AS bill_kobo, b.id AS bill_id
       FROM students s
       LEFT JOIN bills b ON b.student_id = s.id AND b.term_id = ?
      WHERE (s.class_id = ? AND s.status = 'active') OR b.class_id = ?
      ORDER BY s.last_name, s.first_name, s.admission_no`,
    [termId, classId, classId],
  );
  const payments = await db.all(
    `SELECT e.student_id, e.amount_kobo FROM ledger_entries e
      WHERE e.term_id = ?
        AND (e.entry_type = 'payment'
             OR (e.entry_type = 'reversal' AND e.reverses_entry_id IN
                 (SELECT id FROM ledger_entries WHERE entry_type = 'payment')))`,
    [termId],
  );
  const paidBy = new Map<string, bigint[]>();
  for (const row of payments) {
    const id = String(row.student_id);
    // A payment is a negative entry and its reversal a positive one: paid is the opposite.
    paidBy.set(id, [...(paidBy.get(id) ?? []), -kobo(row.amount_kobo)]);
  }
  const rows: ClassRow[] = students.map((row) => ({
    studentId: String(row.id),
    name: fullName(row),
    admissionNo: text(row.admission_no),
    left: text(row.status) !== 'active',
    billKobo: row.bill_id == null ? null : kobo(row.bill_kobo),
    paidKobo: sumKobo(paidBy.get(String(row.id)) ?? []),
    balanceKobo: kobo(row.balance_kobo),
  }));
  return {
    id: classId,
    name: className(klass.name, klass.arm),
    termLabel: term === undefined ? null : await termLabel(db, termId),
    rows,
    totals: {
      billKobo: sumKobo(rows.map((row) => row.billKobo ?? 0n)),
      paidKobo: sumKobo(rows.map((row) => row.paidKobo)),
      balanceKobo: sumKobo(rows.map((row) => row.balanceKobo)),
    },
  };
}
