import {
  allocate,
  billEntries,
  buildBill,
  checkDuplicateReference,
  DEFAULT_FEE_ITEM_PRIORITY,
  EMPTY_STOCK,
  formatAvgCost,
  formatReceiptNo,
  needsDiscountApproval,
  paymentEntry,
  percentOf,
  receiveStock,
  reverseEntry,
  type BillLineInput,
  type DiscountInput,
  type LedgerEntry,
  type LedgerEntryDraft,
  type Result,
  type TermStatus,
} from '@divhelp/accounting';
import { newId, schoolForClassName } from '@divhelp/shared';
import type * as schema from '../schema/index.js';
import { buildMoneyRecords } from './money.js';
import { BOYS, GIRLS, MIDDLE_NAMES, SURNAMES } from './names.js';

type Row<T extends { $inferInsert: unknown }> = T['$inferInsert'];

/** Every row the seed writes, table by table, in an order the foreign keys accept. */
export interface SeedData {
  users: Row<typeof schema.users>[];
  devices: Row<typeof schema.devices>[];
  academicSessions: Row<typeof schema.academicSessions>[];
  terms: Row<typeof schema.terms>[];
  classes: Row<typeof schema.classes>[];
  schoolSettings: Row<typeof schema.schoolSettings>[];
  siblingGroups: Row<typeof schema.siblingGroups>[];
  guardians: Row<typeof schema.guardians>[];
  students: Row<typeof schema.students>[];
  studentGuardians: Row<typeof schema.studentGuardians>[];
  studentClassHistory: Row<typeof schema.studentClassHistory>[];
  feeItems: Row<typeof schema.feeItems>[];
  feeSchedules: Row<typeof schema.feeSchedules>[];
  studentOptionalItems: Row<typeof schema.studentOptionalItems>[];
  discountTypes: Row<typeof schema.discountTypes>[];
  studentDiscounts: Row<typeof schema.studentDiscounts>[];
  moneyAccounts: Row<typeof schema.moneyAccounts>[];
  approvals: Row<typeof schema.approvals>[];
  bills: Row<typeof schema.bills>[];
  /** Everything except reversals, which go in after the entries they cancel. */
  ledgerEntries: Row<typeof schema.ledgerEntries>[];
  reversalEntries: Row<typeof schema.ledgerEntries>[];
  billLines: Row<typeof schema.billLines>[];
  payments: Row<typeof schema.payments>[];
  cashMovements: Row<typeof schema.cashMovements>[];
  /** Reversing movements, which go in after the movements they cancel. */
  cashReversals: Row<typeof schema.cashMovements>[];
  paymentAllocations: Row<typeof schema.paymentAllocations>[];
  auditLog: Row<typeof schema.auditLog>[];
  staff: Row<typeof schema.staff>[];
  taxBandTables: Row<typeof schema.taxBandTables>[];
  payComponents: Row<typeof schema.payComponents>[];
  staffPayComponents: Row<typeof schema.staffPayComponents>[];
  staffLoans: Row<typeof schema.staffLoans>[];
  expenseCategories: Row<typeof schema.expenseCategories>[];
  incomeCategories: Row<typeof schema.incomeCategories>[];
  expenses: Row<typeof schema.expenses>[];
  otherIncome: Row<typeof schema.otherIncome>[];
  bankStatementImports: Row<typeof schema.bankStatementImports>[];
  bankStatementLines: Row<typeof schema.bankStatementLines>[];
  bankStatementMatches: Row<typeof schema.bankStatementMatches>[];
  reconciliations: Row<typeof schema.reconciliations>[];
  inventoryItems: Row<typeof schema.inventoryItems>[];
  stockMovements: Row<typeof schema.stockMovements>[];
  assetCategories: Row<typeof schema.assetCategories>[];
  assets: Row<typeof schema.assets>[];
}

// First Term 2026/2027 is open; today in the seed is the last day of November.
const SESSION = { name: '2026/2027', startsOn: '2026-09-07', endsOn: '2027-07-23' };
const TERMS = [
  { name: 'first', startsOn: '2026-09-07', endsOn: '2026-12-11', status: 'open' },
  { name: 'second', startsOn: '2027-01-05', endsOn: '2027-04-02', status: 'planned' },
  { name: 'third', startsOn: '2027-04-26', endsOn: '2027-07-23', status: 'planned' },
] as const;
const BILLED_ON = '2026-09-07';
const PAYMENTS_FROM = '2026-09-01';
const PAYMENTS_TO = '2026-11-27';

/** The school's classes, youngest first (John, 5 Dec 2026). One class each, so no arms. */
const LEVELS = [
  'Creche',
  'Nursery 1',
  'Nursery 2',
  'Grade 1',
  'Grade 2',
  'Grade 3',
  'Grade 4',
  'Grade 5',
  'Grade 6',
  'JSS 1',
  'JSS 2',
  'JSS 3',
  'SS 1',
  'SS 2',
  'SS 3',
] as const;
const STUDENTS_PER_CLASS = 20;

const naira = (amount: bigint): bigint => amount * 100n;

/** Rounds an amount down to a whole step, as parents pay in round figures. */
const roundDownTo = (amountKobo: bigint, stepKobo: bigint): bigint =>
  amountKobo - (amountKobo % stepKobo);

/** The same data every run: a small seeded generator (mulberry32). Not for money maths. */
function randomSource(seed: number) {
  let state = seed;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)] as T;
  const shuffle = <T>(items: readonly T[]): T[] => {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = int(0, i);
      [copy[i], copy[j]] = [copy[j] as T, copy[i] as T];
    }
    return copy;
  };
  return { next, int, pick, shuffle };
}

function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** A school day between two dates: payments are not made on weekends here. */
function weekdayBetween(random: ReturnType<typeof randomSource>, from: string, to: string): string {
  for (;;) {
    const date = addDays(from, random.int(0, daysBetween(from, to)));
    const day = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (day !== 0 && day !== 6) return date;
  }
}

function must<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`Seed data broke a rule: ${result.refusal.message}`);
  return result.value;
}

