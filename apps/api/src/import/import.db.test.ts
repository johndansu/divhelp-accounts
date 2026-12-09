import { tableFromSheet, type ImportTable } from '@divhelp/shared';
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

let database: TestDatabase;
let api: RunningApi;
let seed: SeedData;
let accountant: Person;
let admin: Person;
let proprietor: Person;
const browsers = new Map<string, Browser>();

beforeAll(async () => {
  database = await createTestDatabase();
  seed = buildSeedData();
  await insertSeedData(database.appDb, seed);
  api = await startApi(database);
  accountant = await addPerson(database, api.box, 'accountant', 'Import Accountant');
  admin = await addPerson(database, api.box, 'admin', 'Import Admin');
  proprietor = await addPerson(database, api.box, 'proprietor', 'Import Proprietor');
  for (const person of [accountant, admin, proprietor]) {
    const browser = new Browser(api.url);
    if (person === accountant) await registerOfficePc(database, browser, admin, 'T');
    await signIn(browser, person);
    browsers.set(person.id, browser);
  }
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const as = (person: Person) => browsers.get(person.id) as Browser;

// Made-up names, laid out as the old system's files are (docs/07 §1).
const LIST = [
  'Sn',
  'Surname',
  'First Name',
  'Gender',
  'Class',
  'Status',
  'School Bill Type',
  'School',
];
const DISCOUNTS = [
  'Sn',
  'Surname',
  'First Name',
  'Class',
  'Status',
  'School Bill Type',
  'School',
  'Discount (=N=)',
  'Discount type',
];

function table(header: string[], rows: string[][], total?: string[]): ImportTable {
  const sheet = [['DIV-HELP COLLEGE'], [], ['LIST OF ACTIVE STUDENTS'], [], header, ...rows];
  if (total) sheet.push([], total);
  return tableFromSheet(sheet) as ImportTable;
}

const studentsFile = {
  kind: 'students',
  fileName: 'LIST OF ACTIVE STUDENTS.xlsx',
  table: table(LIST, [
    ['1', 'ZUBAIRU', 'AMAKA GRACE', 'FEMALE', 'YEAR 11 ARTS', 'ACTIVE', 'REGULAR', 'COLLEGE'],
    ['2', 'ZUBAIRU', 'KUNLE', 'MALE', 'TODDLER 1', 'ACTIVE', 'NEW IN-TAKE', 'PRIMARY'],
    ['3', 'YAKUBU', 'TEMI', 'FEMALE', 'YEAR 9', 'ACTIVE', 'NEW IN-TAKE', 'COLLEGE'],
    ['4', 'XAVIER', 'BOLA', 'MALE', 'YEAR 9', 'INACTIVE', 'REGULAR', 'COLLEGE'],
  ]),
};
const discountsFile = {
  kind: 'discounts',
  fileName: 'REPORT OF DISCOUNT.xlsx',
  table: table(
    DISCOUNTS,
    [
      [
        '1',
        'ZUBAIRU',
        'AMAKA GRACE',
        'YEAR 11 ARTS',
        'ACTIVE',
        'REGULAR',
        'COLLEGE',
        '75000',
        'Scholarship',
      ],
      [
        '2',
        'ZUBAIRU',
        'KUNLE',
        'TODDLER 1',
        'ACTIVE',
        'NEW IN-TAKE',
        'PRIMARY',
        '1000.00',
        'One-off',
      ],
      ['3', 'YAKUBU', 'TEMI', 'YEAR 9', 'ACTIVE', 'NEW IN-TAKE', 'COLLEGE', '0.00', ''],
      ['4', 'XAVIER', 'BOLA', 'YEAR 9', 'INACTIVE', 'REGULAR', 'COLLEGE', '500', ''],
    ],
    ['', '', '', '', '', '', 'TOTAL DISCOUNT', '76500.00'],
  ),
};
const brokenFile = {
  kind: 'students',
  fileName: 'BROKEN.xlsx',
  table: table(LIST, [
    ['1', 'OKON', 'EMEKA', 'M', 'YEAR 13', 'ACTIVE', 'REGULAR', 'COLLEGE'],
    ['2', 'IBE', 'ADA', 'FEMALE', 'YEAR 9', 'ACTIVE', 'REGULAR', 'PRIMARY'],
  ]),
};

const studentCount = async () =>
  Number((await database.owner.query('SELECT count(*) FROM students')).rows[0].count);

async function stage(files: object[]) {
  expect((await as(admin).post('/import/start-again')).status).toBe(201);
  expect((await as(admin).post('/import/runs')).status).toBe(201);
  for (const file of files) expect((await as(admin).post('/import/files', file)).status).toBe(201);
  return (await as(admin).get('/import')).body;
}

describe('who can use the import (docs/03)', () => {
  it('only an Admin runs it; the Proprietor reads it and confirms; accountants have no access', async () => {
    expect((await as(accountant).get('/import')).status).toBe(403);
    expect((await as(accountant).post('/import/runs')).status).toBe(403);
    expect((await as(proprietor).get('/import')).status).toBe(200);
    expect((await as(proprietor).post('/import/runs')).status).toBe(403);
    expect((await as(proprietor).post('/import/files', studentsFile)).status).toBe(403);
    expect(
      (await as(proprietor).post('/import/sign', { numberYear: 2025, noticesChecked: true }))
        .status,
    ).toBe(403);
    expect((await as(admin).post('/import/confirm')).status).toBe(403);
    expect((await as(accountant).post('/import/confirm')).status).toBe(403);
  });
});

describe('the test copy (docs/07 §8)', () => {
  it('a file with deliberate errors gives a clear problem list, and nothing is imported', async () => {
    const before = await studentCount();
    const state = await stage([brokenFile]);
    expect(state.check.problems).toEqual([
      {
        fileName: 'BROKEN.xlsx',
        row: 6,
        message: 'Class "YEAR 13" is not one of the school\'s classes. Correct the class.',
      },
      { fileName: 'BROKEN.xlsx', row: 6, message: 'Gender "M". Use MALE or FEMALE.' },
      {
        fileName: 'BROKEN.xlsx',
        row: 7,
        message: 'YEAR 9 is a College class but the row says PRIMARY.',
      },
    ]);
    const signed = await as(admin).post('/import/sign', { numberYear: 2025, noticesChecked: true });
    expect(signed.status).toBe(409);
    expect(signed.body.message).toBe(
      '3 problems are still open. Fix them in the files and add them again.',
    );
    expect((await as(proprietor).post('/import/confirm')).status).toBe(409);
    expect(await studentCount()).toBe(before);
  });

  it('importing the same files twice gives the same result', async () => {
    const first = await stage([studentsFile, discountsFile]);
    const second = await stage([discountsFile, studentsFile]);
    const sameParts = (state: typeof first) => {
      const { spotCheck, ...rest } = state.check;
      return { ...rest, spotCheck: spotCheck.length };
    };
    expect(sameParts(second)).toEqual(sameParts(first));
    expect(first.check.problems).toEqual([]);
    expect(first.check.totals).toEqual({
      students: 3,
      withDiscount: 2,
      discountKobo: '7600000',
      carriedKobo: '7500000',
      carried: 1,
    });
    expect(first.check.leftOut).toEqual([
      expect.objectContaining({ name: 'Xavier Bola', reason: 'Marked INACTIVE in the old system' }),
    ]);
    expect(first.check.numbersToGive).toBe(3);
  });

  it('a file added by mistake can be taken out again', async () => {
    const state = await stage([studentsFile, brokenFile]);
    const broken = state.files.find(
      (file: { fileName: string }) => file.fileName === 'BROKEN.xlsx',
    );
    expect((await as(admin).post(`/import/files/${broken.id}/remove`)).status).toBe(201);
    const after = (await as(admin).get('/import')).body;
    expect(after.files.map((file: { fileName: string }) => file.fileName)).toEqual([
      'LIST OF ACTIVE STUDENTS.xlsx',
    ]);
    expect(after.check.problems).toEqual([]);
  });
});

describe('sign-off (docs/07 §8)', () => {
  it('the Admin signs, the Proprietor confirms, the data goes live and the importer locks', async () => {
    await stage([studentsFile, discountsFile]);
    expect((await as(proprietor).post('/import/confirm')).status).toBe(409);
    expect((await as(admin).post('/import/sign', { numberYear: 2025 })).status).toBe(400);

    const signed = await as(admin).post('/import/sign', { numberYear: 2025, noticesChecked: true });
    expect(signed.status).toBe(201);
    // Signed: the files cannot change any more, short of starting again.
    expect((await as(admin).post('/import/files', brokenFile)).status).toBe(409);

    const before = await studentCount();
    const confirmed = await as(proprietor).post('/import/confirm');
    expect(confirmed.status).toBe(201);
    expect(confirmed.body).toMatchObject({
      status: 'signed_off',
      students: 3,
      discounts: 1,
      numbersGiven: 3,
    });
    expect(await studentCount()).toBe(before + 3);

    const { rows } = await database.owner.query(
      `SELECT s.first_name, s.middle_name, s.last_name, s.gender, s.admission_no, c.name AS class, c.arm,
              sc.name AS school, t.status AS term, d.value::text AS discount, dt.name AS discount_type
         FROM students s
         JOIN classes c ON c.id = s.class_id
         JOIN schools sc ON sc.id = c.school_id
         JOIN student_class_history h ON h.student_id = s.id
         JOIN terms t ON t.id = h.term_id
         LEFT JOIN student_discounts d ON d.student_id = s.id
         LEFT JOIN discount_types dt ON dt.id = d.discount_type_id
        WHERE s.last_name IN ('Zubairu', 'Yakubu', 'Xavier')
        ORDER BY s.last_name, s.first_name`,
    );
    expect(rows).toEqual([
      {
        first_name: 'Temi',
        middle_name: null,
        last_name: 'Yakubu',
        gender: 'female',
        admission_no: expect.stringMatching(/^DHC\/2026\/\d{4}$/),
        class: 'Year 9',
        arm: null,
        school: 'Div-Help College',
        term: 'open',
        discount: null,
        discount_type: null,
      },
      {
        first_name: 'Amaka',
        middle_name: 'Grace',
        last_name: 'Zubairu',
        gender: 'female',
        admission_no: expect.stringMatching(/^DHC\/2025\/\d{4}$/),
        class: 'Year 11',
        arm: 'Arts',
        school: 'Div-Help College',
        term: 'open',
        discount: '7500000',
        discount_type: 'Scholarship',
      },
      {
        first_name: 'Kunle',
        middle_name: null,
        last_name: 'Zubairu',
        gender: 'male',
        admission_no: expect.stringMatching(/^DHS\/2026\/\d{4}$/),
        class: 'Toddler 1',
        arm: null,
        school: 'Div-Help Schools',
        term: 'open',
        discount: null,
        discount_type: null,
      },
    ]);

    // The school's classes were added, each moving up to the next (docs/07 §2).
    const { rows: classes } = await database.owner.query(
      `SELECT c.name, c.arm, n.name AS next, n.arm AS next_arm FROM classes c LEFT JOIN classes n ON n.id = c.next_class_id
        WHERE c.name IN ('Toddler 1', 'Year 10', 'Year 11', 'Year 12') ORDER BY c.name, c.arm`,
    );
    expect(classes).toEqual([
      { name: 'Toddler 1', arm: null, next: 'Toddler 2', next_arm: null },
      { name: 'Year 10', arm: 'Arts', next: 'Year 11', next_arm: 'Arts' },
      { name: 'Year 10', arm: 'Commercial', next: 'Year 11', next_arm: 'Commercial' },
      { name: 'Year 10', arm: 'Science', next: 'Year 11', next_arm: 'Science' },
      { name: 'Year 10', arm: null, next: null, next_arm: null },
      { name: 'Year 11', arm: 'Arts', next: 'Year 12', next_arm: 'Arts' },
      { name: 'Year 11', arm: 'Commercial', next: 'Year 12', next_arm: 'Commercial' },
      { name: 'Year 11', arm: 'Science', next: 'Year 12', next_arm: 'Science' },
      { name: 'Year 12', arm: 'Arts', next: null, next_arm: null },
      { name: 'Year 12', arm: 'Commercial', next: null, next_arm: null },
      { name: 'Year 12', arm: 'Science', next: null, next_arm: null },
    ]);

    // Locked: nothing can start again.
    for (const reply of [
      await as(admin).post('/import/runs'),
      await as(admin).post('/import/start-again'),
      await as(admin).post('/import/files', studentsFile),
    ]) {
      expect(reply.status).toBe(409);
    }
    const state = (await as(proprietor).get('/import')).body;
    expect(state.locked).toBe(true);
    expect(state.run.signedBy).toEqual({ admin: 'Import Admin', proprietor: 'Import Proprietor' });

    const { rows: audit } = await database.owner.query(
      `SELECT action, entity_type, user_id FROM audit_log
        WHERE entity_type LIKE 'import%' AND action = 'approve' ORDER BY created_at, id`,
    );
    expect(audit).toEqual([
      { action: 'approve', entity_type: 'import_run', user_id: admin.id },
      { action: 'approve', entity_type: 'import_run', user_id: proprietor.id },
    ]);
  });
});
