import {
  COLLEGE,
  parentsFromSheet,
  studentsFromSheet,
  type StudentDetailsInput,
} from '@divhelp/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LocalDb } from './db.js';
import { SyncEngine } from './engine.js';
import { recordPayment } from './payments.js';
import { receiptsRecordedOn } from './receipts.js';
import { insertRow } from './schema.js';
import {
  acknowledgeRefusedEdit,
  addStudent,
  addParents,
  addStudents,
  editStudent,
  FormProblems,
  parentSheetStudents,
  searchStudents,
  sendStudentAgain,
  sheetContext,
  studentAccount,
  suggestAdmissionNo,
  todaySummary,
} from './students.js';
import { asPcA, FakeServer, firstPage, IDS, memoryDb, serverRow } from './test-support.js';

let db: LocalDb;
let server: FakeServer;
let engine: SyncEngine;
let clock: Date;
const ada = { userId: IDS.ada, deviceId: IDS.device };

const CLASS = '0190a000-0000-7000-8000-00000000c1a5';
const GUARDIAN = '0190a000-0000-7000-8000-00000000a0a1';
const BILL = '0190a000-0000-7000-8000-00000000b111';

const form = (overrides: Partial<StudentDetailsInput> = {}): StudentDetailsInput => ({
  admissionNo: 'DHC/2026/002',
  firstName: 'Chidera',
  middleName: '',
  lastName: 'Okafor',
  gender: 'female',
  dateOfBirth: '',
  classId: CLASS,
  admittedOn: '2026-11-30',
  guardianName: 'Ngozi Okafor',
  guardianRelationship: 'Mother',
  guardianPhone: '0803 000 0000',
  ...overrides,
});

/** Amaka's First Term bill: tuition and books, with the books charge from firstPage. */
function billPage() {
  return {
    tables: [
      {
        name: 'classes',
        rows: [
          serverRow('classes', {
            id: CLASS,
            name: 'JSS 2',
            school_id: COLLEGE.id,
            arm: 'A',
            level_order: '2',
            is_active: 'true',
          }),
        ],
      },
      {
        name: 'academic_sessions',
        rows: [
          serverRow('academic_sessions', {
            id: '0190a000-0000-7000-8000-00000000e5e5',
            name: '2026/2027',
          }),
        ],
      },
      {
        name: 'terms',
        rows: [
          serverRow('terms', {
            id: IDS.term,
            name: 'first',
            status: 'open',
            session_id: '0190a000-0000-7000-8000-00000000e5e5',
            starts_on: '2026-09-07',
          }),
        ],
      },
      {
        name: 'students',
        rows: [
          serverRow('students', {
            id: IDS.amaka,
            admission_no: 'DHC/2026/001',
            first_name: 'Amaka',
            last_name: 'Obi',
            class_id: CLASS,
            status: 'active',
            balance_kobo: '15000000',
          }),
        ],
      },
      {
        name: 'guardians',
        rows: [
          serverRow('guardians', {
            id: GUARDIAN,
            full_name: 'Grace Obi',
            phone: '0803 222 3333',
            relationship: 'Mother',
          }),
        ],
      },
      {
        name: 'student_guardians',
        rows: [
          serverRow('student_guardians', {
            id: '0190a000-0000-7000-8000-00000000a0a2',
            student_id: IDS.amaka,
            guardian_id: GUARDIAN,
            is_primary: 'true',
          }),
        ],
      },
      {
        name: 'bills',
        rows: [serverRow('bills', { id: BILL, student_id: IDS.amaka, term_id: IDS.term })],
      },
      {
        name: 'bill_lines',
        rows: [
          serverRow('bill_lines', {
            id: '0190a000-0000-7000-8000-00000000b112',
            bill_id: BILL,
            description: 'Tuition',
            amount_kobo: '15000000',
            line_kind: 'charge',
            ledger_entry_id: IDS.charge,
          }),
        ],
      },
      {
        name: 'ledger_entries',
        rows: [
          serverRow('ledger_entries', {
            id: IDS.charge,
            student_id: IDS.amaka,
            term_id: IDS.term,
            entry_type: 'charge',
            amount_kobo: '15000000',
            posted_on: '2026-09-07',
          }),
        ],
      },
    ],
    removed: [],
    cursor: 'c2',
    more: false,
  };
}

