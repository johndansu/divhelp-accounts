import {
  broughtForward,
  billInputFor,
  buildBill,
  DISCOUNT_APPROVAL_THRESHOLD_KOBO,
  discountNeedsApproval,
  discountsForTerm,
  extendBill,
  postedLines,
  readSavedBill,
  type Bill,
  type BillSources,
  type BillWarning,
  type DiscountInput,
  type FeeItemKind,
  type PostedLine,
} from '@divhelp/accounting';
import {
  addOptionalItemPayload,
  applyDiscountPayload,
  needsApproval,
  newId,
  withdrawStudentPayload,
  type Role,
} from '@divhelp/shared';
import { wholeNumber, type LocalDb, type Row, type SqlValue, type Statement } from './db.js';
import { queueEntry, SaveRefused, type Saver } from './payments.js';
import { insertRow, readMeta, rebuildBalances, utcText } from './schema.js';
import { fullName } from './students.js';

// docs/04 A2 More (John, 5 Dec 2026): apply a discount, sign up for an optional item and
// withdraw a student, all offline. The bill change is worked out here with
// packages/accounting from this PC's copy; the server works it out again and refuses if
// its copy of the bill differs (docs/06 §4).

const text = (value: SqlValue | undefined): string => (value == null ? '' : String(value));
const nullable = (value: SqlValue | undefined): string | null =>
  value == null ? null : String(value);
const kobo = (value: SqlValue | undefined): bigint => wholeNumber(value ?? 0);

export { BILL_ACTIONS } from './actions.js';

async function ready(db: LocalDb): Promise<void> {
  if ((await readMeta(db, 'ready')) !== '1') {
    throw new SaveRefused(
      'not_ready',
      'This PC is still getting its first copy of the records. Connect to the internet.',
    );
  }
}

const stamp = (saver: Saver, madeAt: Date) => ({
  created_at: utcText(madeAt),
  updated_at: utcText(madeAt),
  created_by: saver.userId,
  device_id: saver.deviceId,
  version: 1,
});