interface PaymentPlan {
  studentId: string;
  amountKobo: bigint;
  postedOn: string;
  method: 'bank_transfer' | 'cash' | 'pos';
  moneyAccountId: string;
  reference: string | null;
  payerName: string;
  deviceIndex: number;
  overrideReason?: string;
  /** Set on the payment recorded on the wrong student, which is then reversed. */
  wrongStudent?: { rightStudentAdmissionNo: string };
}

export function buildSeedData(seed = 20262027): SeedData {
  const random = randomSource(seed);
  const data: SeedData = {
    users: [],
    devices: [],
    academicSessions: [],
    terms: [],
    classes: [],
    schoolSettings: [],
    siblingGroups: [],
    guardians: [],
    students: [],
    studentGuardians: [],
    studentClassHistory: [],
    feeItems: [],
    feeSchedules: [],
    studentOptionalItems: [],
    discountTypes: [],
    studentDiscounts: [],
    moneyAccounts: [],
    approvals: [],
    bills: [],
    ledgerEntries: [],
    reversalEntries: [],
    billLines: [],
    payments: [],
    cashMovements: [],
    cashReversals: [],
    paymentAllocations: [],
    auditLog: [],
    staff: [],
    taxBandTables: [],
    payComponents: [],
    staffPayComponents: [],
    staffLoans: [],
    expenseCategories: [],
    incomeCategories: [],
    expenses: [],
    otherIncome: [],
    bankStatementImports: [],
    bankStatementLines: [],
    bankStatementMatches: [],
    reconciliations: [],
    inventoryItems: [],
    stockMovements: [],
    assetCategories: [],
    assets: [],
  };

  // People and devices. The first users are made at setup, so nobody "created" them.
  const person = (fullName: string, email: string, role: 'proprietor' | 'admin' | 'accountant') => {
    const row = { id: newId(), fullName, email, role, mfaEnabled: role !== 'accountant' };
    data.users.push(row);
    return row.id;
  };
  const proprietorId = person('Emeka Nwosu', 'proprietor@example.com', 'proprietor');
  const adminId = person('Funmilayo Adeyemi', 'head.accountant@example.com', 'admin');
  const accountantIds = [
    person('Chiamaka Obi', 'chiamaka.obi@example.com', 'accountant'),
    person('Ibrahim Musa', 'ibrahim.musa@example.com', 'accountant'),
    person('Grace Etim', 'grace.etim@example.com', 'accountant'),
  ];
  const deviceIds = accountantIds.map(() => newId());
  const prefixes = ['A', 'B', 'C'] as const;
  const nextSeq = [1, 1, 1];
  const proprietorPhoneId = newId();
  // Setup rows are made by the head accountant on Office PC A.
  const setup = { createdBy: adminId, deviceId: deviceIds[0] as string };

  // School structure.
  const sessionId = newId();
  data.academicSessions.push({ id: sessionId, ...SESSION, ...setup });
  const termIds = TERMS.map(() => newId());
  const firstTermId = termIds[0] as string;
  TERMS.forEach((term, index) => {
    data.terms.push({
      id: termIds[index] as string,
      sessionId,
      name: term.name,
      startsOn: term.startsOn,
      endsOn: term.endsOn,
      status: term.status,
      ...setup,
    });
  });
  const termStatus = new Map<string, TermStatus>(
    TERMS.map((term, index) => [termIds[index] as string, term.status]),
  );
  const termRank = new Map(termIds.map((id, index) => [id, index]));

  const classIds = LEVELS.map(() => newId());
  LEVELS.forEach((name, level) => {
    data.classes.push({
      id: classIds[level] as string,
      name,
      schoolId: schoolForClassName(name).id,
      levelOrder: level + 1,
      arm: null,
      // SS 3 is the final year: promotion graduates the student instead.
      nextClassId: classIds[level + 1] ?? null,
      ...setup,
    });
  });

  data.schoolSettings.push({
    id: newId(),
    schoolName: 'Divhelp College (sample data)',
    address: '12 Sample Close, Ikeja, Lagos',
    phone: '0700 000 0000',
    email: 'office@example.com',
    billFooterText: 'Pay into any of the accounts below and quote the admission number.',
    bankDetailsOnBill: [
      { bank: 'GTBank', accountName: 'Divhelp College Fees', accountNumber: '0000004821' },
      { bank: 'Access Bank', accountName: 'Divhelp College', accountNumber: '0000003307' },
    ],
    currentTermId: firstTermId,
    ...setup,
  });

  // Money accounts.
  const account = (
    name: string,
    kind: 'bank' | 'cash',
    bankName: string | null,
    last4: string | null,
    opening: bigint,
  ) => {
    const id = newId();
    data.moneyAccounts.push({
      id,
      name,
      kind,
      bankName,
      accountNumberLast4: last4,
      openingBalanceKobo: naira(opening),
      openingOn: PAYMENTS_FROM,
      ...setup,
    });
    return id;
  };
  const gtbank = account('GTBank Fees', 'bank', 'GTBank', '4821', 1_250_000n);
  const access = account('Access Bank', 'bank', 'Access Bank', '3307', 430_000n);
  const zenith = account('Zenith Bank', 'bank', 'Zenith Bank', '9154', 85_000n);
  const cashBox = account('Cash box', 'cash', null, null, 20_000n);

  // Fee items, priced per class for First Term (rules §4, §6).
  const feeItem = (
    name: string,
    kind: 'compulsory' | 'optional',
    priority: number,
    discountable: boolean,
  ) => {
    const id = newId();
    data.feeItems.push({ id, name, kind, priority, discountable, ...setup });
    return { id, name, kind, priority, discountable };
  };
  const tuition = feeItem('Tuition', 'compulsory', DEFAULT_FEE_ITEM_PRIORITY.tuition, true);
  const levy = feeItem(
    'Development levy',
    'compulsory',
    DEFAULT_FEE_ITEM_PRIORITY.development_levy,
    true,
  );
  const books = feeItem('Books', 'compulsory', DEFAULT_FEE_ITEM_PRIORITY.books, false);
  const exams = feeItem('Exam fees', 'compulsory', DEFAULT_FEE_ITEM_PRIORITY.exam_fees, false);
  const bus = feeItem('School bus', 'optional', DEFAULT_FEE_ITEM_PRIORITY.optional_items, true);
  const lunch = feeItem('Lunch', 'optional', DEFAULT_FEE_ITEM_PRIORITY.optional_items, true);
  const feeItemPriority = new Map(data.feeItems.map((item) => [item.id as string, item.priority]));

  /**
   * Naira amounts by level, Creche to SS 3. Exam fees are for Grade 6 (Common Entrance),
   * JSS 3 (BECE) and SS 3 (WASSCE).
   */
  // prettier-ignore
  const prices: { item: typeof tuition; naira: readonly (bigint | null)[] }[] = [
    { item: tuition, naira: [95_000n, 110_000n, 110_000n, 140_000n, 140_000n, 140_000n, 150_000n, 150_000n, 155_000n, 185_000n, 185_000n, 190_000n, 215_000n, 215_000n, 220_000n] },
    { item: levy, naira: [15_000n, 15_000n, 15_000n, 20_000n, 20_000n, 20_000n, 20_000n, 20_000n, 20_000n, 25_000n, 25_000n, 25_000n, 25_000n, 25_000n, 25_000n] },
    { item: books, naira: [8_500n, 12_000n, 12_000n, 22_500n, 22_500n, 24_000n, 26_000n, 26_000n, 28_000n, 32_500n, 32_500n, 34_000n, 38_000n, 38_000n, 41_500n] },
    { item: exams, naira: [null, null, null, null, null, null, null, null, 10_000n, null, null, 15_000n, null, null, 45_000n] },
  ];
  const optionalPrices = new Map([
    [bus.id, naira(60_000n)],
    [lunch.id, naira(45_000n)],
  ]);
  const compulsoryLines = new Map<string, BillLineInput[]>();
  LEVELS.forEach((_, level) => {
    const lines: BillLineInput[] = [];
    for (const { item, naira: byLevel } of prices) {
      const price = byLevel[level];
      if (price === null || price === undefined) continue;
      lines.push({
        feeItemId: item.id,
        description: item.name,
        amountKobo: naira(price),
        kind: 'compulsory',
        priority: item.priority,
        discountable: item.discountable,
      });
    }
    const classId = classIds[level] as string;
    compulsoryLines.set(classId, lines);
    for (const line of lines) {
      data.feeSchedules.push({
        id: newId(),
        termId: firstTermId,
        classId,
        feeItemId: line.feeItemId,
        amountKobo: line.amountKobo,
        ...setup,
      });
    }
    for (const [feeItemId, amountKobo] of optionalPrices) {
      data.feeSchedules.push({
        id: newId(),
        termId: firstTermId,
        classId,
        feeItemId,
        amountKobo,
        ...setup,
      });
    }
  });

  // Discount types (rules §5).
  const discountType = (
    name: string,
    valueKind: 'percent' | 'fixed',
    defaultValue: bigint,
    scope: 'bill' | 'item',
  ) => {
    const id = newId();
    data.discountTypes.push({
      id,
      name,
      valueKind,
      defaultValue,
      scope,
      needsApprovalAboveKobo: naira(50_000n),
      ...setup,
    });
    return { id, name, valueKind, defaultValue };
  };
  const sibling = discountType('Sibling', 'percent', 1_000n, 'bill');
  const staffChild = discountType('Staff child', 'percent', 5_000n, 'item');
  const scholarship = discountType('Scholarship', 'fixed', naira(75_000n), 'bill');

  // Families and students: 300, 20 to a class, some families with two or three.
  const slots = random.shuffle(
    LEVELS.flatMap((_, level) => Array.from({ length: STUDENTS_PER_CLASS }, () => ({ level }))),
  );
  const admissionSeq = new Map<number, number>();
  const FIRST_COLLEGE_LEVEL = LEVELS.indexOf('JSS 1');
  interface SeedStudent {
    id: string;
    admissionNo: string;
    classId: string;
    level: number;
    payerName: string;
    discounts: DiscountInput[];
    optional: BillLineInput[];
  }
  const seedStudents: SeedStudent[] = [];
  const usedSurnames = new Map<string, number>();
  let slotIndex = 0;
  while (slotIndex < slots.length) {
    const roll = random.next();
    const children = Math.min(roll < 0.78 ? 1 : roll < 0.94 ? 2 : 3, slots.length - slotIndex);
    const surname = random.pick(SURNAMES);
    usedSurnames.set(surname, (usedSurnames.get(surname) ?? 0) + 1);

    const guardianId = newId();
    const mother = random.next() < 0.5;
    const guardianName = `${mother ? 'Mrs' : 'Mr'} ${random.pick(mother ? GIRLS : BOYS)} ${surname}`;
    data.guardians.push({
      id: guardianId,
      fullName: guardianName,
      phone: `0700 000 ${String(random.int(1000, 9999))}`,
      relationship: mother ? 'Mother' : 'Father',
      address: `${random.int(1, 99)} Sample Street, Lagos`,
      ...setup,
    });
    let siblingGroupId: string | null = null;
    if (children > 1) {
      siblingGroupId = newId();
      data.siblingGroups.push({ id: siblingGroupId, label: `${surname} family`, ...setup });
    }

    // Eldest first, so the younger children get the sibling discount.
    const family = slots.slice(slotIndex, slotIndex + children).sort((a, b) => b.level - a.level);
    slotIndex += children;
    family.forEach(({ level }, childIndex) => {
      const girl = random.next() < 0.5;
      const studentId = newId();
      const classId = classIds[level] as string;
      // John, 7 Dec 2026: DHS or DHC by school, the year joined, and each school's own count,
      // oldest first. College students got their DHC number when they started JSS 1.
      const school = schoolForClassName(LEVELS[level] as string);
      const college = level >= FIRST_COLLEGE_LEVEL;
      const admittedYear = 2026 - (college ? level - FIRST_COLLEGE_LEVEL : level);
      const seq = (admissionSeq.get(level) ?? 0) + 1;
      admissionSeq.set(level, seq);
      const lastLevel = college ? LEVELS.length - 1 : FIRST_COLLEGE_LEVEL - 1;
      const count = (lastLevel - level) * STUDENTS_PER_CLASS + seq;
      const admissionNo = `${school.admissionPrefix}/${admittedYear}/${String(count).padStart(4, '0')}`;
      // About two years old in Creche.
      const birthYear = 2026 - (2 + level);
      data.students.push({
        id: studentId,
        admissionNo,
        firstName: random.pick(girl ? GIRLS : BOYS),
        middleName: random.next() < 0.5 ? random.pick(MIDDLE_NAMES) : null,
        lastName: surname,
        gender: girl ? 'female' : 'male',
        dateOfBirth: addDays(`${birthYear}-01-01`, random.int(0, 364)),
        classId,
        siblingGroupId,
        admittedOn: `${admittedYear}-09-0${level === 0 ? 7 : 8}`,
        ...setup,
      });
      data.studentGuardians.push({ id: newId(), studentId, guardianId, isPrimary: true, ...setup });
      data.studentClassHistory.push({
        id: newId(),
        studentId,
        classId,
        termId: firstTermId,
        ...setup,
      });

      const discounts: DiscountInput[] = [];
      if (childIndex > 0) {
        discounts.push({
          discountTypeId: sibling.id,
          description: 'Sibling discount',
          valueKind: 'percent',
          value: sibling.defaultValue,
          scope: { kind: 'bill', split: 'by_size' },
        });
        data.studentDiscounts.push({
          id: newId(),
          studentId,
          discountTypeId: sibling.id,
          splitMethod: 'by_size',
          ...setup,
        });
      }
      const optional: BillLineInput[] = [];
      for (const [item, chance] of [
        [bus, 0.25],
        [lunch, 0.2],
      ] as const) {
        if (random.next() < chance) {
          optional.push({
            feeItemId: item.id,
            description: item.name,
            amountKobo: optionalPrices.get(item.id) as bigint,
            kind: 'optional',
            priority: item.priority,
            discountable: item.discountable,
          });
          data.studentOptionalItems.push({
            id: newId(),
            studentId,
            feeItemId: item.id,
            termId: firstTermId,
            ...setup,
          });
        }
      }
      seedStudents.push({
        id: studentId,
        admissionNo,
        classId,
        level,
        payerName: guardianName,
        discounts,
        optional,
      });
    });
  }

  // A few children of staff get half their tuition off, and one student has a scholarship.
  const onlyChildren = seedStudents.filter((student) => student.discounts.length === 0);
  for (const student of onlyChildren.slice(0, 3)) {
    student.discounts.push({
      discountTypeId: staffChild.id,
      description: 'Staff child',
      valueKind: 'percent',
      value: staffChild.defaultValue,
      scope: { kind: 'item', feeItemId: tuition.id },
    });
    data.studentDiscounts.push({
      id: newId(),
      studentId: student.id,
      discountTypeId: staffChild.id,
      feeItemId: tuition.id,
      approvedBy: adminId,
      ...setup,
    });
  }
  const scholar = onlyChildren[3] as SeedStudent;
  scholar.discounts.push({
    discountTypeId: scholarship.id,
    description: 'Scholarship',
    valueKind: 'fixed',
    value: scholarship.defaultValue,
    scope: { kind: 'bill', split: 'priority_first' },
  });
  data.studentDiscounts.push({
    id: newId(),
    studentId: scholar.id,
    discountTypeId: scholarship.id,
    splitMethod: 'priority_first',
    approvedBy: adminId,
    ...setup,
  });

  // Bills for First Term (rules §4, §5, §9), posted to each student's ledger.
  const entriesOf = new Map<string, LedgerEntry[]>();
  const totalDue = new Map<string, bigint>();
  const approvedAt = new Date('2026-09-07T10:00:00Z');
  const addEntry = (
    studentId: string,
    draft: LedgerEntryDraft,
    extra: {
      sourceType: string | null;
      sourceId: string | null;
      createdBy: string;
      deviceId: string;
    },
    id = newId(),
  ) => {
    const entry: LedgerEntry = { id, ...draft };
    entriesOf.set(studentId, [...(entriesOf.get(studentId) ?? []), entry]);
    const row = {
      id,
      studentId,
      termId: draft.termId,
      entryType: draft.entryType,
      amountKobo: draft.amountKobo,
      postedOn: draft.postedOn,
      feeItemId: draft.feeItemId ?? null,
      reversesEntryId: draft.reversesEntryId ?? null,
      reason: draft.reason ?? null,
      ...extra,
    };
    (draft.entryType === 'reversal' ? data.reversalEntries : data.ledgerEntries).push(row);
    return entry;
  };

  seedStudents.forEach((student, index) => {
    const bill = buildBill({
      compulsory: compulsoryLines.get(student.classId) ?? [],
      optional: student.optional,
      oneOff: [],
      discounts: student.discounts,
      broughtForwardKobo: 0n,
    });
    const billId = newId();
    data.bills.push({
      id: billId,
      studentId: student.id,
      termId: firstTermId,
      classId: student.classId,
      broughtForwardKobo: bill.broughtForwardKobo,
      netKobo: bill.netKobo,
      generatedAt: approvedAt,
      billNo: `B-2026T1-${String(index + 1).padStart(4, '0')}`,
      ...setup,
    });
    totalDue.set(student.id, bill.totalDueKobo);

    // billEntries gives the charges in bill order, then one discount entry per item reduced.
    const drafts = billEntries(bill, { termId: firstTermId, postedOn: BILLED_ON });
    const charges = drafts.filter((draft) => draft.entryType === 'charge');
    const discountDrafts = drafts.filter((draft) => draft.entryType === 'discount');
    for (const draft of charges) {
      const lineId = newId();
      const entry = addEntry(student.id, draft, {
        sourceType: 'bill_line',
        sourceId: lineId,
        ...setup,
      });
      data.billLines.push({
        id: lineId,
        billId,
        feeItemId: draft.feeItemId as string,
        description: bill.charges[draft.lineOrder as number]?.description as string,
        amountKobo: draft.amountKobo,
        lineKind: 'charge',
        ledgerEntryId: entry.id,
        ...setup,
      });
    }
    for (const draft of discountDrafts) {
      const lineId = newId();
      const entry = addEntry(student.id, draft, {
        sourceType: 'bill_line',
        sourceId: lineId,
        ...setup,
      });
      const discount = bill.discounts.find(
        (applied) => applied.discountTypeId === draft.discountTypeId,
      );
      data.billLines.push({
        id: lineId,
        billId,
        feeItemId: draft.feeItemId as string,
        description: discount?.description as string,
        amountKobo: -draft.amountKobo,
        lineKind: 'discount',
        discountTypeId: draft.discountTypeId as string,
        ledgerEntryId: entry.id,
        ...setup,
      });
    }
    if (needsDiscountApproval(bill)) {
      data.approvals.push({
        id: newId(),
        kind: 'discount',
        entityType: 'bills',
        entityId: billId,
        requestedBy: accountantIds[0] as string,
        requestedAt: approvedAt,
        status: 'approved',
        decidedBy: adminId,
        decidedAt: approvedAt,
        ...setup,
      });
    }
  });

  // Payments: most pay in full, some in two goes, some in part, some not yet.
  const banks = [gtbank, gtbank, gtbank, gtbank, gtbank, access, access, access, zenith, zenith];
  const usedReferences = new Set<string>();
  const newReference = (prefix: string, digits: number): string => {
    for (;;) {
      const reference = `${prefix}${String(random.int(10 ** (digits - 1), 10 ** digits - 1))}`;
      if (!usedReferences.has(reference)) {
        usedReferences.add(reference);
        return reference;
      }
    }
  };
  const plan = (student: SeedStudent, amountKobo: bigint, postedOn: string): PaymentPlan => {
    const roll = random.next();
    const method = roll < 0.7 ? 'bank_transfer' : roll < 0.9 ? 'cash' : 'pos';
    return {
      studentId: student.id,
      amountKobo,
      postedOn,
      method,
      moneyAccountId: method === 'cash' ? cashBox : method === 'pos' ? gtbank : random.pick(banks),
      reference:
        method === 'cash'
          ? null
          : method === 'pos'
            ? newReference('POS ', 6)
            : newReference('FT26', 8),
      payerName: student.payerName,
      deviceIndex: random.int(0, 2),
    };
  };

  const plans: PaymentPlan[] = [];
  // Kept aside for the stories below: one overpayment, and a payment put on the wrong student.
  const overpayer = seedStudents[10] as SeedStudent;
  const wrongStudent = seedStudents[20] as SeedStudent;
  const rightStudent = seedStudents[30] as SeedStudent;
  for (const student of seedStudents) {
    if (student === overpayer || student === wrongStudent || student === rightStudent) continue;
    const due = totalDue.get(student.id) as bigint;
    const roll = random.next();
    if (roll < 0.5) {
      plans.push(plan(student, due, weekdayBetween(random, PAYMENTS_FROM, '2026-09-30')));
    } else if (roll < 0.62) {
      const first = roundDownTo(percentOf(due, 6_000n), naira(1_000n));
      const firstOn = weekdayBetween(random, PAYMENTS_FROM, '2026-09-25');
      plans.push(plan(student, first, firstOn));
      plans.push(
        plan(student, due - first, weekdayBetween(random, addDays(firstOn, 14), PAYMENTS_TO)),
      );
    } else if (roll < 0.85) {
      const part = roundDownTo(percentOf(due, BigInt(random.int(4, 8)) * 1_000n), naira(5_000n));
      plans.push(plan(student, part, weekdayBetween(random, PAYMENTS_FROM, PAYMENTS_TO)));
    }
  }
  // Paid ₦25,000 more than the bill: the student is left in credit (rules §7).
  plans.push(
    plan(overpayer, (totalDue.get(overpayer.id) as bigint) + naira(25_000n), '2026-09-15'),
  );
  // Recorded on the wrong student, reversed three days later and recorded on the right one.
  const misposted = plan(rightStudent, totalDue.get(rightStudent.id) as bigint, '2026-10-05');
  misposted.method = 'bank_transfer';
  misposted.moneyAccountId = gtbank;
  misposted.reference = newReference('FT26', 8);
  plans.push({
    ...misposted,
    studentId: wrongStudent.id,
    wrongStudent: { rightStudentAdmissionNo: rightStudent.admissionNo },
  });
  plans.push({
    ...misposted,
    postedOn: '2026-10-08',
    overrideReason: `Same transfer, first recorded on ${wrongStudent.admissionNo} by mistake and reversed.`,
  });

  // Receipts are numbered per device in the order they were issued (rules §6).
  plans.sort((a, b) => a.postedOn.localeCompare(b.postedOn));
  let mispostedPayment: {
    entry: LedgerEntry;
    paymentId: string;
    movementId: string;
    deviceIndex: number;
  } | null = null;
  for (const payment of plans) {
    const device = {
      createdBy: accountantIds[payment.deviceIndex] as string,
      deviceId: deviceIds[payment.deviceIndex] as string,
    };
    const reference = must(
      checkDuplicateReference({
        moneyAccountId: payment.moneyAccountId,
        reference: payment.reference ?? '',
        existing: data.payments.map((saved) => ({
          moneyAccountId: saved.moneyAccountId,
          referenceNormalized: saved.referenceNormalized ?? '',
        })),
        overrideReason: payment.overrideReason ?? null,
      }),
    );
    const paymentId = newId();
    const entry = addEntry(
      payment.studentId,
      must(
        paymentEntry({
          amountKobo: payment.amountKobo,
          postedOn: payment.postedOn,
          termId: firstTermId,
        }),
      ),
      { sourceType: 'payment', sourceId: paymentId, ...device },
    );
    const sequence = nextSeq[payment.deviceIndex] as number;
    nextSeq[payment.deviceIndex] = sequence + 1;
    data.payments.push({
      id: paymentId,
      studentId: payment.studentId,
      ledgerEntryId: entry.id,
      amountKobo: payment.amountKobo,
      postedOn: payment.postedOn,
      method: payment.method,
      moneyAccountId: payment.moneyAccountId,
      reference: payment.reference,
      referenceNormalized: payment.reference === null ? null : reference.referenceNormalized,
      receiptNo: formatReceiptNo(prefixes[payment.deviceIndex] as string, sequence),
      payerName: payment.payerName,
      duplicateOverrideReason: reference.overrideReason,
      ...device,
    });
    const movementId = newId();
    data.cashMovements.push({
      id: movementId,
      moneyAccountId: payment.moneyAccountId,
      direction: 'in',
      amountKobo: payment.amountKobo,
      postedOn: payment.postedOn,
      sourceType: 'payment',
      sourceId: paymentId,
      ...device,
    });
    if (payment.wrongStudent)
      mispostedPayment = { entry, paymentId, movementId, deviceIndex: payment.deviceIndex };
  }

  // The reversal (rules §8), approved by the Admin as a payment reversal needs.
  if (mispostedPayment === null) throw new Error('The wrong-student payment was not made.');
  const reversedOn = '2026-10-08';
  const reason = `Recorded on the wrong student. It belongs to ${rightStudent.admissionNo}.`;
  const reversal = must(
    reverseEntry({
      original: mispostedPayment.entry,
      studentEntries: entriesOf.get(wrongStudent.id) ?? [],
      reason,
      postedOn: reversedOn,
      openTermId: firstTermId,
      termStatus,
    }),
  );
  const reverser = {
    createdBy: accountantIds[mispostedPayment.deviceIndex] as string,
    deviceId: deviceIds[mispostedPayment.deviceIndex] as string,
  };
  const reversalEntry = addEntry(wrongStudent.id, reversal.entry, {
    sourceType: 'payment',
    sourceId: mispostedPayment.paymentId,
    ...reverser,
  });
  data.cashReversals.push({
    id: newId(),
    moneyAccountId: gtbank,
    direction: 'out',
    amountKobo: reversal.entry.amountKobo,
    postedOn: reversedOn,
    sourceType: 'payment',
    sourceId: mispostedPayment.paymentId,
    reversesMovementId: mispostedPayment.movementId,
    ...reverser,
  });
  const decidedAt = new Date(`${reversedOn}T11:30:00Z`);
  const approvalId = newId();
  data.approvals.push({
    id: approvalId,
    kind: 'reversal',
    entityType: 'ledger_entries',
    entityId: mispostedPayment.entry.id,
    requestedBy: reverser.createdBy,
    requestedAt: new Date(`${reversedOn}T09:15:00Z`),
    status: 'approved',
    decidedBy: reversal.approver === 'admin' ? adminId : proprietorId,
    decidedAt,
    ...reverser,
  });
  data.auditLog.push(
    {
      id: newId(),
      userId: reverser.createdBy,
      action: 'reverse',
      entityType: 'ledger_entries',
      entityId: reversalEntry.id,
      after: {
        reverses_entry_id: mispostedPayment.entry.id,
        amount_kobo: reversalEntry.amountKobo.toString(),
      },
      reason,
      ...reverser,
    },
    {
      id: newId(),
      userId: adminId,
      action: 'approve',
      entityType: 'approvals',
      entityId: approvalId,
      reason,
      createdBy: adminId,
      deviceId: deviceIds[0] as string,
    },
  );

  // Which charges each payment paid for (rules §6), rebuilt from each student's ledger.
  const paymentOfEntry = new Map(
    data.payments.map((payment) => [payment.ledgerEntryId, payment.id as string]),
  );
  for (const entries of entriesOf.values()) {
    const result = allocate({ entries, termRank, feeItemPriority });
    const totals = new Map<string, bigint>();
    for (const allocation of result.allocations) {
      const paymentId = paymentOfEntry.get(allocation.fromEntryId);
      if (paymentId === undefined) continue;
      const key = `${paymentId}|${allocation.toEntryId}`;
      totals.set(key, (totals.get(key) ?? 0n) + allocation.amountKobo);
    }
    for (const [key, amountKobo] of totals) {
      const [paymentId, chargeEntryId] = key.split('|') as [string, string];
      data.paymentAllocations.push({ id: newId(), paymentId, chargeEntryId, amountKobo, ...setup });
    }
  }

  buildMoneyRecords(data, {
    accounts: { gtbank, access, zenith, cashBox },
    adminId,
    accountantIds,
    deviceIds,
  });

  // Devices, now that each knows its next receipt number.
  data.devices.push(
    ...accountantIds.map((userId, index) => ({
      id: deviceIds[index] as string,
      userId,
      name: `Office PC ${prefixes[index] as string}`,
      receiptPrefix: prefixes[index] as string,
      receiptNextSeq: nextSeq[index] as number,
      lastSyncedAt: new Date('2026-11-30T16:00:00Z'),
    })),
    {
      id: proprietorPhoneId,
      userId: proprietorId,
      name: "Proprietor's phone",
      receiptPrefix: null,
    },
    { id: newId(), userId: adminId, name: 'Head accountant laptop', receiptPrefix: null },
  );

  data.staff.push(...buildStaff(random, setup));
  buildPay(data, setup);
  buildStockAndAssets(data, setup);
  // Three JSS 2 students as the import brings them: no parent on record, because the old
  // system has none (John, 2 Jan 2027). Parent details (docs/04 A1) has someone to find.
  leaveWithoutParents(data, classIds[LEVELS.indexOf('JSS 2')] as string, 3);
  return data;
}