beforeEach(async () => {
  db = await memoryDb();
  await asPcA(db);
  server = new FakeServer();
  clock = new Date('2026-11-30T09:00:00Z');
  engine = new SyncEngine(db, server, () => clock);
  server.pages.push(firstPage(), billPage());
  await engine.syncNow();
  await engine.syncNow();
});

const queue = () => db.all('SELECT action, status, reason, payload FROM _queue ORDER BY seq');

describe('search (docs/04 A1)', () => {
  it('finds a student by any part of their name, in any order, or by admission number', async () => {
    await addStudent(db, form(), ada, clock);
    expect((await searchStudents(db, 'okafor chi')).map((hit) => hit.name)).toEqual([
      'Chidera Okafor',
    ]);
    const [byNumber] = await searchStudents(db, 'dhc/2026/001');
    expect(byNumber).toMatchObject({
      name: 'Amaka Obi',
      className: 'JSS 2A',
      balanceKobo: 15_000_000n,
    });
    expect(await searchStudents(db, '   ')).toEqual([]);
    // A % typed in the box is a character, not a wildcard.
    expect(await searchStudents(db, '%')).toEqual([]);
  });

  it('puts an exact admission number first', async () => {
    await addStudent(db, form({ admissionNo: 'DHC/2026/0010', firstName: 'Dhc' }), ada, clock);
    await addStudent(
      db,
      form({ admissionNo: 'DHC/2026/001X'.replace('X', '1'), firstName: 'Ifeoma' }),
      ada,
      clock,
    );
    const hits = await searchStudents(db, 'DHC/2026/0011');
    expect(hits[0]?.admissionNo).toBe('DHC/2026/0011');
  });

  it('answers within 100 ms for 2,000 students (prompt 07)', async () => {
    const rows = Array.from({ length: 2000 }, (_, index) =>
      insertRow('students', {
        id: `0190b000-0000-7000-8000-${String(index).padStart(12, '0')}`,
        admission_no: `DHC/2025/${String(index).padStart(4, '0')}`,
        first_name: ['Chidera', 'Tunde', 'Ifeoma', 'Bola', 'Emeka'][index % 5] as string,
        last_name: `Surname${index}`,
        class_id: CLASS,
        status: 'active',
        balance_kobo: BigInt(index * 1000),
      }),
    );
    await db.batch(rows);
    await searchStudents(db, 'warm up');
    const started = performance.now();
    const hits = await searchStudents(db, 'ife sur');
    expect(performance.now() - started).toBeLessThan(100);
    expect(hits.length).toBeGreaterThan(0);
  });
});