/** The business day in Lagos, as the server posts it. */
const lagosDay = (now: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(now);

/** The open term: a bill changes only there (rules §3). */
export async function openTermId(db: LocalDb): Promise<string> {
  const [row] = await db.all(`SELECT id FROM terms WHERE status = 'open' LIMIT 1`);
  if (row === undefined) throw new SaveRefused('no_term', 'No term is open. Ask an Admin.');
  return String(row.id);
}

async function activeStudent(db: LocalDb, studentId: string): Promise<Row> {
  const [student] = await db.all(`SELECT * FROM students WHERE id = ?`, [studentId]);
  if (student === undefined) throw new SaveRefused('no_student', 'This student is not on this PC.');
  if (text(student.status) !== 'active') {
    throw new SaveRefused('left', 'This student has left the school.');
  }
  return student;
}

const alwaysNeedsApproval = (limit: SqlValue | undefined) => limit != null && kobo(limit) === 0n;

/** The student's discounts that go on this term's bill, oldest first (rules §4). */
async function discountsOnTerm(
  db: LocalDb,
  studentId: string,
  termId: string,
): Promise<BillSources['discounts'][number][]> {
  const rows = await db.all(
    `SELECT sd.term_id, sd.ends_on_term_id, sd.fee_item_id, sd.split_method, sd.value,
            dt.id AS type_id, dt.name, dt.value_kind, dt.default_value, dt.needs_approval_above_kobo
       FROM student_discounts sd JOIN discount_types dt ON dt.id = sd.discount_type_id
      WHERE sd.student_id = ? ORDER BY sd.id`,
    [studentId],
  );
  const terms = await db.all(`SELECT id FROM terms ORDER BY starts_on, id`);
  const rank = new Map(terms.map((row, index) => [String(row.id), index]));
  const given = rows.map((row) => ({
    termId: nullable(row.term_id),
    endsOnTermId: nullable(row.ends_on_term_id),
    row,
  }));
  return discountsForTerm(given, termId, rank).map(({ row }) => ({
    discountTypeId: String(row.type_id),
    name: text(row.name),
    valueKind: text(row.value_kind) as DiscountInput['valueKind'],
    value: row.value == null ? kobo(row.default_value) : kobo(row.value),
    feeItemId: nullable(row.fee_item_id),
    splitMethod: nullable(row.split_method) as 'by_size' | 'priority_first' | null,
    alwaysNeedsApproval: alwaysNeedsApproval(row.needs_approval_above_kobo),
  }));
}

interface LocalBill {
  readonly id: string;
  readonly classId: string;
  readonly bill: Bill;
}

/** The student's bill for the term as this PC has it, read back as the server does. */
export async function savedBill(
  db: LocalDb,
  studentId: string,
  termId: string,
): Promise<LocalBill | null> {
  const [row] = await db.all(`SELECT * FROM bills WHERE student_id = ? AND term_id = ?`, [
    studentId,
    termId,
  ]);
  if (row === undefined) return null;
  const lines = await db.all(
    `SELECT bl.line_kind, bl.fee_item_id, bl.description, bl.amount_kobo, bl.discount_type_id,
            fi.kind, fi.priority, fi.discountable
       FROM bill_lines bl JOIN fee_items fi ON fi.id = bl.fee_item_id
      WHERE bl.bill_id = ? ORDER BY bl.id`,
    [String(row.id)],
  );
  const types = await db.all(`SELECT id, scope, needs_approval_above_kobo FROM discount_types`);
  return {
    id: String(row.id),
    classId: text(row.class_id),
    bill: readSavedBill({
      lines: lines.map((line) => ({
        lineKind: text(line.line_kind) as 'charge' | 'discount',
        feeItemId: text(line.fee_item_id),
        description: text(line.description),
        amountKobo: kobo(line.amount_kobo),
        discountTypeId: nullable(line.discount_type_id),
        kind: text(line.kind) as FeeItemKind,
        priority: Number(line.priority ?? 0),
        discountable: Number(line.discountable ?? 0) === 1,
      })),
      given: await discountsOnTerm(db, studentId, termId),
      types: types.map((type) => ({
        id: String(type.id),
        scope: text(type.scope) as 'bill' | 'item',
        alwaysNeedsApproval: alwaysNeedsApproval(type.needs_approval_above_kobo),
      })),
      broughtForwardKobo: kobo(row.brought_forward_kobo),
    }),
  };
}

/** What a bill not made yet would be built from (rules §4). */
async function billSources(
  db: LocalDb,
  studentId: string,
  termId: string,
  classId: string,
): Promise<BillSources> {
  const items = await db.all(
    `SELECT id, name, kind, priority, discountable FROM fee_items WHERE is_active = 1`,
  );
  const schedule = await db.all(
    `SELECT fee_item_id, amount_kobo FROM fee_schedules WHERE term_id = ? AND class_id = ?`,
    [termId, classId],
  );
  const optional = await db.all(
    `SELECT fee_item_id FROM student_optional_items WHERE student_id = ? AND term_id = ?`,
    [studentId, termId],
  );
  const entries = await db.all(
    `SELECT term_id, amount_kobo FROM ledger_entries WHERE student_id = ?`,
    [studentId],
  );
  return {
    feeItems: items.map((item) => ({
      id: String(item.id),
      name: text(item.name),
      kind: text(item.kind) as FeeItemKind,
      priority: Number(item.priority ?? 0),
      discountable: Number(item.discountable ?? 0) === 1,
    })),
    schedule: schedule.map((row) => ({
      feeItemId: String(row.fee_item_id),
      amountKobo: kobo(row.amount_kobo),
    })),
    optionalItemIds: optional.map((row) => String(row.fee_item_id)),
    discounts: await discountsOnTerm(db, studentId, termId),
    broughtForwardKobo: broughtForward(
      entries.map((row) => ({ termId: String(row.term_id), amountKobo: kobo(row.amount_kobo) })),
      termId,
    ),
  };
}

async function discountThreshold(db: LocalDb): Promise<bigint> {
  const [row] = await db.all(`SELECT approval_thresholds FROM school_settings LIMIT 1`);
  const saved = row?.approval_thresholds == null ? {} : JSON.parse(String(row.approval_thresholds));
  const value = (saved as { discountKobo?: string }).discountKobo;
  return value === undefined ? DISCOUNT_APPROVAL_THRESHOLD_KOBO : BigInt(value);
}

/** The lines of a change, with this PC's ids, ready for both its copy and the queue. */
function withIds(lines: readonly PostedLine[]) {
  return lines.map((line) => ({ ...line, lineId: newId(), ledgerEntryId: newId() }));
}

function postStatements(
  lines: ReturnType<typeof withIds>,
  bill: { id: string; studentId: string; termId: string; netKobo: bigint },
  saver: Saver,
  now: Date,
): Statement[] {
  const who = stamp(saver, now);
  return [
    ...lines.flatMap((line) => [
      insertRow('ledger_entries', {
        id: line.ledgerEntryId,
        ...who,
        student_id: bill.studentId,
        term_id: bill.termId,
        entry_type: line.lineKind,
        amount_kobo: line.lineKind === 'charge' ? line.amountKobo : -line.amountKobo,
        posted_on: lagosDay(now),
        fee_item_id: line.feeItemId,
        source_type: 'bill_line',
        source_id: line.lineId,
      }),
      insertRow('bill_lines', {
        id: line.lineId,
        ...who,
        bill_id: bill.id,
        fee_item_id: line.feeItemId,
        description: line.description,
        amount_kobo: line.amountKobo,
        line_kind: line.lineKind,
        discount_type_id: line.discountTypeId,
        ledger_entry_id: line.ledgerEntryId,
      }),
    ]),
    {
      sql: `UPDATE bills SET net_kobo = ? WHERE id = ?`,
      params: [bill.netKobo, bill.id],
    },
    rebuildBalances([bill.studentId]),
  ];
}

const payloadLines = (lines: ReturnType<typeof withIds>) =>
  lines.map((line) => ({
    lineId: line.lineId,
    ledgerEntryId: line.ledgerEntryId,
    lineKind: line.lineKind,
    feeItemId: line.feeItemId,
    discountTypeId: line.discountTypeId,
    amountKobo: line.amountKobo.toString(),
  }));

// ── Discounts ────────────────────────────────────────────────────────────────

export interface DiscountChoice {
  readonly id: string;
  readonly name: string;
  readonly valueKind: 'percent' | 'fixed';
  readonly defaultValue: bigint;
  readonly scope: 'bill' | 'item';
  readonly alwaysNeedsApproval: boolean;
}

export async function discountChoices(db: LocalDb): Promise<DiscountChoice[]> {
  const rows = await db.all(`SELECT * FROM discount_types WHERE is_active = 1 ORDER BY name`);
  return rows.map((row) => ({
    id: String(row.id),
    name: text(row.name),
    valueKind: text(row.value_kind) as 'percent' | 'fixed',
    defaultValue: kobo(row.default_value),
    scope: text(row.scope) as 'bill' | 'item',
    alwaysNeedsApproval: alwaysNeedsApproval(row.needs_approval_above_kobo),
  }));
}

/** Fee items a discount can be for: those with an amount for the student's class this term. */
export async function discountableItems(
  db: LocalDb,
  studentId: string,
): Promise<{ id: string; name: string }[]> {
  const termId = await openTermId(db);
  const student = await activeStudent(db, studentId);
  const bill = await savedBill(db, studentId, termId);
  const rows = await db.all(
    `SELECT fi.id, fi.name FROM fee_items fi
       JOIN fee_schedules fs ON fs.fee_item_id = fi.id AND fs.term_id = ? AND fs.class_id = ?
      WHERE fi.discountable = 1 AND fi.is_active = 1 AND fs.amount_kobo > 0
      ORDER BY fi.priority, fi.name`,
    [termId, bill?.classId ?? text(student.class_id)],
  );
  return rows.map((row) => ({ id: String(row.id), name: text(row.name) }));
}

export interface DiscountInputForm {
  readonly studentId: string;
  readonly discountTypeId: string;
  readonly everyTerm: boolean;
  readonly feeItemId: string | null;
  readonly splitMethod: 'by_size' | 'priority_first' | null;
  /** The student's own value; empty uses the type's default. */
  readonly value: bigint | null;
}

export interface DiscountPlan {
  readonly termId: string;
  readonly typeName: string;
  /** What it takes off this term's bill. */
  readonly amountKobo: bigint;
  readonly needsApproval: boolean;
  readonly warnings: readonly BillWarning[];
  readonly bill: LocalBill | null;
  readonly after: Bill;
  readonly lines: readonly PostedLine[];
  readonly studentName: string;
}

/** Rules §4 and §5, as the server checks them: what the discount does, and who must approve. */
export async function planDiscount(db: LocalDb, input: DiscountInputForm): Promise<DiscountPlan> {
  const termId = await openTermId(db);
  const student = await activeStudent(db, input.studentId);
  const [type] = await db.all(`SELECT * FROM discount_types WHERE id = ?`, [input.discountTypeId]);
  if (type === undefined || Number(type.is_active) !== 1) {
    throw new SaveRefused('no_type', 'This discount type is no longer in use.');
  }
  const name = text(type.name);
  if ((text(type.scope) === 'item') !== (input.feeItemId !== null)) {
    throw new SaveRefused(
      'scope',
      text(type.scope) === 'item'
        ? `Choose the fee item the ${name} discount is for.`
        : `The ${name} discount is for the whole bill.`,
    );
  }
  const value = input.value ?? kobo(type.default_value);
  if (text(type.value_kind) === 'percent' && value > 10_000n) {
    throw new SaveRefused('value', 'A percentage can be at most 100%.');
  }
  const given = await discountsOnTerm(db, input.studentId, termId);
  if (given.some((row) => row.discountTypeId === input.discountTypeId)) {
    throw new SaveRefused('already', `This student already has the ${name} discount this term.`);
  }
  const discount: DiscountInput = {
    discountTypeId: input.discountTypeId,
    description: name,
    valueKind: text(type.value_kind) as DiscountInput['valueKind'],
    value,
    scope:
      input.feeItemId === null
        ? { kind: 'bill', split: input.splitMethod ?? 'by_size' }
        : { kind: 'item', feeItemId: input.feeItemId },
    isOneOffWaiver: alwaysNeedsApproval(type.needs_approval_above_kobo),
  };

  const bill = await savedBill(db, input.studentId, termId);
  let after: Bill;
  let lines: PostedLine[] = [];
  let warnings: readonly BillWarning[];
  if (bill !== null) {
    const extension = extendBill(bill.bill, { kind: 'add_discount', discount });
    after = extension.bill;
    lines = postedLines([], extension.addedDiscounts);
    warnings = extension.warnings;
  } else {
    const sources = await billSources(db, input.studentId, termId, text(student.class_id));
    after = buildBill(
      billInputFor({
        ...sources,
        discounts: [
          ...sources.discounts,
          {
            discountTypeId: input.discountTypeId,
            name,
            valueKind: discount.valueKind,
            value,
            feeItemId: input.feeItemId,
            splitMethod: input.splitMethod,
            alwaysNeedsApproval: discount.isOneOffWaiver === true,
          },
        ],
      }),
    );
    warnings = after.warnings.filter((warning) => warning.discountTypeId === input.discountTypeId);
  }
  const applied = after.discounts.find((row) => row.discountTypeId === input.discountTypeId);
  return {
    termId,
    typeName: name,
    amountKobo: applied?.amountKobo ?? 0n,
    needsApproval: discountNeedsApproval(after, discount, {
      thresholdKobo: await discountThreshold(db),
    }),
    warnings,
    bill,
    after,
    lines,
    studentName: fullName(student),
  };
}

/**
 * Saves the discount on this PC and queues it. Above the threshold, or a one-off waiver, it
 * is saved as a request: "Waiting for approval", and nothing on the bill changes yet.
 */
export async function applyDiscount(
  db: LocalDb,
  input: DiscountInputForm,
  saver: Saver,
  now: Date,
): Promise<{ queueId: string; waiting: boolean; amountKobo: bigint }> {
  await ready(db);
  const plan = await planDiscount(db, input);
  const studentDiscountId = newId();
  const approvalId = plan.needsApproval ? newId() : null;
  const lines = plan.needsApproval ? [] : withIds(plan.lines);
  const payload = applyDiscountPayload.parse({
    studentDiscountId,
    studentId: input.studentId,
    discountTypeId: input.discountTypeId,
    termId: plan.termId,
    everyTerm: input.everyTerm,
    feeItemId: input.feeItemId,
    splitMethod: input.feeItemId === null ? (input.splitMethod ?? 'by_size') : null,
    value: input.value === null ? null : input.value.toString(),
    billId: plan.bill?.id ?? null,
    lines: payloadLines(lines),
    approvalId,
  });
  const queued = queueEntry({
    action: 'discount.apply',
    payload,
    saver,
    madeAt: now,
    creates: [
      studentDiscountId,
      ...lines.flatMap((line) => [line.lineId, line.ledgerEntryId]),
      ...(approvalId === null ? [] : [approvalId]),
    ],
    uses: [input.studentId, ...(plan.bill === null ? [] : [plan.bill.id])],
  });

  const statements: Statement[] = [queued.statement];
  if (approvalId !== null) {
    statements.push(
      insertRow('approvals', {
        id: approvalId,
        ...stamp(saver, now),
        kind: 'discount',
        entity_type: 'student_discounts',
        entity_id: studentDiscountId,
        requested_by: saver.userId,
        requested_at: utcText(now),
        status: 'pending',
        payload: JSON.stringify({
          action: 'discount.apply_large',
          studentId: input.studentId,
          discountTypeId: input.discountTypeId,
          termId: plan.termId,
          everyTerm: input.everyTerm,
          feeItemId: payload.feeItemId,
          splitMethod: payload.splitMethod,
          value: payload.value,
          studentDiscountId,
          studentName: plan.studentName,
          discountName: plan.typeName,
          amountKobo: plan.amountKobo.toString(),
        }),
      }),
    );
  } else {
    statements.push(
      insertRow('student_discounts', {
        id: studentDiscountId,
        ...stamp(saver, now),
        student_id: input.studentId,
        discount_type_id: input.discountTypeId,
        term_id: input.everyTerm ? null : plan.termId,
        fee_item_id: payload.feeItemId,
        split_method: payload.splitMethod,
        value: input.value,
      }),
    );
    if (plan.bill !== null) {
      statements.push(
        ...postStatements(
          lines,
          {
            id: plan.bill.id,
            studentId: input.studentId,
            termId: plan.termId,
            netKobo: plan.after.netKobo,
          },
          saver,
          now,
        ),
      );
    }
  }
  await db.batch(statements);
  return { queueId: queued.id, waiting: approvalId !== null, amountKobo: plan.amountKobo };
}

// ── Optional items ───────────────────────────────────────────────────────────

export interface OptionalChoice {
  readonly feeItemId: string;
  readonly name: string;
  readonly amountKobo: bigint;
}

/** Optional items the student can sign up for this term, with their amount for the class. */
export async function optionalChoices(db: LocalDb, studentId: string): Promise<OptionalChoice[]> {
  const termId = await openTermId(db);
  const student = await activeStudent(db, studentId);
  const bill = await savedBill(db, studentId, termId);
  const rows = await db.all(
    `SELECT fi.id, fi.name, fs.amount_kobo FROM fee_items fi
       JOIN fee_schedules fs ON fs.fee_item_id = fi.id AND fs.term_id = ? AND fs.class_id = ?
      WHERE fi.kind = 'optional' AND fi.is_active = 1 AND fs.amount_kobo > 0
        AND fi.id NOT IN (SELECT fee_item_id FROM student_optional_items
                           WHERE student_id = ? AND term_id = ?)
      ORDER BY fi.priority, fi.name`,
    [termId, bill?.classId ?? text(student.class_id), studentId, termId],
  );
  return rows.map((row) => ({
    feeItemId: String(row.id),
    name: text(row.name),
    amountKobo: kobo(row.amount_kobo),
  }));
}

/** Rules §4: the item goes on this term's bill at once, and discounts take what they may. */
export async function addOptionalItem(
  db: LocalDb,
  input: { studentId: string; feeItemId: string },
  saver: Saver,
  now: Date,
): Promise<{ queueId: string; netKobo: bigint | null }> {
  await ready(db);
  const termId = await openTermId(db);
  const choice = (await optionalChoices(db, input.studentId)).find(
    (row) => row.feeItemId === input.feeItemId,
  );
  if (choice === undefined) {
    throw new SaveRefused(
      'no_item',
      'This item cannot be added: it has no amount for this class, or the student already has it.',
    );
  }
  const [item] = await db.all(`SELECT priority, discountable FROM fee_items WHERE id = ?`, [
    input.feeItemId,
  ]);
  const bill = await savedBill(db, input.studentId, termId);
  let lines: ReturnType<typeof withIds> = [];
  let after: Bill | null = null;
  if (bill !== null) {
    const extension = extendBill(bill.bill, {
      kind: 'add_line',
      line: {
        feeItemId: input.feeItemId,
        description: choice.name,
        amountKobo: choice.amountKobo,
        kind: 'optional',
        priority: Number(item?.priority ?? 0),
        discountable: Number(item?.discountable ?? 0) === 1,
      },
    });
    after = extension.bill;
    lines = withIds(postedLines(extension.addedCharges, extension.addedDiscounts));
  }
  const payload = addOptionalItemPayload.parse({
    signUpId: newId(),
    studentId: input.studentId,
    feeItemId: input.feeItemId,
    termId,
    billId: bill?.id ?? null,
    lines: payloadLines(lines),
  });
  const queued = queueEntry({
    action: 'optional_item.add',
    payload,
    saver,
    madeAt: now,
    creates: [payload.signUpId, ...lines.flatMap((line) => [line.lineId, line.ledgerEntryId])],
    uses: [input.studentId, ...(bill === null ? [] : [bill.id])],
  });
  const statements: Statement[] = [
    queued.statement,
    insertRow('student_optional_items', {
      id: payload.signUpId,
      ...stamp(saver, now),
      student_id: input.studentId,
      fee_item_id: input.feeItemId,
      term_id: termId,
    }),
  ];
  if (bill !== null && after !== null) {
    statements.push(
      ...postStatements(
        lines,
        { id: bill.id, studentId: input.studentId, termId, netKobo: after.netKobo },
        saver,
        now,
      ),
    );
  }
  await db.batch(statements);
  return { queueId: queued.id, netKobo: after?.netKobo ?? null };
}

// ── Withdrawing a student ────────────────────────────────────────────────────

/** docs/03: an Admin withdraws a student at once; an accountant's is a request. */
export async function withdrawStudent(
  db: LocalDb,
  input: { studentId: string; leftOn: string; reason: string },
  saver: Saver & { role: Role },
  now: Date,
): Promise<{ queueId: string; waiting: boolean }> {
  await ready(db);
  const student = await activeStudent(db, input.studentId);
  const waiting = needsApproval(saver.role, 'student.withdraw');
  const approvalId = waiting ? newId() : null;
  const payload = withdrawStudentPayload.parse({ ...input, approvalId });
  const queued = queueEntry({
    action: 'student.withdraw',
    payload,
    saver,
    madeAt: now,
    creates: approvalId === null ? [] : [approvalId],
    uses: [input.studentId],
  });
  const change: Statement =
    approvalId === null
      ? {
          sql: `UPDATE students SET status = 'withdrawn', left_on = ? WHERE id = ?`,
          params: [payload.leftOn, input.studentId],
        }
      : insertRow('approvals', {
          id: approvalId,
          ...stamp(saver, now),
          kind: 'student_withdrawal',
          entity_type: 'students',
          entity_id: input.studentId,
          requested_by: saver.userId,
          requested_at: utcText(now),
          status: 'pending',
          payload: JSON.stringify({
            action: 'student.withdraw',
            leftOn: payload.leftOn,
            reason: payload.reason,
            studentName: fullName(student),
          }),
        });
  await db.batch([queued.statement, change]);
  return { queueId: queued.id, waiting };
}

// ── What the account shows ───────────────────────────────────────────────────

export interface WaitingRequest {
  readonly id: string;
  readonly kind: 'discount' | 'student_withdrawal' | 'write_off';
  /** "Example waiver discount, ₦5,000" or "Withdraw: Moved to Abuja". */
  readonly what: string;
  readonly amountKobo: bigint | null;
}

/** Requests for this student still waiting for a decision ("Waiting for approval"). */
export async function waitingRequests(db: LocalDb, studentId: string): Promise<WaitingRequest[]> {
  const rows = await db.all(
    `SELECT id, kind, entity_type, entity_id, payload FROM approvals
      WHERE status = 'pending' AND kind IN ('discount', 'student_withdrawal', 'write_off')
      ORDER BY requested_at`,
  );
  return rows.flatMap((row): WaitingRequest[] => {
    const payload = JSON.parse(text(row.payload) || '{}') as Record<string, string | undefined>;
    if (text(row.kind) === 'write_off') {
      return text(row.entity_id) === studentId
        ? [
            {
              id: String(row.id),
              kind: 'write_off',
              what: `Write off the debt: ${payload.reason ?? ''}`.trim(),
              amountKobo: payload.amountKobo === undefined ? null : BigInt(payload.amountKobo),
            },
          ]
        : [];
    }
    if (text(row.kind) === 'student_withdrawal') {
      return text(row.entity_id) === studentId
        ? [
            {
              id: String(row.id),
              kind: 'student_withdrawal',
              what: `Withdraw from the school: ${payload.reason ?? ''}`.trim(),
              amountKobo: null,
            },
          ]
        : [];
    }
    return payload.studentId === studentId
      ? [
          {
            id: String(row.id),
            kind: 'discount',
            what: `${payload.discountName ?? 'Discount'} discount`,
            amountKobo: payload.amountKobo === undefined ? null : BigInt(payload.amountKobo),
          },
        ]
      : [];
  });
}

/** Does the student have a bill for the open term? If not, an Admin makes one (docs/04 A2). */
export async function hasBillThisTerm(db: LocalDb, studentId: string): Promise<boolean> {
  const [term] = await db.all(`SELECT id FROM terms WHERE status = 'open' LIMIT 1`);
  if (term === undefined) return true;
  const [bill] = await db.all(`SELECT id FROM bills WHERE student_id = ? AND term_id = ?`, [
    studentId,
    String(term.id),
  ]);
  return bill !== undefined;
}

// ── Sync: undo a refusal ─────────────────────────────────────────────────────

/** A bill's net, worked out again from its lines after lines were taken off (rules §4). */
export function rebuildBillNets(billId?: string): Statement {
  const net = `SELECT coalesce(sum(CASE WHEN line_kind = 'charge' THEN amount_kobo ELSE -amount_kobo END), 0)
                 FROM bill_lines WHERE bill_id = bills.id`;
  return billId === undefined
    ? { sql: `UPDATE bills SET net_kobo = (${net})` }
    : { sql: `UPDATE bills SET net_kobo = (${net}) WHERE id = ?`, params: [billId] };
}

/**
 * docs/06 §4: a bill change the server refused (or held back) is taken off this PC's copy,
 * so the bill and the balance show only what will stand.
 */
export function undoRefusedBill(action: string, payloadText: string): Statement[] {
  const payload = JSON.parse(payloadText) as Record<string, unknown>;
  const remove = (table: string, id: unknown): Statement => ({
    sql: `DELETE FROM ${table} WHERE id = ?`,
    params: [String(id)],
  });
  const studentId = String(payload.studentId);
  const lines = (payload.lines as { lineId: string; ledgerEntryId: string }[] | undefined) ?? [];
  const takeLinesOff = (): Statement[] => [
    ...lines.flatMap((line) => [
      remove('bill_lines', line.lineId),
      remove('ledger_entries', line.ledgerEntryId),
    ]),
    ...(payload.billId == null ? [] : [rebuildBillNets(String(payload.billId))]),
    rebuildBalances([studentId]),
  ];
  // Only the PC's own request is taken back: one the server already has keeps its answer.
  const takeRequestBack = (): Statement[] =>
    payload.approvalId == null
      ? []
      : [
          {
            sql: `DELETE FROM approvals WHERE id = ? AND status = 'pending'`,
            params: [String(payload.approvalId)],
          },
        ];
  switch (action) {
    case 'discount.apply':
      return [
        remove('student_discounts', payload.studentDiscountId),
        ...takeLinesOff(),
        ...takeRequestBack(),
      ];
    case 'optional_item.add':
      return [remove('student_optional_items', payload.signUpId), ...takeLinesOff()];
    case 'student.withdraw':
      return payload.approvalId == null
        ? [
            {
              sql: `UPDATE students SET status = 'active', left_on = NULL WHERE id = ? AND status = 'withdrawn'`,
              params: [studentId],
            },
          ]
        : takeRequestBack();
    default:
      return [];
  }
}
