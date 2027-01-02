import type { RecordSheet, RecordsExport } from '@divhelp/shared';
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
import { SHEETS } from './sheets.js';

// docs/14 §2: Export all records. Admin and Proprietor only (docs/03), logged (rule 13),
// and never a staff bank number, pension PIN, tax ID or password (rule 14).

let database: TestDatabase;
let api: RunningApi;
let accountant: Person;
let admin: Person;
let proprietor: Person;
const browsers = new Map<string, Browser>();

const PRIVATE = { account: '0123456789', pin: 'PEN100200300400', taxId: 'TIN-55512345' };

beforeAll(async () => {
  database = await createTestDatabase();
  await insertSeedData(database.appDb, buildSeedData());
  api = await startApi(database);
  accountant = await addPerson(database, api.box, 'accountant', 'Export Accountant');
  admin = await addPerson(database, api.box, 'admin', 'Export Admin');
  proprietor = await addPerson(database, api.box, 'proprietor', 'Export Proprietor');
  for (const person of [accountant, admin, proprietor]) {
    const browser = new Browser(api.url);
    if (person === accountant) await registerOfficePc(database, browser, admin, 'X');
    await signIn(browser, person);
    browsers.set(person.id, browser);
  }
  // One member of staff with private details, sealed as the app keeps them.
  await database.owner.query(
    `UPDATE staff SET bank_account_number = $1, bank_account_last4 = '6789', pension_pin = $2,
            tax_id = $3, bank_name = 'GTBank'
      WHERE id = (SELECT id FROM staff ORDER BY staff_no LIMIT 1)`,
    [api.box.seal(PRIVATE.account), api.box.seal(PRIVATE.pin), api.box.seal(PRIVATE.taxId)],
  );
  // PAYE bands, reliefs and one person's rent, saved through the API so the file reads them
  // exactly as they are stored.
  const office = browsers.get(admin.id) as Browser;
  const table = await database.owner.query<{ id: string }>(
    `SELECT id FROM tax_band_tables ORDER BY effective_from LIMIT 1`,
  );
  const pension = await database.owner.query<{ id: string }>(
    `SELECT id FROM pay_components WHERE name = 'Pension'`,
  );
  const saved = await office.put(`/tax-tables/${table.rows[0]!.id}`, {
    effectiveFrom: '2026-01-01',
    bands: [
      { upToKobo: '80000000', rateBp: 0 },
      { upToKobo: null, rateBp: 1500 },
    ],
    reliefs: [
      { kind: 'deduction', componentId: pension.rows[0]!.id },
      { kind: 'rent_paid', rateBp: 2000, capKobo: '50000000' },
    ],
  });
  expect(saved.status).toBe(200);
  const first = await database.owner.query<{ id: string }>(
    `SELECT id FROM staff ORDER BY staff_no LIMIT 1`,
  );
  const cooperative = await database.owner.query<{ id: string }>(
    `SELECT id FROM pay_components WHERE name = 'Cooperative'`,
  );
  const rent = await office.put(`/staff/${first.rows[0]!.id}/pay`, {
    effectiveFromMonth: '2026-02-01',
    rows: [{ payComponentId: cooperative.rows[0]!.id, amountKobo: '500000', enabled: true }],
    yearlyRentKobo: '120000000',
  });
  expect(rent.status).toBe(200);
  // An audit entry that, against the rules, holds a private value: it must not come out.
  await database.owner.query(
    `INSERT INTO audit_log (id, action, entity_type, after)
     VALUES (gen_random_uuid(), 'update_setup', 'staff', $1)`,
    [JSON.stringify({ bankAccountNumber: PRIVATE.account, name: 'Kept' })],
  );
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const as = (person: Person) => browsers.get(person.id) as Browser;
const count = async (sql: string): Promise<number> =>
  Number((await database.owner.query(sql)).rows[0]?.n);
const sheet = (file: RecordsExport, name: string): RecordSheet => {
  const found = file.sheets.find((one) => one.name === name);
  if (found === undefined) throw new Error(`No sheet ${name}`);
  return found;
};

describe('who may export', () => {
  it('is refused to an accountant', async () => {
    expect((await as(accountant).get('/export/records?format=xlsx')).status).toBe(403);
  });

  it('asks for Excel or CSV', async () => {
    const reply = await as(admin).get('/export/records?format=pdf');
    expect(reply.status).toBe(400);
    expect(reply.body.message).toBe('Choose Excel or CSV.');
  });
});

describe('an Admin exports to Excel', () => {
  let file: RecordsExport;
  let text: string;

  beforeAll(async () => {
    const reply = await as(admin).get('/export/records?format=xlsx');
    expect(reply.status).toBe(200);
    file = reply.body as RecordsExport;
    text = JSON.stringify(reply.body);
  });

  it('has every sheet, once, with a name Excel accepts', () => {
    expect(file.sheets.map((one) => one.name)).toEqual(SHEETS.map((one) => one.name));
    expect(new Set(file.sheets.map((one) => one.name)).size).toBe(file.sheets.length);
    for (const one of file.sheets) {
      expect(one.name.length).toBeLessThanOrEqual(31);
      expect(one.name).not.toMatch(/[\\/?*[\]:]/);
    }
    expect(file.madeBy).toBe('Export Admin');
    expect(file.madeAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it('gives every cell in the shape its column says', () => {
    const shapes: Record<string, (cell: unknown) => boolean> = {
      text: (cell) => typeof cell === 'string',
      money: (cell) => typeof cell === 'string' && /^-?\d+$/.test(cell),
      percent: (cell) => Number.isInteger(cell),
      count: (cell) => Number.isInteger(cell),
      date: (cell) => typeof cell === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(cell),
      time: (cell) => typeof cell === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(cell),
      yes_no: (cell) => typeof cell === 'boolean',
    };
    for (const one of file.sheets) {
      for (const row of one.rows) {
        expect(row).toHaveLength(one.columns.length);
        row.forEach((cell, index) => {
          const column = one.columns[index]!;
          if (cell === null) return;
          expect(shapes[column.kind]!(cell), `${one.name}, ${column.label}: ${String(cell)}`).toBe(
            true,
          );
        });
      }
    }
  });

  it('holds every record of the seeded school', async () => {
    const students = sheet(file, 'Students');
    expect(students.rows).toHaveLength(await count('SELECT count(*) AS n FROM students'));
    expect(sheet(file, 'Account entries').rows).toHaveLength(
      await count('SELECT count(*) AS n FROM ledger_entries'),
    );
    expect(sheet(file, 'Payments').rows).toHaveLength(
      await count('SELECT count(*) AS n FROM payments'),
    );
    expect(sheet(file, 'Cash book').rows).toHaveLength(
      await count('SELECT count(*) AS n FROM cash_movements'),
    );
    expect(sheet(file, 'Staff').rows).toHaveLength(await count('SELECT count(*) AS n FROM staff'));
    // The PAYE table as stored, rent relief included (John, 1 Jan 2027).
    expect(sheet(file, 'Tax bands').rows.map((row) => row.slice(2))).toEqual([
      [1, '80000000', 0],
      [2, null, 1500],
    ]);
    expect(sheet(file, 'Tax reliefs').rows.map((row) => row.slice(2))).toEqual([
      ['A deduction', null, null, null, 'Pension'],
      ['Share of rent paid', 2000, null, '50000000', null],
    ]);
    expect(sheet(file, 'Staff rent').rows.map((row) => row.slice(2, 4))).toEqual([
      ['120000000', 'February 2026'],
    ]);
    // Rule 5: what the students owe adds up to their account entries, to the kobo.
    const owes = students.columns.findIndex((column) => column.kind === 'money');
    const total = students.rows.reduce((sum, row) => sum + BigInt(row[owes] as string), 0n);
    const ledger = (
      await database.owner.query('SELECT sum(amount_kobo)::text AS n FROM ledger_entries')
    ).rows[0]?.n as string;
    expect(total).toBe(BigInt(ledger));
  });

  it('names records the school way, with no internal ids', () => {
    const payments = sheet(file, 'Payments');
    expect(payments.rows[0]?.[0]).toMatch(/^[A-Z]+-\d{6,}$/);
    // Every bill and bill line carries its bill number, so a line can be matched to its bill.
    for (const name of ['Bills', 'Bill lines']) {
      const bills = sheet(file, name);
      const billNo = bills.columns.findIndex((column) => column.label === 'Bill number');
      expect(bills.rows.length).toBeGreaterThan(0);
      for (const row of bills.rows) expect(row[billNo]).toMatch(/^B-\d{4}T[123]-\d{4,}$/);
    }
    // The audit log's Before and After are kept as they were written, ids included.
    const named = JSON.stringify(file.sheets.filter((one) => one.name !== 'Audit log'));
    expect(named).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
  });

  it('leaves out staff private details and every secret', async () => {
    for (const value of Object.values(PRIVATE)) expect(text).not.toContain(value);
    const sealed = await database.owner.query(
      `SELECT bank_account_number, pension_pin, tax_id FROM staff WHERE bank_account_number IS NOT NULL`,
    );
    for (const value of Object.values(sealed.rows[0] as Record<string, string>)) {
      expect(text).not.toContain(value);
    }
    const hashes = await database.owner.query(
      `SELECT password_hash FROM users WHERE password_hash IS NOT NULL`,
    );
    for (const row of hashes.rows) expect(text).not.toContain(row.password_hash);
    const staff = sheet(file, 'Staff');
    const last4 = staff.columns.findIndex((column) => column.label === 'Account ends in');
    expect(staff.rows.some((row) => row[last4] === '6789')).toBe(true);
    const audit = sheet(file, 'Audit log');
    const after = audit.columns.findIndex((column) => column.label === 'After');
    const kept = audit.rows
      .map((row) => (typeof row[after] === 'string' ? JSON.parse(row[after]) : null))
      .find((value) => value?.name === 'Kept');
    expect(kept).toEqual({ bankAccountNumber: '(left out)', name: 'Kept' });
  });

  it('is in the audit log, with the format and the rows of each sheet', async () => {
    const logged = await database.owner.query(
      `SELECT user_id, after FROM audit_log WHERE action = 'export' AND entity_type = 'all_records'
        ORDER BY created_at`,
    );
    expect(logged.rows).toHaveLength(1);
    expect(logged.rows[0].user_id).toBe(admin.id);
    expect(logged.rows[0].after.format).toBe('xlsx');
    expect(logged.rows[0].after.rows.Students).toBe(sheet(file, 'Students').rows.length);
  });
});

describe('the Proprietor exports to CSV', () => {
  it('gets the same sheets, and the export is logged as CSV', async () => {
    const reply = await as(proprietor).get('/export/records?format=csv');
    expect(reply.status).toBe(200);
    expect((reply.body as RecordsExport).sheets).toHaveLength(SHEETS.length);
    const logged = await database.owner.query(
      `SELECT after FROM audit_log WHERE action = 'export' AND entity_type = 'all_records'
          AND user_id = $1`,
      [proprietor.id],
    );
    expect(logged.rows.map((row) => row.after.format)).toEqual(['csv']);
  });
});