describe('the student account (docs/04 A2)', () => {
  it("shows this term's bill with paid and remaining per line, and the history newest first", async () => {
    await recordPayment(
      db,
      {
        studentId: IDS.amaka,
        amountKobo: 5_000_000n,
        postedOn: '2026-11-30',
        method: 'bank_transfer',
        moneyAccountId: IDS.bank,
        reference: 'FT123',
      },
      ada,
      clock,
    );
    const account = await studentAccount(db, IDS.amaka);
    expect(account).toMatchObject({
      name: 'Amaka Obi',
      className: 'JSS 2A',
      balanceKobo: 10_000_000n,
      guardian: { fullName: 'Grace Obi', phone: '0803 222 3333' },
      term: { label: 'First Term 2026/2027' },
      bill: [
        {
          description: 'Tuition',
          netKobo: 15_000_000n,
          paidKobo: 5_000_000n,
          outstandingKobo: 10_000_000n,
        },
      ],
    });
    expect(account?.history.map((row) => [row.kind, row.amountKobo, row.receiptNo])).toEqual([
      ['Payment', -5_000_000n, 'A-000001'],
      ['Bill', 15_000_000n, null],
    ]);
    expect(account?.history[0]?.detail).toBe('Bank transfer · GTBank Fees · FT123');

    // The breakdown for parents: what is still unpaid, and this session's payments.
    expect(account?.owed).toEqual({
      owedKobo: 10_000_000n,
      otherKobo: 0n,
      terms: [
        {
          termId: IDS.term,
          label: 'First Term 2026/2027',
          owedKobo: 10_000_000n,
          lines: [
            {
              entryId: IDS.charge,
              description: 'Tuition',
              netKobo: 15_000_000n,
              paidKobo: 5_000_000n,
              outstandingKobo: 10_000_000n,
            },
          ],
        },
      ],
    });
    expect(account?.sessionPayments).toMatchObject([
      {
        postedOn: '2026-11-30',
        receiptNo: 'A-000001',
        method: 'Bank transfer',
        amountKobo: 5_000_000n,
      },
    ]);
  });

  it('finds every receipt recorded on a day, for Print receipts for a day', async () => {
    const pay = (reference: string) =>
      recordPayment(
        db,
        {
          studentId: IDS.amaka,
          amountKobo: 1_000_000n,
          postedOn: '2026-11-28',
          method: 'bank_transfer',
          moneyAccountId: IDS.bank,
          reference,
        },
        ada,
        clock,
      );
    await pay('FT1');
    await pay('FT2');
    clock = new Date('2026-12-01T12:00:00Z');
    await pay('FT3');
    // Recorded on 30 November, though dated 28 November.
    const day = await receiptsRecordedOn(db, '2026-11-30');
    expect(day.map((receipt) => [receipt.receiptNo, receipt.reference])).toEqual([
      ['A-000001', 'FT1'],
      ['A-000002', 'FT2'],
    ]);
    expect(await receiptsRecordedOn(db, '2026-11-29')).toEqual([]);
  });

  it('is null for a student this PC does not have', async () => {
    expect(await studentAccount(db, '0190a000-0000-7000-8000-000000000999')).toBeNull();
  });
});

describe('today (docs/04 A1)', () => {
  it("counts only this accountant's payments since midnight", async () => {
    const pay = (amountKobo: bigint, saver = ada) =>
      recordPayment(
        db,
        {
          studentId: IDS.amaka,
          amountKobo,
          postedOn: '2026-11-30',
          method: 'cash',
          moneyAccountId: IDS.bank,
          reference: '',
        },
        saver,
        clock,
      );
    await pay(1_000_000n);
    await pay(250_050n);
    await pay(9_900_000n, { userId: '0190a000-0000-7000-8000-0000000000a2', deviceId: IDS.device });
    expect(await todaySummary(db, IDS.ada, clock)).toEqual({ count: 2, totalKobo: 1_250_050n });
    const tomorrow = new Date(clock.getTime() + 24 * 3600_000);
    expect(await todaySummary(db, IDS.ada, tomorrow)).toEqual({ count: 0, totalKobo: 0n });
  });
});

describe('Add student, offline', () => {
  it('saves the student and their parent on this PC and queues one action for the server', async () => {
    const { studentId } = await addStudent(db, form(), ada, clock);
    const account = await studentAccount(db, studentId);
    expect(account).toMatchObject({
      name: 'Chidera Okafor',
      className: 'JSS 2A',
      balanceKobo: 0n,
      guardian: { fullName: 'Ngozi Okafor', phone: '0803 000 0000' },
    });
    const [queued] = await queue();
    expect(queued).toMatchObject({ action: 'student.add', status: 'waiting' });
    expect(JSON.parse(String(queued?.payload))).toMatchObject({
      studentId,
      termId: IDS.term,
      details: { admissionNo: 'DHC/2026/002', middleName: null },
    });
  });

  it("suggests the next number for the class's school, in the year the student joined", async () => {
    // John, 7 Dec 2026: the College's count carries on from DHC/2026/001, four digits.
    expect(await suggestAdmissionNo(db, { classId: CLASS, admittedOn: '2026-11-30' }, clock)).toBe(
      'DHC/2026/0002',
    );
    expect(await suggestAdmissionNo(db, { classId: CLASS, admittedOn: '2027-01-12' }, clock)).toBe(
      'DHC/2027/0002',
    );
    expect(await suggestAdmissionNo(db, { classId: '', admittedOn: '2026-11-30' }, clock)).toBe('');
  });

  it('says how to fix each problem, and refuses an admission number already used', async () => {
    await expect(
      addStudent(db, form({ firstName: '', guardianPhone: '123' }), ada, clock),
    ).rejects.toMatchObject({
      fields: {
        firstName: 'Enter the first name.',
        guardianPhone: 'Enter an 11-digit phone number, like 0803 000 0000.',
      },
    });
    const taken = addStudent(db, form({ admissionNo: 'dhc/2026/001' }), ada, clock);
    await expect(taken).rejects.toBeInstanceOf(FormProblems);
    await expect(taken).rejects.toMatchObject({
      fields: {
        admissionNo:
          'DHC/2026/001 is already used by Amaka Obi. The next free number is DHC/2026/0002.',
      },
    });
    expect(await queue()).toEqual([]);
  });
});

