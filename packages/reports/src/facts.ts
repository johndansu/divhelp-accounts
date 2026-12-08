import { addDays, type LedgerEntry } from '@divhelp/accounting';
import { big, text, textOrNull, type ReportSource } from './source.js';
import { className, termLabel } from './words.js';

export interface TermFact {
  readonly id: string;
  readonly label: string;
  readonly status: string;
  readonly startsOn: string;
  /** The last day this term's entries can be dated: the day before the next term starts. */
  readonly windowTo: string;
}

/** Every term, oldest first, with its label and its window of dates. */
export async function loadTerms(source: ReportSource): Promise<TermFact[]> {
  const rows = await source.all(
    `SELECT t.id, t.name, t.status, t.starts_on, s.name AS session_name
       FROM terms t JOIN academic_sessions s ON s.id = t.session_id
      ORDER BY t.starts_on, t.id`,
  );
  return rows.map((row, index) => {
    const next = rows[index + 1];
    return {
      id: text(row.id),
      label: termLabel(text(row.name), text(row.session_name)),
      status: text(row.status),
      startsOn: text(row.starts_on).slice(0, 10),
      windowTo: next === undefined ? '9999-12-31' : addDays(text(next.starts_on).slice(0, 10), -1),
    };
  });
}

/** The chosen term, else the open one, else the latest. */
export function pickTerm(terms: readonly TermFact[], termId: string | undefined): TermFact | null {
  return (
    terms.find((term) => term.id === termId) ??
    terms.find((term) => term.status === 'open') ??
    terms[terms.length - 1] ??
    null
  );
}

export async function namesById(
  source: ReportSource,
  table:
    | 'users'
    | 'money_accounts'
    | 'fee_items'
    | 'expense_categories'
    | 'income_categories'
    | 'asset_categories'
    | 'discount_types',
  column = table === 'users' ? 'full_name' : 'name',
): Promise<Map<string, string>> {
  const rows = await source.all(`SELECT id, ${column} AS label FROM ${table}`);
  return new Map(rows.map((row) => [text(row.id), text(row.label)]));
}

export interface StudentFact {
  readonly id: string;
  readonly name: string;
  readonly admissionNo: string;
  readonly classId: string;
  readonly className: string;
  readonly levelOrder: number;
  readonly guardian: string;
  readonly phone: string;
}

/** Every student with their class and main parent or guardian. */
export async function loadStudents(source: ReportSource): Promise<Map<string, StudentFact>> {
  const rows = await source.all(
    `SELECT s.id, s.first_name, s.middle_name, s.last_name, s.admission_no, s.class_id,
            c.name AS class_name, c.arm, c.level_order, g.full_name AS guardian, g.phone
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN student_guardians sg ON sg.student_id = s.id AND sg.is_primary = ?
       LEFT JOIN guardians g ON g.id = sg.guardian_id`,
    [true],
  );
  return new Map(
    rows.map((row) => [
      text(row.id),
      {
        id: text(row.id),
        name: [row.first_name, row.middle_name, row.last_name].map(text).filter(Boolean).join(' '),
        admissionNo: text(row.admission_no),
        classId: text(row.class_id),
        className: className(row.class_name, row.arm),
        levelOrder: Number(row.level_order ?? 0),
        guardian: text(row.guardian),
        phone: text(row.phone),
      },
    ]),
  );
}

export interface ClassFact {
  readonly id: string;
  readonly name: string;
  readonly levelOrder: number;
}

export async function loadClasses(source: ReportSource): Promise<ClassFact[]> {
  const rows = await source.all(`SELECT id, name, arm, level_order FROM classes`);
  return rows
    .map((row) => ({
      id: text(row.id),
      name: className(row.name, row.arm),
      levelOrder: Number(row.level_order ?? 0),
    }))
    .sort((a, b) => a.levelOrder - b.levelOrder || a.name.localeCompare(b.name));
}

export function toEntry(row: Readonly<Record<string, unknown>>): LedgerEntry {
  return {
    id: text(row.id),
    termId: text(row.term_id),
    entryType: text(row.entry_type) as LedgerEntry['entryType'],
    amountKobo: big(row.amount_kobo),
    postedOn: text(row.posted_on).slice(0, 10),
    feeItemId: textOrNull(row.fee_item_id),
    reversesEntryId: textOrNull(row.reverses_entry_id),
  };
}

export const ENTRY_COLUMNS =
  'id, student_id, term_id, entry_type, amount_kobo, posted_on, fee_item_id, reverses_entry_id, created_by, created_at';

/** Every student's ledger, grouped and in the order it was written. */
export async function ledgerByStudent(
  source: ReportSource,
  where = '',
  params: readonly unknown[] = [],
): Promise<Map<string, LedgerEntry[]>> {
  const rows = await source.all(
    `SELECT ${ENTRY_COLUMNS} FROM ledger_entries ${where} ORDER BY id`,
    params,
  );
  const grouped = new Map<string, LedgerEntry[]>();
  for (const row of rows) {
    const list = grouped.get(text(row.student_id)) ?? [];
    list.push(toEntry(row));
    grouped.set(text(row.student_id), list);
  }
  return grouped;
}

export async function feeItemPriority(source: ReportSource): Promise<Map<string, number>> {
  const rows = await source.all(`SELECT id, priority FROM fee_items`);
  return new Map(rows.map((row) => [text(row.id), Number(row.priority)]));
}
