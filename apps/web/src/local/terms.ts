import { planFingerprint, planTermStart, PlanRefused, type TermPlan } from '@divhelp/reports';
import { newId, startTermPayload, type StartTermPayload } from '@divhelp/shared';
import type { LocalDb, Statement } from './db.js';
import { queueEntry, SaveRefused, type Saver } from './payments.js';
import { localReportSource } from './reports.js';
import { insertRow, rebuildBalances, utcText } from './schema.js';

// Start new term on an Admin's office PC with no internet (John, 7 Dec 2026; docs/06 §3).
// The PC works the plan out with the same code the server uses (packages/reports term-plan),
// shows the Admin the same review, and on confirm opens the term here at once: every bill,
// every move up and every new College number. The server works it out again when the PC
// syncs; if it says no, or that its own bills differ, this PC takes its start back and shows
// the server's.

/** The plan as this PC works it out now, or the reason there is none, in words. */
export async function planOnPc(db: LocalDb, termId: string): Promise<TermPlan> {
  try {
    return await planTermStart(localReportSource(db), termId);
  } catch (error) {
    if (error instanceof PlanRefused) throw new SaveRefused('cannot_start', error.message);
    throw error;
  }
}

const stamp = (saver: Saver, madeAt: Date) => ({
  created_at: utcText(madeAt),
  updated_at: utcText(madeAt),
  created_by: saver.userId,
  device_id: saver.deviceId,
  version: 1,
});

/**
 * Rules §9 steps 3 to 5 on this PC. `reviewed` is what the Admin saw: if anything changed
 * since (a sync came in), nothing is saved and they review again.
 */