describe('Add from a sheet, offline (docs/04 A1)', () => {
  const header = [
    'Surname',
    'First name',
    'Gender',
    'Class',
    'Date joined',
    'Admission number',
    'Parent or guardian',
    'Parent phone',
  ];
  const sheet = [
    header,
    ['Bello', 'Musa', 'M', 'JSS 2A', '30/11/2026', '', 'Aisha Bello', '08031112222'],
    ['Eze', 'Ifeoma', 'F', 'jss2a', '30/11/2026', 'DHC/2026/0040', 'Peter Eze', '08032223333'],
  ];

  it('adds every student at once, each queued as if typed into Add student', async () => {
    const context = await sheetContext(db, '2026-11-30');
    const checked = studentsFromSheet(sheet, context);
    expect(checked.problems).toEqual([]);
    expect(
      await addStudents(
        db,
        checked.students.map((s) => s.details),
        ada,
        clock,
      ),
    ).toBe(2);
    const queued = await queue();
    expect(queued.map((row) => row.action)).toEqual(['student.add', 'student.add']);
    expect(queued.map((row) => JSON.parse(String(row.payload)).details.admissionNo)).toEqual([
      'DHC/2026/0041',
      'DHC/2026/0040',
    ]);
    expect((await searchStudents(db, 'bello musa'))[0]).toMatchObject({ className: 'JSS 2A' });
  });

  it('knows the students already at school, so the same sheet cannot go in twice', async () => {
    const context = await sheetContext(db, '2026-11-30');
    const { students } = studentsFromSheet(sheet, context);
    await addStudents(
      db,
      students.map((s) => s.details),
      ada,
      clock,
    );
    const again = studentsFromSheet(sheet, await sheetContext(db, '2026-11-30'));
    expect(again.students).toEqual([]);
    // Row 3 also has a number now in use: both problems are listed.
    expect(again.problems.map((problem) => problem.row)).toEqual([2, 3, 3]);
  });

  it('adds none when a number was used on this PC after the check', async () => {
    const checked = studentsFromSheet(sheet, await sheetContext(db, '2026-11-30'));
    await addStudent(db, form({ admissionNo: 'DHC/2026/0040' }), ada, clock);
    await expect(
      addStudents(
        db,
        checked.students.map((s) => s.details),
        ada,
        clock,
      ),
    ).rejects.toMatchObject({ code: 'number_taken' });
    expect(await queue()).toHaveLength(1);
  });
});

