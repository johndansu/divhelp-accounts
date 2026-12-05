import {
  debtorFigures,
  debtSummary,
  writeOff,
  type EntryType,
  type LedgerEntry,
} from '@divhelp/accounting';
import { newId, parseNaira, requestWriteOffPayload } from '@divhelp/shared';
export { DEBT_ACTIONS } from './actions.js';
import { wholeNumber, type LocalDb, type SqlValue, type Statement } from './db.js';
import { queueEntry, SaveRefused, type Saver } from './payments.js';
import { insertRow, readMeta, utcText } from './schema.js';
import { className, fullName } from './students.js';

// docs/04 A5 Debtors, from this PC's copy, so it works with no internet. The figures come
// from packages/accounting: amount owed is the ledger's sum, arrears follow the allocation.

const text = (value: SqlValue | undefined): string => (value == null ? '' : String(value));
const nullable = (value: SqlValue | undefined): string | null =>
  value == null || value === '' ? null : String(value);

export interface Debtor {
  readonly studentId: string;
  readonly name: string;
  readonly admissionNo: string;
  readonly classId: string | null;
  readonly className: string;
  /** Withdrawn or graduated: shown as "Left school" (rules §9). */
  readonly left: boolean;
  readonly owedKobo: bigint;
  /** The part of what is owed from terms before the current one. */
  readonly arrearsKobo: bigint;
  readonly lastPaymentOn: string | null;
  readonly guardianPhone: string | null;
  /** A write-off request for this student waits for the Proprietor. */
  readonly writeOffWaiting: boolean;
}

/** Everyone who owes, highest first. */
export async function debtorList(db: LocalDb): Promise<Debtor[]> {
  const students = await db.all(
    `SELECT s.id, s.first_name, s.middle_name, s.last_name, s.admission_no, s.status, s.class_id,
            c.name AS class_name, c.arm,
            (SELECT g.phone FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
              WHERE sg.student_id = s.id ORDER BY sg.is_primary DESC, sg.created_at LIMIT 1) AS phone,
            (SELECT max(e.posted_on) FROM ledger_entries e
              WHERE e.student_id = s.id AND e.entry_type = 'payment'
                AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = e.id)
            ) AS last_payment,
            EXISTS (SELECT 1 FROM approvals a WHERE a.kind = 'write_off' AND a.status = 'pending'
                     AND a.entity_id = s.id) AS waiting
       FROM students s LEFT JOIN classes c ON c.id = s.class_id
      WHERE s.balance_kobo > 0`,
  );
  if (students.length === 0) return [];
  const entryRows = await db.all(
    `SELECT id, student_id, term_id, entry_type, amount_kobo, posted_on, fee_item_id,
            reverses_entry_id
       FROM ledger_entries
      WHERE student_id IN (SELECT id FROM students WHERE balance_kobo > 0)`,
  );
  const entriesOf = new Map<string, LedgerEntry[]>();
  for (const row of entryRows) {
    const list = entriesOf.get(String(row.student_id)) ?? [];
    list.push({
      id: String(row.id),
      termId: text(row.term_id),
      entryType: text(row.entry_type) as EntryType,
      amountKobo: wholeNumber(row.amount_kobo ?? 0),
      postedOn: text(row.posted_on),
      feeItemId: nullable(row.fee_item_id),
      reversesEntryId: nullable(row.reverses_entry_id),
    });
    entriesOf.set(String(row.student_id), list);
  }
  const terms = await db.all(`SELECT id, status FROM terms ORDER BY starts_on, id`);
  const termRank = new Map(terms.map((row, index) => [String(row.id), index]));
  const currentTermId = terms.find((row) => row.status === 'open')?.id;
  const priorities = await db.all(`SELECT id, priority FROM fee_items`);
  const feeItemPriority = new Map(
    priorities.map((row) => [String(row.id), Number(row.priority ?? Number.MAX_SAFE_INTEGER)]),
  );

  const debtors = students.flatMap((row): Debtor[] => {
    const figures = debtorFigures({
      entries: entriesOf.get(String(row.id)) ?? [],
      termRank,
      feeItemPriority,
      currentTermId: currentTermId == null ? null : String(currentTermId),
    });
    // The cached balance picks who to look at; the ledger decides.
    if (figures.owedKobo <= 0n) return [];
    return [
      {
        studentId: String(row.id),
        name: fullName(row),
        admissionNo: text(row.admission_no),
        classId: nullable(row.class_id),
        className: row.class_name == null ? '' : className(row.class_name, row.arm),
        left: text(row.status) !== 'active',
        owedKobo: figures.owedKobo,
        arrearsKobo: figures.arrearsKobo,
        lastPaymentOn: nullable(row.last_payment),
        guardianPhone: nullable(row.phone),
        writeOffWaiting: Number(row.waiting ?? 0) === 1,
      },
    ];
  });
  return sortDebtors(debtors, DEFAULT_SORT);
}