/** The last few only children of a class lose their parent, as imported students come. */
function leaveWithoutParents(data: SeedData, classId: string, howMany: number): void {
  const children = new Map<string, number>();
  for (const link of data.studentGuardians) {
    children.set(link.guardianId, (children.get(link.guardianId) ?? 0) + 1);
  }
  const chosen = data.students
    .filter((student) => student.classId === classId)
    .sort((a, b) => b.admissionNo.localeCompare(a.admissionNo))
    .map((student) => data.studentGuardians.find((link) => link.studentId === student.id))
    .filter((link) => link !== undefined && children.get(link.guardianId) === 1)
    .slice(0, howMany);
  const students = new Set(chosen.map((link) => link!.studentId));
  const guardians = new Set(chosen.map((link) => link!.guardianId));
  data.studentGuardians = data.studentGuardians.filter((link) => !students.has(link.studentId));
  data.guardians = data.guardians.filter((guardian) => !guardians.has(guardian.id as string));
}

/**
 * Uniforms, books and sportswear on the shelf at the start of the session, and the school's
 * main assets (rules §13 and §14). Sportswear starts low, so the "Low" flag shows. Useful lives
 * are the ones John confirmed on 6 Dec 2026.
 */
function buildStockAndAssets(data: SeedData, setup: { createdBy: string; deviceId: string }): void {
  const OPENED_ON = '2026-09-01';
  const items: readonly [string, string, string, string, bigint, number, bigint, number][] = [
    // sku, name, category, unit, selling naira, opening qty, unit cost naira, low at
    ['UNI-SH10', 'Shirt, size 10', 'Uniforms', 'piece', 5_000n, 40, 3_000n, 10],
    ['UNI-SH12', 'Shirt, size 12', 'Uniforms', 'piece', 5_500n, 30, 3_200n, 10],
    ['UNI-TR10', 'Trousers, size 10', 'Uniforms', 'piece', 6_000n, 25, 3_800n, 8],
    ['SPT-SET', 'Sportswear set', 'Sportswear', 'set', 7_500n, 3, 4_500n, 10],
    ['BK-EX10', 'Exercise books, pack of 10', 'Exercise books', 'pack', 2_500n, 120, 1_600n, 30],
    ['BK-MTH1', 'Mathematics textbook, JSS 1', 'Textbooks', 'copy', 4_500n, 20, 3_000n, 5],
  ];
  for (const [sku, name, category, unit, price, qty, cost, lowAt] of items) {
    const feeItemId = newId();
    const itemId = newId();
    const total = BigInt(qty) * cost * 100n;
    const after = receiveStock(EMPTY_STOCK, BigInt(qty), total);
    data.feeItems.push({
      id: feeItemId,
      name,
      kind: 'stock',
      priority: DEFAULT_FEE_ITEM_PRIORITY.one_off_items,
      discountable: false,
      ...setup,
    });
    data.inventoryItems.push({
      id: itemId,
      sku,
      name,
      category,
      unit,
      sellingPriceKobo: price * 100n,
      reorderLevel: lowAt,
      qtyOnHand: qty,
      avgCostKobo: formatAvgCost(after.avgCost4),
      feeItemId,
      ...setup,
    });
    data.stockMovements.push({
      id: newId(),
      itemId,
      movementType: 'opening',
      qty,
      unitCostKobo: cost * 100n,
      totalCostKobo: total,
      postedOn: OPENED_ON,
      reason: 'Opening stock',
      avgCostAfter: formatAvgCost(after.avgCost4),
      qtyAfter: qty,
      ...setup,
    });
  }

  const categories = new Map<string, string>();
  for (const [name, tagCode, usefulLifeYears, depreciates] of [
    ['Buildings', 'DHC-BLD', 50, true],
    ['Vehicles', 'DHC-BUS', 5, true],
    ['Generators', 'DHC-GEN', 5, true],
    ['Computers', 'DHC-CMP', 3, true],
    ['Furniture', 'DHC-FUR', 5, true],
    ['Lab equipment', 'DHC-LAB', 5, true],
    // Land never loses value; the life is kept only because every category has one.
    ['Land', 'DHC-LND', 50, false],
  ] as const) {
    const id = newId();
    categories.set(name, id);
    data.assetCategories.push({ id, name, tagCode, usefulLifeYears, depreciates, ...setup });
    // What an expense marked "This is an asset" is filed under (rules §12).
    data.expenseCategories.push({
      id: newId(),
      name,
      isCapital: true,
      assetCategoryId: id,
      ...setup,
    });
  }
  const asset = (
    tagCode: string,
    name: string,
    categoryName: string,
    purchasedOn: string,
    costNaira: bigint,
    residualNaira: bigint,
    usefulLifeYears: number,
    location: string,
    responsiblePerson: string,
  ) =>
    data.assets.push({
      id: newId(),
      tagCode,
      name,
      categoryId: categories.get(categoryName) as string,
      purchasedOn,
      costKobo: costNaira * 100n,
      residualKobo: residualNaira * 100n,
      usefulLifeYears,
      location,
      responsiblePerson,
      ...setup,
    });
  asset(
    'DHC-LND-A001',
    'School land, 2 plots',
    'Land',
    '2010-06-01',
    20_000_000n,
    0n,
    50,
    'Main campus',
    'Proprietor',
  );
  asset(
    'DHC-BLD-A001',
    'Main classroom block',
    'Buildings',
    '2012-01-10',
    150_000_000n,
    0n,
    50,
    'Main campus',
    'Proprietor',
  );
  asset(
    'DHC-BUS-A001',
    'School bus, 18 seats',
    'Vehicles',
    '2024-01-10',
    18_000_000n,
    2_000_000n,
    5,
    'Car park',
    'Head driver',
  );
  // Worked example G (rules §14).
  asset(
    'DHC-GEN-A001',
    'Generator, 60 kVA',
    'Generators',
    '2026-03-15',
    4_800_000n,
    300_000n,
    5,
    'Generator house',
    'Bursar',
  );
  asset(
    'DHC-CMP-A001',
    "Laptop, bursar's office",
    'Computers',
    '2025-09-01',
    450_000n,
    0n,
    3,
    "Bursar's office",
    'Bursar',
  );
  asset(
    'DHC-FUR-A001',
    'Desks and chairs, JSS 1A (40)',
    'Furniture',
    '2023-08-20',
    1_200_000n,
    0n,
    5,
    'JSS 1A',
    'Class teacher',
  );
  asset(
    'DHC-LAB-A001',
    'Microscopes (10)',
    'Lab equipment',
    '2025-01-15',
    900_000n,
    50_000n,
    5,
    'Science lab',
    'Lab attendant',
  );
}