describe('Edit details, offline (docs/06 §8)', () => {
  const amakaForm = async (overrides: Partial<StudentDetailsInput>) => {
    const account = await studentAccount(db, IDS.amaka);
    return { ...account!.details, ...overrides };
  };

  it('sends only the fields that changed', async () => {
    const { changed } = await editStudent(
      db,
      IDS.amaka,
      await amakaForm({ guardianPhone: '08051112222', admittedOn: '2026-09-07' }),
      ada,
      clock,
    );
    expect(changed).toEqual(['admittedOn', 'guardianPhone']);
    const [queued] = await queue();
    expect(JSON.parse(String(queued?.payload))).toMatchObject({
      changes: { guardianPhone: '0805 111 2222', admittedOn: '2026-09-07' },
      guardianId: GUARDIAN,
    });
    expect((await studentAccount(db, IDS.amaka))?.guardian?.phone).toBe('0805 111 2222');
  });

  it('refuses a form with nothing changed', async () => {
    await expect(editStudent(db, IDS.amaka, await amakaForm({}), ada, clock)).rejects.toMatchObject(
      {
        code: 'no_changes',
      },
    );
  });

  it('keeps an edit not yet sent when a download brings the old row back', async () => {
    // The accountant saves an edit while a download is under way; the page still has the
    // server's old name. The edit is put back on top, and goes up on the next sync.
    const edit = await amakaForm({ firstName: 'Amarachi' });
    server.duringDownload = async () => {
      await editStudent(db, IDS.amaka, edit, ada, clock);
    };
    server.pages.push(billPage());
    await engine.syncNow();
    expect((await studentAccount(db, IDS.amaka))?.name).toBe('Amarachi Obi');
    expect((await queue()).map((row) => row.status)).toEqual(['waiting']);
  });

  it('puts the old value back when the server refuses the edit', async () => {
    server.answer = (entry) => ({
      id: entry.id,
      status: 'refused',
      reason: 'Admission number taken.',
    });
    await editStudent(db, IDS.amaka, await amakaForm({ admissionNo: 'DHC/2026/050' }), ada, clock);
    expect((await studentAccount(db, IDS.amaka))?.details.admissionNo).toBe('DHC/2026/050');
    await engine.syncNow();
    expect((await studentAccount(db, IDS.amaka))?.details.admissionNo).toBe('DHC/2026/001');
    expect((await queue())[0]).toMatchObject({
      status: 'refused',
      reason: 'Admission number taken.',
    });
    // An Admin marks it as seen: it leaves Needs attention, and only once.
    const [entry] = await db.all(`SELECT id FROM _queue WHERE action = 'student.edit'`);
    const id = String(entry?.id);
    await acknowledgeRefusedEdit(db, id);
    expect(await db.all(`SELECT resolved FROM _queue WHERE id = ?`, [id])).toEqual([
      { resolved: 1 },
    ]);
    await expect(acknowledgeRefusedEdit(db, id)).rejects.toMatchObject({ code: 'not_refused' });
  });
});

describe('a new student the server refused (docs/06 §4)', () => {
  it('an Admin gives another number; the student and the payment held back for them go again', async () => {
    server.answer = (entry) =>
      entry.action === 'student.add'
        ? {
            id: entry.id,
            status: 'refused',
            reason: 'Admission number DHC/2026/002 is already used.',
          }
        : { id: entry.id, status: 'accepted' };
    const { studentId } = await addStudent(db, form(), ada, clock);
    server.offline = true;
    await recordPayment(
      db,
      {
        studentId,
        amountKobo: 2_000_000n,
        postedOn: '2026-11-30',
        method: 'cash',
        moneyAccountId: IDS.bank,
        reference: '',
      },
      ada,
      clock,
    );
    server.offline = false;
    await engine.syncNow();
    expect((await queue()).map((row) => [row.action, row.status])).toEqual([
      ['student.add', 'refused'],
      ['payment.record', 'refused'],
    ]);
    // The student and the payment stay on this PC meanwhile.
    expect((await studentAccount(db, studentId))?.balanceKobo).toBe(-2_000_000n);

    await expect(
      sendStudentAgain(
        db,
        String((await db.all(`SELECT id FROM _queue WHERE action = 'student.add'`))[0]?.id),
        'DHC/2026/001',
        ada,
        clock,
      ),
    ).rejects.toBeInstanceOf(FormProblems);
    const [refused] = await db.all(`SELECT id FROM _queue WHERE action = 'student.add'`);
    server.answer = (entry) => ({ id: entry.id, status: 'accepted' });
    await sendStudentAgain(db, String(refused?.id), 'DHC/2026/003', ada, clock);
    await engine.syncNow();
    const sent = server.received.slice(-2);
    expect(sent.map((entry) => entry.action)).toEqual(['student.add', 'payment.record']);
    expect((sent[0]?.payload as { details: { admissionNo: string } }).details.admissionNo).toBe(
      'DHC/2026/003',
    );
    expect((await studentAccount(db, studentId))?.details.admissionNo).toBe('DHC/2026/003');
    expect((await engine.status()).flagged).toBe(0);
  });
});

