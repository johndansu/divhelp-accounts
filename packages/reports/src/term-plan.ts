import {
  billInputFor,
  buildBill,
  carryOnSignUps,
  discountsForTerm,
  formatBillNo,
  postedLines,
  promoteStudents,
  studentsWithoutArm,
  type Bill,
  type BillSources,
  type FeeItemKind,
  type PostedLine,
  type SignUp,
  type Promotion,
  type TermName,
} from '@divhelp/accounting';
import { admissionNumbersFrom, admissionPrefixOf } from '@divhelp/shared';
import { big, flag, text, textOrNull, type ReportSource } from './source.js';
import { className, termLabel } from './words.js';

/**
 * Rules §9, "Start new term", worked out once for both places that start a term (John,
 * 7 Dec 2026): an Admin's office PC, offline, and the server, which works the same plan out
 * again from its own data when the PC's entry arrives (docs/06 §3). Reads through the same
 * small source as the reports; every figure comes from packages/accounting.
 */

export class PlanRefused extends Error {}

export interface PlannedTerm {
  readonly id: string;
  readonly name: TermName;
  readonly label: string;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly sessionStartsOn: string;
}

export interface PlannedBill {
  readonly studentId: string;
  readonly name: string;
  readonly admissionNo: string;
  readonly classId: string;
  readonly billNo: string;
  readonly bill: Bill;
  /** What is posted: each charge above ₦0, then each discount (rules §4). */
  readonly lines: readonly PostedLine[];
}

export interface TermPlan {
  readonly term: PlannedTerm;
  /** The open term this start closes, if any. */
  readonly closes: { readonly id: string; readonly label: string; readonly endsOn: string } | null;
  readonly promotions: readonly Promotion[];
  /** Pupils moving up into another school get its next numbers (John, 7 Dec 2026). */
  readonly newNumbers: readonly { studentId: string; from: string; to: string }[];
  readonly bills: readonly PlannedBill[];
  /** Sign-ups copied from the closing term (rules §4, John, 1 Jan 2027). */
  readonly carried: readonly SignUp[];
  /** Sign-ups that would carry on, but the new class has no amount for the item. */
  readonly notCarried: readonly (SignUp & {
    readonly name: string;
    readonly className: string;
    readonly itemName: string;
  })[];
  readonly existing: { readonly count: number; readonly totalKobo: bigint };
  readonly classesWithoutFees: readonly string[];
  readonly byClass: readonly {
    readonly classId: string;
    readonly className: string;
    readonly students: number;
    readonly totalKobo: bigint;
  }[];
  readonly expectedTotalKobo: bigint;
  readonly billCount: number;
}

const date = (value: unknown) => text(value).slice(0, 10);

function group<T, K>(rows: readonly T[], key: (row: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const row of rows) map.set(key(row), [...(map.get(key(row)) ?? []), row]);
  return map;
}