const STAFF_ROLES: readonly [string, 'teaching' | 'non_teaching'][] = [
  ['Principal', 'teaching'],
  ['Vice Principal (Academics)', 'teaching'],
  ['Mathematics teacher', 'teaching'],
  ['Mathematics teacher', 'teaching'],
  ['English teacher', 'teaching'],
  ['English teacher', 'teaching'],
  ['Basic Science teacher', 'teaching'],
  ['Physics teacher', 'teaching'],
  ['Chemistry teacher', 'teaching'],
  ['Biology teacher', 'teaching'],
  ['Civic Education teacher', 'teaching'],
  ['Economics teacher', 'teaching'],
  ['Igbo teacher', 'teaching'],
  ['Yoruba teacher', 'teaching'],
  ['Computer Studies teacher', 'teaching'],
  ['Agricultural Science teacher', 'teaching'],
  ['Fine Art teacher', 'teaching'],
  ['Librarian', 'non_teaching'],
  ['Bursar', 'non_teaching'],
  ['Secretary', 'non_teaching'],
  ['Driver', 'non_teaching'],
  ['Driver', 'non_teaching'],
  ['Security', 'non_teaching'],
  ['Security', 'non_teaching'],
  ['Cleaner', 'non_teaching'],
];

// Monthly basic pay by role, in naira; housing is 40% of it and transport 20%.
const BASIC_NAIRA: Record<string, bigint> = {
  Principal: 350_000n,
  'Vice Principal (Academics)': 260_000n,
  Librarian: 110_000n,
  Bursar: 150_000n,
  Secretary: 100_000n,
  Driver: 70_000n,
  Security: 60_000n,
  Cleaner: 50_000n,
};
const TEACHER_BASIC_NAIRA = 140_000n;

