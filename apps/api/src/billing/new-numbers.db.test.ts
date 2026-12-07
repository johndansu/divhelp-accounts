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

// John, 7 Dec 2026: at the start of First Term, a pupil moving from Grade 6 to JSS 1 gets the
// College's next number, in the year they join the College. Same account; the old number is
// kept, still finds them, and is never given to anyone else.

let database: TestDatabase;
let api: RunningApi;
let seed: SeedData;
let ada: Person;
let admin: Browser;
let owner: Browser;
let pc: Browser;
let nextFirstTermId: string;
let grade6: { id: string; admission_no: string }[];

const rows = async (sql: string, params: unknown[] = []) =>
  (await database.owner.query(sql, params)).rows;

beforeAll(async () => {
  database = await createTestDatabase();
  seed = buildSeedData();
  await insertSeedData(database.appDb, seed);
  api = await startApi(database);
  ada = await addPerson(database, api.box, 'accountant', 'Ada Numbers');
  const boss = await addPerson(database, api.box, 'admin', 'Numbers Admin');
  const proprietor = await addPerson(database, api.box, 'proprietor', 'Numbers Proprietor');
  admin = new Browser(api.url);
  await signIn(admin, boss);
  owner = new Browser(api.url);
  await signIn(owner, proprietor);
  pc = new Browser(api.url);
  await registerOfficePc(database, pc, boss, 'R');
  await signIn(pc, ada);

  const sessionId = newId();
  nextFirstTermId = newId();
  await database.owner.query(
    `INSERT INTO academic_sessions (id, name, starts_on, ends_on)
       VALUES ($1, '2027/2028', '2027-09-13', '2028-07-28')`,
    [sessionId],
  );
  await database.owner.query(
    `INSERT INTO terms (id, session_id, name, starts_on, ends_on, status)
       VALUES ($1, $2, 'first', '2027-09-13', '2027-12-17', 'planned')`,
    [nextFirstTermId, sessionId],
  );
  grade6 = (await rows(
    `SELECT s.id, s.admission_no FROM students s JOIN classes c ON c.id = s.class_id
      WHERE c.name = 'Grade 6' AND s.status = 'active' ORDER BY s.admission_no`,
  )) as { id: string; admission_no: string }[];
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

describe('Grade 6 to JSS 1 at the start of First Term', () => {
  it('shows the new College numbers before the Admin confirms', async () => {
    expect((await admin.post(`/terms/${nextFirstTermId}/copy-fees`)).status).toBe(201);
    const preview = await admin.get(`/terms/${nextFirstTermId}/start-preview`);
    expect(preview.status).toBe(200);
    // The seed's College count ends at DHC/…/0120, so the next College numbers follow it.
    expect(grade6.length).toBeGreaterThan(0);
    expect(preview.body.promotion.newNumbers).toEqual({
      count: grade6.length,
      first: 'DHC/2027/0121',
      last: `DHC/2027/${String(120 + grade6.length).padStart(4, '0')}`,
    });

    const reply = await admin.post(`/terms/${nextFirstTermId}/start`, {
      expectedTotalKobo: preview.body.expectedTotalKobo,
      billCount: preview.body.billCount,
      closesTermId: preview.body.closes.id,
    });
    expect(reply.status).toBe(201);
    expect(reply.body.newNumbers).toBe(grade6.length);
  });

  it('gives each pupil the next College number, oldest number first, and keeps the old one', async () => {
    const [first] = grade6;
    const [now] = await rows(
      `SELECT s.admission_no, c.name AS class_name FROM students s
         JOIN classes c ON c.id = s.class_id WHERE s.id = $1`,
      [first!.id],
    );
    expect(now).toEqual({ admission_no: 'DHC/2027/0121', class_name: 'JSS 1' });
    const previous = await rows(
      `SELECT student_id, admission_no, replaced_on::text AS replaced_on, term_id FROM previous_admission_numbers
        ORDER BY admission_no`,
    );
    expect(previous).toHaveLength(grade6.length);
    expect(previous[0]).toEqual({
      student_id: first!.id,
      admission_no: first!.admission_no,
      replaced_on: '2027-09-13',
      term_id: nextFirstTermId,
    });
    const audited = await rows(
      `SELECT before, after FROM audit_log WHERE entity_type = 'students' AND entity_id = $1`,
      [first!.id],
    );
    expect(audited).toMatchObject([
      { before: { admissionNo: first!.admission_no }, after: { admissionNo: 'DHC/2027/0121' } },
    ]);
    // Nobody else moved school, so nobody else was renumbered.
    const [{ n }] = await rows(
      `SELECT count(*)::int AS n FROM students WHERE admission_no LIKE 'DHC/2027/%'`,
    );
    expect(n).toBe(grade6.length);
  });

  it('the old number still finds the pupil on the Proprietor’s phone', async () => {
    const [first] = grade6;
    const found = await owner.get(
      `/dashboard/students?q=${encodeURIComponent(first!.admission_no)}`,
    );
    expect(found.status).toBe(200);
    expect(found.body.map((student: { id: string }) => student.id)).toContain(first!.id);
  });

  it('an old number is never given to another student', async () => {
    const [first, second] = grade6;
    await expect(
      database.owner.query(`UPDATE students SET admission_no = $1 WHERE id = $2`, [
        first!.admission_no,
        second!.id,
      ]),
    ).rejects.toThrow(/was used before by another student/);

    const results = (
      await pc.post('/sync/upload', {
        entries: [
          {
            id: newId(),
            action: 'student.add',
            authorId: ada.id,
            madeAt: new Date().toISOString(),
            payload: {
              studentId: newId(),
              guardianId: newId(),
              studentGuardianId: newId(),
              classHistoryId: newId(),
              termId: nextFirstTermId,
              details: {
                admissionNo: first!.admission_no,
                firstName: 'Chidera',
                lastName: 'Okafor',
                classId: seed.classes[0]!.id,
                admittedOn: '2027-09-20',
                guardianName: 'Ngozi Okafor',
                guardianPhone: '08030000000',
              },
            },
          } as UploadEntry,
        ],
      })
    ).body.results as { status: string; reason?: string }[];
    expect(results[0]).toMatchObject({ status: 'refused' });
    expect(results[0]!.reason).toMatch(
      new RegExp(`^Admission number ${first!.admission_no} was .+'s number before\\.`),
    );
  });
});
