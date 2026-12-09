import { COLLEGE as COLLEGE_SCHOOL } from '@divhelp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSeedData } from '../db/seed/build.js';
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

// Setup, Classes (docs/04 A11, John, 9 Dec 2026), and the rule that no term starts while
// students sit in a class with no arm at a level that has arms (rules §9).

let database: TestDatabase;
let api: RunningApi;
let accountant: Person;
let admin: Person;
let proprietor: Person;
const browsers = new Map<string, Browser>();

beforeAll(async () => {
  database = await createTestDatabase();
  await insertSeedData(database.appDb, buildSeedData());
  api = await startApi(database);
  accountant = await addPerson(database, api.box, 'accountant', 'Classes Accountant');
  admin = await addPerson(database, api.box, 'admin', 'Classes Admin');
  proprietor = await addPerson(database, api.box, 'proprietor', 'Classes Proprietor');
  for (const person of [accountant, admin, proprietor]) {
    const browser = new Browser(api.url);
    if (person === accountant) await registerOfficePc(database, browser, admin, 'K');
    await signIn(browser, person);
    browsers.set(person.id, browser);
  }
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const as = (person: Person) => browsers.get(person.id) as Browser;
const query = async (text: string, values: unknown[] = []) =>
  (await database.owner.query(text, values)).rows;
const classId = async (name: string, arm: string | null = null) =>
  (
    await query('SELECT id FROM classes WHERE name = $1 AND arm IS NOT DISTINCT FROM $2', [
      name,
      arm,
    ])
  )[0]?.id as string;
const secondTermId = async () =>
  (await query(`SELECT id FROM terms WHERE name = 'second' ORDER BY starts_on LIMIT 1`))[0]
    .id as string;
const COLLEGE = COLLEGE_SCHOOL.id;

describe('who may use it', () => {
  it('is refused to accountants and the Proprietor', async () => {
    const ss1 = await classId('SS 1');
    for (const person of [accountant, proprietor]) {
      const browser = as(person);
      expect((await browser.get('/classes/setup')).status).toBe(403);
      expect((await browser.get(`/classes/${ss1}/students`)).status).toBe(403);
      expect(
        (await browser.post('/classes', { name: 'X', schoolId: COLLEGE, nextClassId: null }))
          .status,
      ).toBe(403);
      expect(
        (await browser.put(`/classes/${ss1}`, { name: 'X', schoolId: COLLEGE, nextClassId: null }))
          .status,
      ).toBe(403);
      expect(
        (await browser.post('/classes/move', { studentIds: [ss1], toClassId: ss1 })).status,
      ).toBe(403);
    }
  });
});

describe('Setup, Classes', () => {
  it('lists the classes in school order with their students', async () => {
    const reply = await as(admin).get('/classes/setup');
    expect(reply.status).toBe(200);
    expect(reply.body.classes.map((row: { name: string }) => row.name).slice(0, 3)).toEqual([
      'Creche',
      'Nursery 1',
      'Nursery 2',
    ]);
    expect(reply.body.classes[0]).toMatchObject({ arm: null, isActive: true, students: 20 });
    expect(reply.body.withoutArm).toEqual([]);
  });

  it('adds an arm beside its level, and the students left without one hold up the next term', async () => {
    const ss1 = await classId('SS 1');
    const ss2 = await classId('SS 2');
    const reply = await as(admin).post('/classes', {
      name: 'SS 1',
      arm: 'Science',
      schoolId: COLLEGE,
      nextClassId: ss2,
    });
    expect(reply.status).toBe(201);
    const [added] = await query('SELECT level_order, next_class_id FROM classes WHERE id = $1', [
      reply.body.id,
    ]);
    const [level] = await query('SELECT level_order FROM classes WHERE id = $1', [ss1]);
    expect(added).toEqual({ level_order: level.level_order, next_class_id: ss2 });

    const audit = await query(
      `SELECT action, after FROM audit_log WHERE entity_type = 'classes' AND entity_id = $1`,
      [reply.body.id],
    );
    expect(audit).toEqual([
      { action: 'create', after: expect.objectContaining({ arm: 'Science' }) },
    ]);

    const setup = await as(admin).get('/classes/setup');
    expect(setup.body.withoutArm).toEqual([{ classId: ss1, students: 20 }]);
    const preview = await as(admin).get(`/terms/${await secondTermId()}/start-preview`);
    expect(preview.status).toBe(409);
    expect(preview.body.message).toBe(
      '20 students in SS 1 have no arm yet. Move them to an arm in Setup, Classes, then start the term.',
    );
  });

  it('refuses a class that is already there', async () => {
    const reply = await as(admin).post('/classes', {
      name: 'SS 1',
      arm: ' Science ',
      schoolId: COLLEGE,
      nextClassId: null,
    });
    expect(reply.status).toBe(409);
    expect(reply.body.message).toBe('There is already a class SS 1 Science.');
  });

  it('moves the chosen students, recording the class for the open term', async () => {
    const ss1 = await classId('SS 1');
    const science = await classId('SS 1', 'Science');
    const list = await as(admin).get(`/classes/${ss1}/students`);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(20);
    const three = list.body.slice(0, 3).map((row: { id: string }) => row.id);

    const moved = await as(admin).post('/classes/move', { studentIds: three, toClassId: science });
    expect(moved.status).toBe(201);
    expect(moved.body).toEqual({ moved: 3, className: 'SS 1 Science' });

    const placed = await query(
      `SELECT s.class_id, h.class_id AS term_class FROM students s
         JOIN student_class_history h ON h.student_id = s.id
         JOIN terms t ON t.id = h.term_id AND t.status = 'open'
        WHERE s.id = ANY($1)`,
      [three],
    );
    expect(placed).toEqual(three.map(() => ({ class_id: science, term_class: science })));
    // Latest edit wins: an older class change still on an office PC loses to this move.
    const edits = await query(
      `SELECT count(*)::int AS n FROM field_edits WHERE field = 'classId' AND row_id = ANY($1)`,
      [three],
    );
    expect(edits[0].n).toBe(3);
    const audit = await query(
      `SELECT count(*)::int AS n FROM audit_log WHERE action = 'edit' AND entity_id = ANY($1)
          AND after->>'via' = 'setup_classes'`,
      [three],
    );
    expect(audit[0].n).toBe(3);

    // Moving them again to where they are changes nothing.
    const again = await as(admin).post('/classes/move', { studentIds: three, toClassId: science });
    expect(again.body.moved).toBe(0);
  });

  it('lets the term start once every student has an arm', async () => {
    const ss1 = await classId('SS 1');
    const rest = (await as(admin).get(`/classes/${ss1}/students`)).body.map(
      (row: { id: string }) => row.id,
    );
    const reply = await as(admin).post('/classes/move', {
      studentIds: rest,
      toClassId: await classId('SS 1', 'Science'),
    });
    expect(reply.body.moved).toBe(17);
    expect((await as(admin).get('/classes/setup')).body.withoutArm).toEqual([]);
    expect((await as(admin).get(`/terms/${await secondTermId()}/start-preview`)).status).toBe(200);
  });

  it('refuses a promotion order that never ends', async () => {
    const ss3 = await classId('SS 3');
    const reply = await as(admin).put(`/classes/${ss3}`, {
      name: 'SS 3',
      schoolId: COLLEGE,
      nextClassId: await classId('JSS 1'),
    });
    expect(reply.status).toBe(409);
    expect(reply.body.message).toMatch(/would move up into each other for ever/);
    expect((await query('SELECT next_class_id FROM classes WHERE id = $1', [ss3]))[0]).toEqual({
      next_class_id: null,
    });
  });

  it('takes a class out of use only when nobody is in it or moves up into it', async () => {
    const science = await classId('SS 1', 'Science');
    const busy = await as(admin).put(`/classes/${science}`, {
      name: 'SS 1',
      arm: 'Science',
      schoolId: COLLEGE,
      nextClassId: await classId('SS 2'),
      isActive: false,
    });
    expect(busy.status).toBe(409);
    expect(busy.body.message).toBe(
      'SS 1 Science has 20 students. Move them to another class first.',
    );

    const ss1 = await classId('SS 1');
    const fed = await as(admin).put(`/classes/${ss1}`, {
      name: 'SS 1',
      schoolId: COLLEGE,
      nextClassId: await classId('SS 2'),
      isActive: false,
    });
    expect(fed.status).toBe(409);
    expect(fed.body.message).toBe(
      'JSS 3 moves up into SS 1. Change where JSS 3 moves up to first.',
    );

    // Students cannot be moved into a class that is out of use.
    const jss3 = await classId('JSS 3');
    expect(
      (
        await as(admin).put(`/classes/${jss3}`, {
          name: 'JSS 3',
          schoolId: COLLEGE,
          nextClassId: science,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await as(admin).put(`/classes/${ss1}`, {
          name: 'SS 1',
          schoolId: COLLEGE,
          nextClassId: await classId('SS 2'),
          isActive: false,
        })
      ).status,
    ).toBe(200);
    const someone = (await as(admin).get(`/classes/${science}/students`)).body[0].id;
    const refused = await as(admin).post('/classes/move', {
      studentIds: [someone],
      toClassId: ss1,
    });
    expect(refused.status).toBe(409);
    expect(refused.body.message).toBe('Choose a class that is in use.');
  });

  it('renames a class, and the change is in the audit log', async () => {
    const science = await classId('SS 1', 'Science');
    const reply = await as(admin).put(`/classes/${science}`, {
      name: 'SS 1',
      arm: 'Sciences',
      schoolId: COLLEGE,
      nextClassId: await classId('SS 2'),
    });
    expect(reply.status).toBe(200);
    const [row] = await query(
      `SELECT before->>'arm' AS was, after->>'arm' AS now FROM audit_log
        WHERE action = 'update_setup' AND entity_id = $1`,
      [science],
    );
    expect(row).toEqual({ was: 'Science', now: 'Sciences' });
  });
});