/** Rules §9 for a planned term, worked out against the data as it is now. */
export async function planTermStart(source: ReportSource, termId: string): Promise<TermPlan> {
  // Dates are read as text on both databases, so a date is never moved by a time zone.
  const termRows = await source.all(
    `SELECT t.id, t.name, t.status, CAST(t.starts_on AS TEXT) AS starts_on,
            CAST(t.ends_on AS TEXT) AS ends_on, s.name AS session_name,
            CAST(s.starts_on AS TEXT) AS session_starts_on
       FROM terms t JOIN academic_sessions s ON s.id = t.session_id
      ORDER BY t.starts_on, t.id`,
  );
  const row = termRows.find((item) => text(item.id) === termId);
  if (row === undefined) throw new PlanRefused('No such term.');
  if (text(row.status) !== 'planned') throw new PlanRefused('This term has already started.');
  const term: PlannedTerm = {
    id: termId,
    name: text(row.name) as TermName,
    label: termLabel(text(row.name), text(row.session_name)),
    startsOn: date(row.starts_on),
    endsOn: date(row.ends_on),
    sessionStartsOn: date(row.session_starts_on),
  };
  const termRank = new Map(termRows.map((item, index) => [text(item.id), index]));
  const open = termRows.find((item) => text(item.status) === 'open');
  const closes =
    open === undefined
      ? null
      : {
          id: text(open.id),
          label: termLabel(text(open.name), text(open.session_name)),
          endsOn: date(open.ends_on),
        };

  const [classRows, studentRows, billed] = await Promise.all([
    source.all(
      `SELECT id, name, arm, level_order, next_class_id, school_id, is_active FROM classes`,
    ),
    source.all(
      `SELECT id, class_id, status, first_name, last_name, admission_no FROM students
        WHERE status = 'active'`,
    ),
    source.all(`SELECT student_id, net_kobo, bill_no FROM bills WHERE term_id = ?`, [termId]),
  ]);
  const classes = classRows.map((item) => ({
    id: text(item.id),
    nextClassId: textOrNull(item.next_class_id),
    schoolId: text(item.school_id),
    name: className(item.name, item.arm),
    levelOrder: Number(item.level_order ?? 0),
    arm: text(item.arm),
    rawName: text(item.name),
    rawArm: textOrNull(item.arm),
    isActive: flag(item.is_active),
  }));
  const classOrder = new Map(
    [...classes]
      .sort((a, b) => a.levelOrder - b.levelOrder || a.arm.localeCompare(b.arm))
      .map((item, index) => [item.id, index]),
  );
  const nameOf = new Map(classes.map((item) => [item.id, item.name]));
  const active = studentRows.map((item) => ({
    id: text(item.id),
    classId: text(item.class_id),
    status: 'active' as const,
    name: `${text(item.first_name)} ${text(item.last_name)}`,
    admissionNo: text(item.admission_no),
  }));

  // Rules §9 (John, 9 Dec 2026): students in a class with no arm at a level that has arms
  // (the combined Year 10) are moved to an arm first, so no bill uses the wrong class.
  const unsorted = studentsWithoutArm(
    active,
    classes.map((item) => ({ ...item, name: item.rawName, arm: item.rawArm })),
  );
  if (unsorted.length > 0) {
    const total = unsorted.reduce((sum, item) => sum + item.students, 0);
    const where = unsorted.map((item) => nameOf.get(item.classId) as string).join(' and ');
    throw new PlanRefused(
      `${total} ${total === 1 ? 'student' : 'students'} in ${where} ${total === 1 ? 'has' : 'have'} no arm yet. Move them to an arm in Setup, Classes, then start the term.`,
    );
  }

  // Rules §9 step 3: only at the start of First Term.
  let promotions: Promotion[] = [];
  if (term.name === 'first') {
    try {
      promotions = promoteStudents(active, classes);
    } catch (error) {
      if (error instanceof RangeError) throw new PlanRefused(error.message);
      throw error;
    }
  }
  const moveOf = new Map(promotions.map((move) => [move.studentId, move]));
  const newNumbers = await numbersFor(source, term, promotions, active, classes);
  const numberOf = new Map(newNumbers.map((item) => [item.studentId, item.to]));

  const hasBill = new Set(billed.map((item) => text(item.student_id)));
  const pupils = active
    .filter((student) => moveOf.get(student.id)?.graduates !== true && !hasBill.has(student.id))
    .map((student) => ({
      studentId: student.id,
      name: student.name,
      admissionNo: numberOf.get(student.id) ?? student.admissionNo,
      classId: moveOf.get(student.id)?.toClassId ?? student.classId,
    }))
    .sort(
      (a, b) =>
        (classOrder.get(a.classId) ?? 0) - (classOrder.get(b.classId) ?? 0) ||
        a.admissionNo.localeCompare(b.admissionNo),
    );

  const signUps = await carriedSignUps(source, termId, closes?.id ?? null, pupils);
  const sources = await sourcesFor(source, termId, termRank, pupils, signUps.carried);
  let sequence =
    billed.reduce((high, item) => {
      const match = /(\d+)$/.exec(text(item.bill_no));
      return Math.max(high, match === null ? 0 : Number(match[1]));
    }, 0) + 1;
  const sessionYear = Number(term.sessionStartsOn.slice(0, 4));
  const bills: PlannedBill[] = pupils.map((pupil) => {
    const bill = buildBill(billInputFor(sources.get(pupil.studentId) as BillSources));
    const billNo = formatBillNo(sessionYear, term.name, sequence);
    sequence += 1;
    return { ...pupil, billNo, bill, lines: postedLines(bill.charges, bill.discounts) };
  });

  const byClass = new Map<string, { students: number; totalKobo: bigint }>();
  for (const item of bills) {
    const sum = byClass.get(item.classId) ?? { students: 0, totalKobo: 0n };
    byClass.set(item.classId, {
      students: sum.students + 1,
      totalKobo: sum.totalKobo + item.bill.netKobo,
    });
  }
  const classesWithoutFees = [...byClass.keys()]
    .filter(
      (classId) =>
        (sources.get(bills.find((item) => item.classId === classId)!.studentId)?.schedule.length ??
          0) === 0,
    )
    .map((classId) => nameOf.get(classId) ?? classId);
  const existingTotal = billed.reduce((sum, item) => sum + big(item.net_kobo), 0n);
  const newTotal = bills.reduce((sum, item) => sum + item.bill.netKobo, 0n);
  return {
    term,
    closes,
    promotions,
    newNumbers,
    bills,
    carried: signUps.carried,
    notCarried: signUps.notCarried.map((item) => {
      const pupil = pupils.find((one) => one.studentId === item.studentId)!;
      return {
        ...item,
        name: pupil.name,
        className: nameOf.get(pupil.classId) ?? pupil.classId,
        itemName: signUps.itemNames.get(item.feeItemId) ?? item.feeItemId,
      };
    }),
    existing: { count: billed.length, totalKobo: existingTotal },
    classesWithoutFees,
    byClass: [...byClass]
      .sort(([a], [b]) => (classOrder.get(a) ?? 0) - (classOrder.get(b) ?? 0))
      .map(([classId, sum]) => ({ classId, className: nameOf.get(classId) ?? classId, ...sum })),
    expectedTotalKobo: existingTotal + newTotal,
    billCount: billed.length + bills.length,
  };
}