// ── Filters, kept in the address so a list can be bookmarked ─────────────────

export interface DebtorFilters {
  readonly classId: string | null;
  /** Owes at least this much. */
  readonly minKobo: bigint | null;
  /** "Owes from earlier terms". */
  readonly arrearsOnly: boolean;
  /** "Left school". */
  readonly leftOnly: boolean;
}

export const NO_FILTERS: DebtorFilters = {
  classId: null,
  minKobo: null,
  arrearsOnly: false,
  leftOnly: false,
};

/** Every filter applies at once. */
export function filterDebtors(rows: readonly Debtor[], filters: DebtorFilters): Debtor[] {
  return rows.filter(
    (row) =>
      (filters.classId === null || row.classId === filters.classId) &&
      (filters.minKobo === null || row.owedKobo >= filters.minKobo) &&
      (!filters.arrearsOnly || row.arrearsKobo > 0n) &&
      (!filters.leftOnly || row.left),
  );
}

/** ?class=…&min=50000&arrears=1&left=1. A minimum that is not an amount is ignored. */
export function readFilters(params: URLSearchParams): DebtorFilters {
  let minKobo: bigint | null = null;
  const min = params.get('min');
  if (min !== null && min.trim() !== '') {
    try {
      minKobo = parseNaira(min);
    } catch {
      minKobo = null;
    }
  }
  return {
    classId: params.get('class') || null,
    minKobo,
    arrearsOnly: params.get('arrears') === '1',
    leftOnly: params.get('left') === '1',
  };
}

export function writeFilters(filters: DebtorFilters, sort: DebtorSort): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.classId !== null) params.set('class', filters.classId);
  if (filters.minKobo !== null) {
    const naira = filters.minKobo / 100n;
    const kobo = filters.minKobo % 100n;
    params.set(
      'min',
      kobo === 0n ? naira.toString() : `${naira}.${kobo.toString().padStart(2, '0')}`,
    );
  }
  if (filters.arrearsOnly) params.set('arrears', '1');
  if (filters.leftOnly) params.set('left', '1');
  if (sort.key !== DEFAULT_SORT.key || sort.direction !== DEFAULT_SORT.direction) {
    params.set('sort', `${sort.key}-${sort.direction}`);
  }
  return params;
}

// ── Sorting: amount owed, highest first, unless a column is chosen ───────────

export const SORT_KEYS = ['name', 'class', 'owed', 'arrears', 'lastPayment', 'phone'] as const;
export type DebtorSortKey = (typeof SORT_KEYS)[number];
export interface DebtorSort {
  readonly key: DebtorSortKey;
  readonly direction: 'asc' | 'desc';
}
export const DEFAULT_SORT: DebtorSort = { key: 'owed', direction: 'desc' };

export function readSort(params: URLSearchParams): DebtorSort {
  const [key, direction] = (params.get('sort') ?? '').split('-');
  return (SORT_KEYS as readonly string[]).includes(key ?? '') &&
    (direction === 'asc' || direction === 'desc')
    ? { key: key as DebtorSortKey, direction }
    : DEFAULT_SORT;
}

const compareText = (a: string | null, b: string | null) =>
  // Blanks go last, whichever way the column is sorted.
  a === b ? 0 : a === null ? 1 : b === null ? -1 : a.localeCompare(b, 'en-NG', { numeric: true });
const compareKobo = (a: bigint, b: bigint) => (a === b ? 0 : a < b ? -1 : 1);

