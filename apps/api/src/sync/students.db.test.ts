import { newId, type UploadEntry } from '@divhelp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSeedData, type SeedData } from '../db/seed/build.js';
import { insertSeedData } from '../db/seed/insert.js';
import { createTestDatabase, type TestDatabase } from '../db/test-support/database.js';
import {
  addPerson,
  Browser,
  registerOfficePc,
  signIn,
  startApi,
  type Person,
  type RunningApi,
} from '../db/test-support/api.js';

// docs/04 A1 and A2: Add student and Edit details, saved offline on the office PCs and
// uploaded later (docs/06 §3, §8). Field-by-field merge approved by John, 5 Dec 2026.

let database: TestDatabase;
let api: RunningApi;
let seed: SeedData;
let ada: Person;
let bola: Person;
let pcM: Browser;
let pcN: Browser;
let openTermId: string;
let classIds: string[];

beforeAll(async () => {
  database = await createTestDatabase();
  seed = buildSeedData();
  await insertSeedData(database.appDb, seed);
  api = await startApi(database);
  ada = await addPerson(database, api.box, 'accountant', 'Ada Students');
  bola = await addPerson(database, api.box, 'accountant', 'Bola Students');
  const admin = await addPerson(database, api.box, 'admin', 'Students Admin');
  pcM = new Browser(api.url);
  await registerOfficePc(database, pcM, admin, 'M');
  pcN = new Browser(api.url);
  await registerOfficePc(database, pcN, admin, 'N');
  await signIn(pcM, ada);
  await signIn(pcN, bola);
  openTermId = seed.terms.find((term) => term.status === 'open')!.id as string;
  classIds = seed.classes.map((klass) => klass.id as string);
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const upload = async (pc: Browser, entries: UploadEntry[]) => {
  const reply = await pc.post('/sync/upload', { entries });
  expect(reply.status).toBe(200);
  return reply.body.results as { id: string; status: string; reason?: string }[];
};

function entry(author: Person, action: string, payload: unknown, madeAt = new Date()): UploadEntry {
  return {
    id: newId(),
    action,
    authorId: author.id,
    madeAt: madeAt.toISOString(),
    payload,
  } as UploadEntry;
}

function newStudent(admissionNo: string) {
  return {
    studentId: newId(),
    guardianId: newId(),
    studentGuardianId: newId(),
    classHistoryId: newId(),
    termId: openTermId,
    details: {
      admissionNo,
      firstName: 'Chidera',
      middleName: '',
      lastName: 'Okafor',
      gender: 'female',
      dateOfBirth: '',
      classId: classIds[0],
      admittedOn: '2026-11-30',
      guardianName: 'Ngozi Okafor',
      guardianRelationship: 'Mother',
      guardianPhone: '08030000000',
    },
  };
}

const one = async (sql: string, params: unknown[]) =>
  (await database.owner.query(sql, params)).rows[0];

describe('adding a student offline', () => {
  it('saves the student, their parent as the main contact, and their class for the open term', async () => {
    const payload = newStudent('DHC/2026/901');
    const [result] = await upload(pcM, [entry(ada, 'student.add', payload)]);
    expect(result).toMatchObject({ status: 'accepted' });

    const student = await one('SELECT * FROM students WHERE id = $1', [payload.studentId]);
    expect(student).toMatchObject({
      admission_no: 'DHC/2026/901',
      first_name: 'Chidera',
      middle_name: null,
      class_id: classIds[0],
      created_by: ada.id,
      balance_kobo: '0',
    });
    const guardian = await one(
      `SELECT g.full_name, g.phone, sg.is_primary FROM student_guardians sg
         JOIN guardians g ON g.id = sg.guardian_id WHERE sg.student_id = $1`,
      [payload.studentId],
    );
    expect(guardian).toEqual({
      full_name: 'Ngozi Okafor',
      phone: '0803 000 0000',
      is_primary: true,
    });
    const history = await one(
      'SELECT class_id, term_id FROM student_class_history WHERE student_id = $1',
      [payload.studentId],
    );
    expect(history).toEqual({ class_id: classIds[0], term_id: openTermId });
    const audit = await one(
      `SELECT action, user_id FROM audit_log WHERE entity_type = 'students' AND entity_id = $1`,
      [payload.studentId],
    );
    expect(audit).toEqual({ action: 'create', user_id: ada.id });
  });

  it('refuses a second student with the same admission number, naming the first', async () => {
    const [result] = await upload(pcN, [entry(bola, 'student.add', newStudent('DHC/2026/901'))]);
    expect(result).toMatchObject({ status: 'refused' });
    expect(result!.reason).toBe(
      'Admission number DHC/2026/901 is already used by Chidera Okafor. An Admin can give this student another number in Sync status.',
    );
  });

  it('refuses a form the PC should never have saved, saying what is missing', async () => {
    const payload = newStudent('DHC/2026/902');
    payload.details.guardianPhone = '0803';
    const [result] = await upload(pcM, [entry(ada, 'student.add', payload)]);
    expect(result).toMatchObject({ status: 'refused' });
    expect(result!.reason).toContain('11-digit phone number');
  });
});

describe('editing a student offline: the latest edit wins, field by field (docs/06 §8)', () => {
  it("keeps Ada's new phone and Bola's new class, and an older class edit arriving late changes nothing", async () => {
    const added = newStudent('DHC/2026/903');
    await upload(pcM, [entry(ada, 'student.add', added)]);
    const at = (minutes: number) => new Date(Date.now() - (60 - minutes) * 60_000);

    // Bola, online, moves the student to another class at :05.
    const [bolaEdit] = await upload(pcN, [
      entry(
        bola,
        'student.edit',
        {
          studentId: added.studentId,
          changes: { classId: classIds[1] },
          guardianId: null,
          classHistoryId: newId(),
          termId: openTermId,
        },
        at(5),
      ),
    ]);
    expect(bolaEdit).toMatchObject({ status: 'accepted' });

    // Ada was offline. At :00 she changed the phone, and at :01 the class to a third one.
    const [adaEdit] = await upload(pcM, [
      entry(
        ada,
        'student.edit',
        {
          studentId: added.studentId,
          changes: { guardianPhone: '0805 111 2222', classId: classIds[2] },
          guardianId: added.guardianId,
          classHistoryId: newId(),
          termId: openTermId,
        },
        at(1),
      ),
    ]);
    expect(adaEdit).toMatchObject({ status: 'accepted' });

    const student = await one('SELECT class_id, version FROM students WHERE id = $1', [
      added.studentId,
    ]);
    expect(student).toEqual({ class_id: classIds[1], version: 2 });
    const guardian = await one('SELECT phone FROM guardians WHERE id = $1', [added.guardianId]);
    expect(guardian).toEqual({ phone: '0805 111 2222' });
    const history = await one(
      'SELECT class_id FROM student_class_history WHERE student_id = $1 AND term_id = $2',
      [added.studentId, openTermId],
    );
    expect(history).toEqual({ class_id: classIds[1] });

    // Every edit is in the audit log with what it changed and what it found newer.
    const audit = (
      await database.owner.query(
        `SELECT user_id, before, after FROM audit_log
          WHERE action = 'edit' AND entity_id = $1 ORDER BY created_at`,
        [added.studentId],
      )
    ).rows;
    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({
      user_id: bola.id,
      before: { classId: classIds[0] },
      after: { classId: classIds[1], keptNewer: [] },
    });
    expect(audit[1]).toMatchObject({
      user_id: ada.id,
      before: { guardianPhone: '0803 000 0000' },
      after: { guardianPhone: '0805 111 2222', keptNewer: ['classId'] },
    });
  });

  it('refuses an edit to an admission number another student has', async () => {
    const first = newStudent('DHC/2026/904');
    const second = newStudent('DHC/2026/905');
    await upload(pcM, [entry(ada, 'student.add', first), entry(ada, 'student.add', second)]);
    const [result] = await upload(pcM, [
      entry(ada, 'student.edit', {
        studentId: second.studentId,
        changes: { admissionNo: 'DHC/2026/904' },
        guardianId: null,
      }),
    ]);
    expect(result).toMatchObject({ status: 'refused' });
    expect(result!.reason).toContain('DHC/2026/904 is already used by Chidera Okafor');
  });

  it('gives a student with no parent on record their first one', async () => {
    const added = newStudent('DHC/2026/906');
    await upload(pcM, [entry(ada, 'student.add', added)]);
    await database.owner.query(
      `UPDATE student_guardians SET is_primary = false WHERE student_id = $1`,
      [added.studentId],
    );
    const guardianId = newId();
    const [result] = await upload(pcM, [
      entry(ada, 'student.edit', {
        studentId: added.studentId,
        changes: { guardianName: 'Emeka Okafor', guardianPhone: '0806 000 0000' },
        guardianId,
        newStudentGuardianId: newId(),
      }),
    ]);
    expect(result).toMatchObject({ status: 'accepted' });
    const guardian = await one(
      `SELECT g.full_name, g.phone FROM student_guardians sg
         JOIN guardians g ON g.id = sg.guardian_id WHERE sg.student_id = $1 AND sg.is_primary`,
      [added.studentId],
    );
    expect(guardian).toEqual({ full_name: 'Emeka Okafor', phone: '0806 000 0000' });
  });
});