/**
 * John, 7 Dec 2026: pupils moving up into another school (Grade 6 to JSS 1) get that school's
 * next numbers, in the year they join it, oldest number first. Numbers students had before
 * count too, so none is given twice.
 */
async function numbersFor(
  source: ReportSource,
  term: PlannedTerm,
  promotions: readonly Promotion[],
  active: readonly { id: string; admissionNo: string }[],
  classes: readonly { id: string; schoolId: string }[],
): Promise<{ studentId: string; from: string; to: string }[]> {
  const schoolOf = new Map(classes.map((item) => [item.id, item.schoolId]));
  const numberOf = new Map(active.map((student) => [student.id, student.admissionNo]));
  const movers = new Map<string, { studentId: string; from: string }[]>();
  for (const move of promotions) {
    if (move.toClassId === null) continue;
    const to = schoolOf.get(move.toClassId);
    if (to === undefined || to === schoolOf.get(move.fromClassId)) continue;
    const prefix = admissionPrefixOf(to);
    if (prefix === null) continue;
    const from = numberOf.get(move.studentId) as string;
    if (from.startsWith(`${prefix}/`)) continue;
    movers.set(prefix, [...(movers.get(prefix) ?? []), { studentId: move.studentId, from }]);
  }
  if (movers.size === 0) return [];
  const rows = await source.all(
    `SELECT admission_no FROM students UNION ALL SELECT admission_no FROM previous_admission_numbers`,
  );
  const existing = rows.map((item) => text(item.admission_no));
  const year = Number.parseInt(term.startsOn.slice(0, 4), 10);
  return [...movers].flatMap(([prefix, pupils]) => {
    const ordered = [...pupils].sort((a, b) => a.from.localeCompare(b.from));
    const numbers = admissionNumbersFrom(existing, prefix, year, ordered.length);
    return ordered.map((pupil, index) => ({ ...pupil, to: numbers[index] as string }));
  });
}