export async function startTermOnPc(
  db: LocalDb,
  termId: string,
  reviewed: { readonly expectedTotalKobo: string; readonly billCount: number },
  saver: Saver,
  now: Date,
): Promise<{ queueId: string; plan: TermPlan }> {
  const plan = await planOnPc(db, termId);
  if (
    plan.expectedTotalKobo.toString() !== reviewed.expectedTotalKobo ||
    plan.billCount !== reviewed.billCount
  ) {
    throw new SaveRefused(
      'figures_changed',
      'The figures changed since you reviewed them. Review them again, then confirm.',
    );
  }
  if (plan.classesWithoutFees.length > 0) {
    throw new SaveRefused(
      'no_fees',
      `Set fee amounts for ${plan.classesWithoutFees.join(', ')} first. That needs internet.`,
    );
  }

  const moved = new Set([
    ...plan.promotions.map((move) => move.studentId),
    ...plan.newNumbers.map((item) => item.studentId),
  ]);
  const ids = [...moved];
  const beforeRows =
    ids.length === 0
      ? []
      : await db.all(
          `SELECT id, class_id, status, admission_no, left_on FROM students
            WHERE id IN (${ids.map(() => '?').join(', ')})`,
          ids,
        );
  const payload: StartTermPayload = startTermPayload.parse({
    termId,
    closesTermId: plan.closes?.id ?? null,
    fingerprint: planFingerprint(plan),
    expectedTotalKobo: plan.expectedTotalKobo.toString(),
    billCount: plan.billCount,
    bills: plan.bills.map((bill) => ({
      studentId: bill.studentId,
      billId: newId(),
      classHistoryId: newId(),
      lines: bill.lines.map(() => [newId(), newId()]),
    })),
    newNumbers: plan.newNumbers.map((item) => ({
      studentId: item.studentId,
      to: item.to,
      previousId: newId(),
    })),
    carried: plan.carried.map(() => newId()),
    before: beforeRows.map((row) => ({
      studentId: String(row.id),
      classId: String(row.class_id),
      status: String(row.status),
      admissionNo: String(row.admission_no),
      leftOn: row.left_on == null ? null : String(row.left_on).slice(0, 10),
    })),
  });

  const who = stamp(saver, now);
  const statements: Statement[] = [];
  const leftOn = plan.closes?.endsOn ?? plan.term.startsOn;
  for (const move of plan.promotions) {
    statements.push(
      move.graduates
        ? {
            sql: `UPDATE students SET status = 'graduated', left_on = ? WHERE id = ?`,
            params: [leftOn, move.studentId],
          }
        : {
            sql: `UPDATE students SET class_id = ? WHERE id = ?`,
            params: [move.toClassId, move.studentId],
          },
    );
  }
  plan.newNumbers.forEach((item, index) => {
    const chosen = payload.newNumbers[index]!;
    statements.push(
      {
        sql: `UPDATE students SET admission_no = ? WHERE id = ?`,
        params: [item.to, item.studentId],
      },
      insertRow('previous_admission_numbers', {
        id: chosen.previousId,
        ...who,
        student_id: item.studentId,
        admission_no: item.from,
        replaced_on: plan.term.startsOn,
        term_id: termId,
      }),
    );
  });
  plan.carried.forEach((signUp, index) => {
    statements.push(
      insertRow('student_optional_items', {
        id: payload.carried[index]!,
        ...who,
        student_id: signUp.studentId,
        fee_item_id: signUp.feeItemId,
        term_id: termId,
      }),
    );
  });
  plan.bills.forEach((bill, index) => {
    const chosen = payload.bills[index]!;
    statements.push(
      insertRow('bills', {
        id: chosen.billId,
        ...who,
        student_id: bill.studentId,
        term_id: termId,
        class_id: bill.classId,
        brought_forward_kobo: bill.bill.broughtForwardKobo,
        net_kobo: bill.bill.netKobo,
        generated_at: utcText(now),
        bill_no: bill.billNo,
      }),
      insertRow('student_class_history', {
        id: chosen.classHistoryId,
        ...who,
        student_id: bill.studentId,
        class_id: bill.classId,
        term_id: termId,
      }),
    );
    bill.lines.forEach((line, at) => {
      const [lineId, ledgerEntryId] = chosen.lines[at]!;
      statements.push(
        insertRow('ledger_entries', {
          id: ledgerEntryId,
          ...who,
          student_id: bill.studentId,
          term_id: termId,
          entry_type: line.lineKind,
          amount_kobo: line.lineKind === 'charge' ? line.amountKobo : -line.amountKobo,
          posted_on: plan.term.startsOn,
          fee_item_id: line.feeItemId,
          source_type: 'bill_line',
          source_id: lineId,
        }),
        insertRow('bill_lines', {
          id: lineId,
          ...who,
          bill_id: chosen.billId,
          fee_item_id: line.feeItemId,
          description: line.description,
          amount_kobo: line.amountKobo,
          line_kind: line.lineKind,
          discount_type_id: line.discountTypeId,
          ledger_entry_id: ledgerEntryId,
        }),
      );
    });
  });
  if (plan.closes !== null) {
    statements.push({
      sql: `UPDATE terms SET status = 'closed' WHERE id = ?`,
      params: [plan.closes.id],
    });
  }
  statements.push(
    { sql: `UPDATE terms SET status = 'open' WHERE id = ?`, params: [termId] },
    { sql: `UPDATE school_settings SET current_term_id = ?`, params: [termId] },
    rebuildBalances(plan.bills.map((bill) => bill.studentId)),
  );
  const queued = queueEntry({
    action: 'term.start',
    payload,
    saver,
    madeAt: now,
    creates: [
      ...payload.bills.flatMap((bill) => [
        bill.billId,
        bill.classHistoryId,
        ...bill.lines.flatMap((pair) => pair),
      ]),
      ...payload.newNumbers.map((item) => item.previousId),
      ...payload.carried,
    ],
    uses: [],
  });
  await db.batch([...statements, queued.statement]);
  return { queueId: queued.id, plan };
}

/**
 * docs/06 §4: the server refused this PC's start (the term was already started elsewhere) or
 * started it with its own, different bills. Everything this PC made is taken back and each
 * student put back as they were; the next download brings the term as the server has it.
 */