/**
 * The usual Nigerian pay setup (rules §11). The PAYE table ships empty: the school enters
 * the current bands, and the payroll cannot be submitted until it does.
 */
function buildPay(data: SeedData, setup: { createdBy: string; deviceId: string }): void {
  const tableId = newId();
  data.taxBandTables.push({
    id: tableId,
    name: 'PAYE',
    effectiveFrom: '2026-01-01',
    bands: [],
    reliefs: [],
    ...setup,
  });
  const component = (
    name: string,
    kind: 'earning' | 'deduction' | 'employer_contribution',
    calc: 'fixed' | 'percent_of' | 'band_table' | 'loan',
    extra: Partial<Row<typeof schema.payComponents>> = {},
  ) => {
    const row = { id: newId(), name, kind, calc, ...extra, ...setup };
    data.payComponents.push(row);
    return row.id;
  };
  const basic = component('Basic', 'earning', 'fixed');
  const housing = component('Housing', 'earning', 'fixed');
  const transport = component('Transport', 'earning', 'fixed');
  const earnings = [basic, housing, transport];
  component('Pension', 'deduction', 'percent_of', {
    percentBp: 800,
    appliesTo: earnings,
    isStatutory: true,
  });
  component('PAYE', 'deduction', 'band_table', {
    bandTableId: tableId,
    appliesTo: earnings,
    isStatutory: true,
  });
  component('Loan repayments', 'deduction', 'loan');
  const cooperative = component('Cooperative', 'deduction', 'fixed');
  component('Employer pension', 'employer_contribution', 'percent_of', {
    percentBp: 1000,
    appliesTo: earnings,
    isStatutory: true,
  });

  const kobo = (naira: bigint) => naira * 100n;
  data.staff.forEach((person, index) => {
    const basicNaira = BASIC_NAIRA[person.roleTitle ?? ''] ?? TEACHER_BASIC_NAIRA;
    const amounts: [string, bigint][] = [
      [basic, basicNaira],
      [housing, (basicNaira * 40n) / 100n],
      [transport, (basicNaira * 20n) / 100n],
    ];
    // Teachers belong to the staff cooperative.
    if (person.staffType === 'teaching') amounts.push([cooperative, 5_000n]);
    for (const [payComponentId, naira] of amounts) {
      data.staffPayComponents.push({
        id: newId(),
        staffId: person.id,
        payComponentId,
        amountKobo: kobo(naira),
        enabled: true,
        effectiveFromMonth: '2026-09-01',
        ...setup,
      });
    }
    // Two people are repaying money the school lent them.
    if (index === 3) {
      data.staffLoans.push({
        id: newId(),
        staffId: person.id,
        kind: 'loan',
        reason: 'Rent',
        principalKobo: kobo(120_000n),
        monthlyRepaymentKobo: kobo(20_000n),
        startMonth: '2026-12-01',
        balanceKobo: kobo(120_000n),
        ...setup,
      });
    }
    if (index === 20) {
      data.staffLoans.push({
        id: newId(),
        staffId: person.id,
        kind: 'advance',
        reason: 'Hospital bill',
        principalKobo: kobo(30_000n),
        monthlyRepaymentKobo: kobo(15_000n),
        startMonth: '2026-12-01',
        balanceKobo: kobo(30_000n),
        ...setup,
      });
    }
  });
}

/** About 25 staff. Bank account numbers, pension PINs and tax ids stay empty until encryption is built. */
function buildStaff(
  random: ReturnType<typeof randomSource>,
  setup: { createdBy: string; deviceId: string },
): SeedData['staff'] {
  const banks = ['GTBank', 'Access Bank', 'Zenith Bank', 'First Bank', 'UBA'];
  return STAFF_ROLES.map(([roleTitle, staffType], index) => {
    const woman = random.next() < 0.5;
    const fullName = `${random.pick(woman ? GIRLS : BOYS)} ${random.pick(SURNAMES)}`;
    return {
      id: newId(),
      staffNo: `DHS-${String(index + 1).padStart(3, '0')}`,
      fullName,
      phone: `0700 000 ${String(random.int(1000, 9999))}`,
      roleTitle,
      staffType,
      employedOn: `${random.int(2014, 2026)}-0${random.int(1, 9)}-01`,
      bankName: random.pick(banks),
      bankAccountName: fullName,
      ...setup,
    };
  });
}