/**
 * Rules §4 and §9 step 4: the closing term's sign-ups that go on to the new term. Read in the
 * order they were made, so the PC and the server list them the same way.
 */
async function carriedSignUps(
  source: ReportSource,
  termId: string,
  closingTermId: string | null,
  pupils: readonly { studentId: string; classId: string }[],
) {
  if (closingTermId === null || pupils.length === 0) {
    return { carried: [], notCarried: [], itemNames: new Map<string, string>() };
  }
  const [items, schedule, closing, already] = await Promise.all([
    source.all(`SELECT id, name, kind, is_active, carries_on FROM fee_items`),
    source.all(`SELECT class_id, fee_item_id, amount_kobo FROM fee_schedules WHERE term_id = ?`, [
      termId,
    ]),
    source.all(
      `SELECT student_id, fee_item_id FROM student_optional_items
        WHERE term_id = ? AND removed_at IS NULL ORDER BY id`,
      [closingTermId],
    ),
    source.all(
      `SELECT student_id, fee_item_id FROM student_optional_items
        WHERE term_id = ? AND removed_at IS NULL`,
      [termId],
    ),
  ]);
  const signUp = (row: Record<string, unknown>): SignUp => ({
    studentId: text(row.student_id),
    feeItemId: text(row.fee_item_id),
  });
  const result = carryOnSignUps({
    signUps: closing.map(signUp),
    feeItems: items.map((item) => ({
      id: text(item.id),
      kind: text(item.kind) as FeeItemKind,
      isActive: flag(item.is_active),
      carriesOn: flag(item.carries_on),
    })),
    pupils,
    schedule: schedule.map((row) => ({
      classId: text(row.class_id),
      feeItemId: text(row.fee_item_id),
      amountKobo: big(row.amount_kobo),
    })),
    already: already.map(signUp),
  });
  return { ...result, itemNames: new Map(items.map((item) => [text(item.id), text(item.name)])) };
}

/** What each new bill is built from: the class's amounts, sign-ups, discounts, balance. */
async function sourcesFor(
  source: ReportSource,
  termId: string,
  termRank: ReadonlyMap<string, number>,
  pupils: readonly { studentId: string; classId: string }[],
  carried: readonly SignUp[],
): Promise<Map<string, BillSources>> {
  if (pupils.length === 0) return new Map();
  const [items, schedule, optional, given, entries] = await Promise.all([
    source.all(`SELECT id, name, kind, priority, discountable, is_active FROM fee_items`),
    source.all(`SELECT class_id, fee_item_id, amount_kobo FROM fee_schedules WHERE term_id = ?`, [
      termId,
    ]),
    source.all(
      `SELECT student_id, fee_item_id FROM student_optional_items
        WHERE term_id = ? AND removed_at IS NULL`,
      [termId],
    ),
    source.all(
      `SELECT sd.student_id, sd.term_id, sd.ends_on_term_id, sd.fee_item_id, sd.split_method,
              sd.value, dt.id AS discount_type_id, dt.name, dt.value_kind, dt.default_value,
              dt.needs_approval_above_kobo
         FROM student_discounts sd JOIN discount_types dt ON dt.id = sd.discount_type_id
        ORDER BY sd.id`,
    ),
    source.all(`SELECT student_id, amount_kobo FROM ledger_entries WHERE term_id <> ?`, [termId]),
  ]);
  const feeItems = items
    .filter((item) => flag(item.is_active))
    .map((item) => ({
      id: text(item.id),
      name: text(item.name),
      kind: text(item.kind) as FeeItemKind,
      priority: Number(item.priority),
      discountable: flag(item.discountable),
    }));
  const scheduleOf = group(schedule, (item) => text(item.class_id));
  const optionalOf = group(
    [
      ...optional.map((item) => ({
        studentId: text(item.student_id),
        feeItemId: text(item.fee_item_id),
      })),
      ...carried,
    ],
    (item) => item.studentId,
  );
  const givenOf = group(given, (item) => text(item.student_id));
  const balanceOf = new Map<string, bigint>();
  for (const entry of entries) {
    const id = text(entry.student_id);
    balanceOf.set(id, (balanceOf.get(id) ?? 0n) + big(entry.amount_kobo));
  }
  return new Map(
    pupils.map((pupil) => [
      pupil.studentId,
      {
        feeItems,
        schedule: (scheduleOf.get(pupil.classId) ?? []).map((item) => ({
          feeItemId: text(item.fee_item_id),
          amountKobo: big(item.amount_kobo),
        })),
        optionalItemIds: (optionalOf.get(pupil.studentId) ?? []).map((item) => item.feeItemId),
        discounts: discountsForTerm(
          (givenOf.get(pupil.studentId) ?? []).map((item) => ({
            termId: textOrNull(item.term_id),
            endsOnTermId: textOrNull(item.ends_on_term_id),
            item,
          })),
          termId,
          termRank,
        ).map(({ item }) => {
          const limit = textOrNull(item.needs_approval_above_kobo);
          return {
            discountTypeId: text(item.discount_type_id),
            name: text(item.name),
            valueKind: text(item.value_kind) as 'percent' | 'fixed',
            value: textOrNull(item.value) === null ? big(item.default_value) : big(item.value),
            feeItemId: textOrNull(item.fee_item_id),
            splitMethod: textOrNull(item.split_method) as 'by_size' | 'priority_first' | null,
            // A type with an approval limit of ₦0 is a one-off waiver (rules §5).
            alwaysNeedsApproval: limit !== null && big(limit) === 0n,
          };
        }),
        broughtForwardKobo: balanceOf.get(pupil.studentId) ?? 0n,
      },
    ]),
  );
}