export function sortDebtors(rows: readonly Debtor[], sort: DebtorSort): Debtor[] {
  const sign = sort.direction === 'asc' ? 1 : -1;
  const by = (a: Debtor, b: Debtor): number => {
    switch (sort.key) {
      case 'name':
        return sign * compareText(a.name, b.name);
      case 'class':
        return sign * compareText(a.className || null, b.className || null);
      case 'owed':
        return sign * compareKobo(a.owedKobo, b.owedKobo);
      case 'arrears':
        return sign * compareKobo(a.arrearsKobo, b.arrearsKobo);
      case 'lastPayment':
        if (a.lastPaymentOn === null || b.lastPaymentOn === null) {
          return compareText(a.lastPaymentOn, b.lastPaymentOn);
        }
        return sign * compareText(a.lastPaymentOn, b.lastPaymentOn);
      case 'phone':
        if (a.guardianPhone === null || b.guardianPhone === null) {
          return compareText(a.guardianPhone, b.guardianPhone);
        }
        return sign * compareText(a.guardianPhone, b.guardianPhone);
    }
  };
  // Ties keep a fixed order, so the printed list matches the screen.
  return [...rows].sort((a, b) => by(a, b) || compareText(a.admissionNo, b.admissionNo));
}

/** docs/04 A5 totals: how many owe and the total owed (rules §15 "Total owed"). */
export function debtorTotals(rows: readonly Debtor[]): { count: number; totalKobo: bigint } {
  const summary = debtSummary(rows.map((row) => row.owedKobo));
  return { count: summary.owingCount, totalKobo: summary.totalOwedKobo };
}

// ── Request write-off (rules §9; John, 5 Dec 2026: offline, any amount up to the debt) ──

export async function requestWriteOff(
  db: LocalDb,
  input: { studentId: string; amountKobo: bigint; reason: string },
  saver: Saver,
  now: Date,
): Promise<{ queueId: string; approvalId: string }> {
  if ((await readMeta(db, 'ready')) !== '1') {
    throw new SaveRefused(
      'not_ready',
      'This PC is still getting its first copy of the records. Connect to the internet.',
    );
  }
  const [student] = await db.all(`SELECT * FROM students WHERE id = ?`, [input.studentId]);
  if (student === undefined) throw new SaveRefused('no_student', 'This student is not on this PC.');
  if (text(student.status) === 'active') {
    throw new SaveRefused(
      'not_left',
      'Only the debt of a student who has left school can be written off.',
    );
  }
  const [waiting] = await db.all(
    `SELECT id FROM approvals WHERE kind = 'write_off' AND status = 'pending' AND entity_id = ?`,
    [input.studentId],
  );
  if (waiting !== undefined) {
    throw new SaveRefused('waiting', 'A write-off for this student already waits for approval.');
  }
  const [term] = await db.all(`SELECT id FROM terms WHERE status = 'open' LIMIT 1`);
  if (term === undefined) throw new SaveRefused('no_term', 'No term is open. Ask an Admin.');
  const [owed] = await db.all(
    `SELECT coalesce(sum(amount_kobo), 0) AS owed FROM ledger_entries WHERE student_id = ?`,
    [input.studentId],
  );
  const checked = writeOff({
    balanceKobo: wholeNumber(owed?.owed ?? 0),
    amountKobo: input.amountKobo,
    postedOn: lagosDay(now),
    termId: String(term.id),
  });
  if (!checked.ok) throw new SaveRefused(checked.refusal.code, checked.refusal.message);

  const approvalId = newId();
  const payload = requestWriteOffPayload.parse({
    approvalId,
    studentId: input.studentId,
    amountKobo: input.amountKobo.toString(),
    reason: input.reason,
  });
  const queued = queueEntry({
    action: 'write_off.request',
    payload,
    saver,
    madeAt: now,
    creates: [approvalId],
    uses: [input.studentId],
  });
  // The request shows on this PC at once; nothing changes the balance until it is approved.
  const request = insertRow('approvals', {
    id: approvalId,
    created_at: utcText(now),
    updated_at: utcText(now),
    created_by: saver.userId,
    device_id: saver.deviceId,
    version: 1,
    kind: 'write_off',
    entity_type: 'students',
    entity_id: input.studentId,
    requested_by: saver.userId,
    requested_at: utcText(now),
    status: 'pending',
    payload: JSON.stringify({
      action: 'debt.write_off',
      amountKobo: payload.amountKobo,
      reason: payload.reason,
      studentName: fullName(student),
    }),
  });
  await db.batch([queued.statement, request]);
  return { queueId: queued.id, approvalId };
}

/** docs/06 §4: a write-off request the server refused is taken off this PC. */
export function undoRefusedWriteOff(payloadText: string): Statement[] {
  const payload = JSON.parse(payloadText) as { approvalId?: string };
  return payload.approvalId === undefined
    ? []
    : [
        {
          sql: `DELETE FROM approvals WHERE id = ? AND status = 'pending'`,
          params: [payload.approvalId],
        },
      ];
}

/** The business day in Lagos, as the server posts it. */
const lagosDay = (now: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(now);