describe('a number the student had before (Grade 6 to JSS 1, John, 7 Dec 2026)', () => {
  beforeEach(async () => {
    await db.batch([
      insertRow('previous_admission_numbers', {
        id: '0190a000-0000-7000-8000-0000000000b1',
        student_id: IDS.amaka,
        admission_no: 'DHS/2019/0900',
        replaced_on: '2026-09-07',
      }),
    ]);
  });

  it('still finds the student, and shows on their account', async () => {
    const hits = await searchStudents(db, 'DHS/2019/0900');
    expect(hits.map((hit) => hit.id)).toEqual([IDS.amaka]);
    expect((await studentAccount(db, IDS.amaka))?.previousNumbers).toEqual(['DHS/2019/0900']);
  });

  it('is never given to another student', async () => {
    await expect(
      addStudent(db, form({ admissionNo: 'DHS/2019/0900' }), ada, clock),
    ).rejects.toMatchObject({
      fields: {
        admissionNo:
          "DHS/2019/0900 was Amaka Obi's number before. The next free number is DHC/2026/0002.",
      },
    });
  });
});

describe('Parent details from a sheet, offline (docs/04 A1, John, 2 Jan 2027)', () => {
  /** Amaka as the import brings her: no parent on record, as the old system had none. */
  async function amakaWithNoParent() {
    await engine.syncNow();
    await db.batch([
      { sql: 'DELETE FROM student_guardians WHERE student_id = ?', params: [IDS.amaka] },
    ]);
  }
  const sheet = [
    ['Admission number', 'Student', 'Parent or guardian', 'Relationship', 'Parent phone'],
    ['DHC/2026/001', 'Amaka Obi', 'Mrs Uche Obi', 'Mother', '8051112222'],
  ];

  it('lists who has no parent, then saves each parent as an Edit details', async () => {
    await amakaWithNoParent();
    const listed = await parentSheetStudents(db);
    expect(listed.find((student) => student.id === IDS.amaka)).toMatchObject({
      admissionNo: 'DHC/2026/001',
      hasParent: false,
    });
    const { parents, problems } = parentsFromSheet(sheet, listed);
    expect(problems).toEqual([]);
    expect(await addParents(db, parents, ada, clock)).toBe(1);

    expect((await studentAccount(db, IDS.amaka))?.guardian).toMatchObject({
      fullName: 'Mrs Uche Obi',
      relationship: 'Mother',
      phone: '0805 111 2222',
    });
    const [queued] = await queue();
    const payload = JSON.parse(String(queued?.payload));
    expect(queued?.action).toBe('student.edit');
    expect(payload).toMatchObject({
      studentId: IDS.amaka,
      changes: {
        guardianName: 'Mrs Uche Obi',
        guardianRelationship: 'Mother',
        guardianPhone: '0805 111 2222',
      },
    });
    // A new parent, linked to her, as Edit details makes for a student with none.
    expect(payload.guardianId).toEqual(expect.any(String));
    expect(payload.newStudentGuardianId).toEqual(expect.any(String));
    expect((await parentSheetStudents(db)).find((s) => s.id === IDS.amaka)?.hasParent).toBe(true);
  });

  it('saves nothing when a student got a parent on this PC since the sheet was checked', async () => {
    await amakaWithNoParent();
    const { parents } = parentsFromSheet(sheet, await parentSheetStudents(db));
    await addParents(db, parents, ada, clock);
    await expect(addParents(db, parents, ada, clock)).rejects.toMatchObject({
      code: 'has_parent',
    });
    expect((await queue()).length).toBe(1);
  });
});