/**
 * A short fingerprint of everything the plan would post (docs/06 §3): the term it closes,
 * every move up, and each bill line for line. The PC sends the one it showed the Admin; the
 * same fingerprint on the server means the same bills. FNV-1a, 64 bits: it detects a
 * difference, it is not a lock against anyone.
 */
export function planFingerprint(plan: TermPlan): string {
  const parts: string[] = [plan.term.id, plan.closes?.id ?? '-'];
  for (const move of plan.promotions) {
    parts.push(`m:${move.studentId}:${move.toClassId ?? '-'}:${move.graduates ? 1 : 0}`);
  }
  for (const item of plan.carried) parts.push(`c:${item.studentId}:${item.feeItemId}`);
  for (const item of plan.bills) {
    parts.push(
      `b:${item.studentId}:${item.classId}:${item.billNo}:${item.bill.broughtForwardKobo}:${item.bill.netKobo}`,
    );
    for (const line of item.lines) {
      parts.push(
        `l:${line.lineKind}:${line.feeItemId}:${line.discountTypeId ?? '-'}:${line.amountKobo}:${line.description}`,
      );
    }
  }
  let hash = 0xcbf29ce484222325n;
  const text = parts.join('|');
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

/** The plan as the Start new term wizard shows it, on a PC or from the server: kobo as text. */
export function presentPlan(plan: TermPlan) {
  return {
    term: plan.term,
    closes: plan.closes,
    promotion: {
      moving: plan.promotions.filter((move) => !move.graduates).length,
      graduating: plan.promotions.filter((move) => move.graduates).length,
      newNumbers:
        plan.newNumbers.length === 0
          ? null
          : {
              count: plan.newNumbers.length,
              first: plan.newNumbers[0]?.to as string,
              last: plan.newNumbers.at(-1)?.to as string,
            },
    },
    classesWithoutFees: plan.classesWithoutFees,
    signUps: {
      carried: plan.carried.length,
      notCarried: plan.notCarried.map((item) => ({
        name: item.name,
        className: item.className,
        itemName: item.itemName,
      })),
    },
    byClass: plan.byClass.map((row) => ({ ...row, totalKobo: row.totalKobo.toString() })),
    alreadyBilled: plan.existing.count,
    billCount: plan.billCount,
    expectedTotalKobo: plan.expectedTotalKobo.toString(),
  };
}