export function undoTermStart(payloadText: string): Statement[] {
  const parsed = startTermPayload.safeParse(JSON.parse(payloadText));
  if (!parsed.success) return [];
  const payload = parsed.data;
  const remove = (table: string, ids: readonly string[]): Statement[] =>
    ids.length === 0
      ? []
      : [
          {
            sql: `DELETE FROM ${table} WHERE id IN (${ids.map(() => '?').join(', ')})`,
            params: [...ids],
          },
        ];
  const lineIds = payload.bills.flatMap((bill) => bill.lines.map(([lineId]) => lineId));
  const entryIds = payload.bills.flatMap((bill) => bill.lines.map(([, entryId]) => entryId));
  return [
    ...remove('bill_lines', lineIds),
    ...remove('ledger_entries', entryIds),
    ...remove(
      'bills',
      payload.bills.map((bill) => bill.billId),
    ),
    ...remove(
      'student_class_history',
      payload.bills.map((bill) => bill.classHistoryId),
    ),
    ...remove(
      'previous_admission_numbers',
      payload.newNumbers.map((item) => item.previousId),
    ),
    ...remove('student_optional_items', payload.carried),
    ...payload.before.map((student) => ({
      sql: `UPDATE students SET class_id = ?, status = ?, admission_no = ?, left_on = ? WHERE id = ?`,
      params: [
        student.classId,
        student.status,
        student.admissionNo,
        student.leftOn,
        student.studentId,
      ],
    })),
    {
      sql: `UPDATE terms SET status = 'planned' WHERE id = ? AND status = 'open'`,
      params: [payload.termId],
    },
    ...(payload.closesTermId === null
      ? []
      : [
          {
            sql: `UPDATE terms SET status = 'open' WHERE id = ?`,
            params: [payload.closesTermId],
          },
        ]),
    {
      sql: `UPDATE school_settings SET current_term_id = ?`,
      params: [payload.closesTermId],
    },
    rebuildBalances(payload.bills.map((bill) => bill.studentId)),
  ];
}

/** Sessions and terms from this PC's copy, for the setup page when the server is out of reach. */
export async function localTermsSetup(db: LocalDb): Promise<{
  sessions: { id: string; name: string; startsOn: string; endsOn: string }[];
  terms: {
    id: string;
    sessionId: string;
    sessionName: string;
    name: 'first' | 'second' | 'third';
    startsOn: string;
    endsOn: string;
    status: 'planned' | 'open' | 'closed';
    bills: number;
  }[];
}> {
  const sessions = await db.all(
    `SELECT id, name, starts_on, ends_on FROM academic_sessions ORDER BY starts_on`,
  );
  const terms = await db.all(
    `SELECT t.id, t.session_id, s.name AS session_name, t.name, t.starts_on, t.ends_on, t.status,
            (SELECT count(*) FROM bills b WHERE b.term_id = t.id) AS bills
       FROM terms t JOIN academic_sessions s ON s.id = t.session_id
      ORDER BY t.starts_on`,
  );
  const day = (value: unknown) => String(value ?? '').slice(0, 10);
  return {
    sessions: sessions.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      startsOn: day(row.starts_on),
      endsOn: day(row.ends_on),
    })),
    terms: terms.map((row) => ({
      id: String(row.id),
      sessionId: String(row.session_id),
      sessionName: String(row.session_name),
      name: String(row.name) as 'first' | 'second' | 'third',
      startsOn: day(row.starts_on),
      endsOn: day(row.ends_on),
      status: String(row.status) as 'planned' | 'open' | 'closed',
      bills: Number(row.bills),
    })),
  };
}

/** The classes with fee amounts for the term, on this PC's copy. */
export async function localFeeClasses(db: LocalDb, termId: string): Promise<{ classId: string }[]> {
  const rows = await db.all(`SELECT DISTINCT class_id FROM fee_schedules WHERE term_id = ?`, [
    termId,
  ]);
  return rows.map((row) => ({ classId: String(row.class_id) }));
}
