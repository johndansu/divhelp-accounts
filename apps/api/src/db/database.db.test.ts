import { is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { newId } from '@divhelp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from './migrate.js';
import * as schema from './schema/index.js';
import { buildSeedData, type SeedData } from './seed/build.js';
import { insertSeedData } from './seed/insert.js';
import { createTestDatabase, type TestDatabase } from './test-support/database.js';

const APPEND_ONLY = [
  'ledger_entries',
  'payments',
  'cash_movements',
  'stock_movements',
  'audit_log',
  'balance_checks',
  'payroll_remittances',
];

let database: TestDatabase;
let seed: SeedData;

beforeAll(async () => {
  database = await createTestDatabase();
  seed = buildSeedData();
  await insertSeedData(database.appDb, seed);
});

afterAll(async () => {
  await database?.drop();
});

/** The error PostgreSQL raises, or null if the statement worked. */
async function failure(
  pool: TestDatabase['owner'],
  text: string,
  values: unknown[] = [],
): Promise<{ code: string; message: string } | null> {
  try {
    await pool.query(text, values);
    return null;
  } catch (error) {
    const { code, message } = error as { code: string; message: string };
    return { code, message };
  }
}

const anyRow = async (table: string): Promise<string> => {
  const { rows } = await database.owner.query<{ id: string }>(`SELECT id FROM ${table} LIMIT 1`);
  return rows[0]?.id as string;
};

describe('migrations', () => {
  it('create every table in the schema on an empty database', async () => {
    const expected = Object.values(schema)
      .filter((value) => is(value, PgTable))
      .map((table) => getTableConfig(table as PgTable).name)
      .sort();
    const { rows } = await database.owner.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
    );
    expect(rows.map((row) => row.table_name)).toEqual(expected);
    // 51 from step 03, sessions (step 04), four sync tables (step 05), field_edits (step 07),
    // payslip_adjustments and payroll_remittances (step 11), schools and previous_admission_numbers (7 Dec 2026),
    // import_runs, import_files and import_mappings (step 16), staff_rents (rent relief, 1 Jan 2027)
    expect(expected).toHaveLength(65);
  });

  it('do nothing when run again', async () => {
    const ownerUrl = new URL(process.env.DATABASE_OWNER_URL as string);
    ownerUrl.pathname = `/${(await database.owner.query('SELECT current_database() AS db')).rows[0].db}`;
    await expect(runMigrations(ownerUrl.toString())).resolves.toBeUndefined();
  });
});

describe('append-only tables', () => {
  it.each(APPEND_ONLY)('the app role cannot UPDATE, DELETE or TRUNCATE %s', async (table) => {
    for (const statement of [
      `UPDATE ${table} SET version = version + 1`,
      `DELETE FROM ${table}`,
      `TRUNCATE ${table} CASCADE`,
    ]) {
      expect(await failure(database.app, statement)).toMatchObject({ code: '42501' });
    }
  });

  it.each(['ledger_entries', 'payments', 'cash_movements', 'audit_log'])(
    'even the owner cannot UPDATE, DELETE or TRUNCATE %s',
    async (table) => {
      const id = await anyRow(table);
      const update = await failure(
        database.owner,
        `UPDATE ${table} SET version = 2 WHERE id = $1`,
        [id],
      );
      expect(update).toMatchObject({ code: '23001' });
      expect(update?.message).toContain('append-only');
      expect(
        await failure(database.owner, `DELETE FROM ${table} WHERE id = $1`, [id]),
      ).toMatchObject({ code: '23001' });
      expect(await failure(database.owner, `TRUNCATE ${table} CASCADE`)).toMatchObject({
        code: '23001',
      });
    },
  );

  it('the app role can still add rows', async () => {
    const entry = seed.ledgerEntries[0];
    const id = newId();
    await database.app.query(
      `INSERT INTO ledger_entries (id, student_id, term_id, entry_type, amount_kobo, posted_on, fee_item_id)
       VALUES ($1, $2, $3, 'charge', 100, '2026-11-30', $4)`,
      [id, entry?.studentId, entry?.termId, entry?.feeItemId],
    );
    const reversal = await failure(
      database.app,
      `INSERT INTO ledger_entries (id, student_id, term_id, entry_type, amount_kobo, posted_on, reverses_entry_id, reason)
       VALUES ($1, $2, $3, 'reversal', -100, '2026-11-30', $4, 'Test charge')`,
      [newId(), entry?.studentId, entry?.termId, id],
    );
    expect(reversal).toBeNull();
  });

  it('nothing is deleted anywhere: the app role has no DELETE on setup tables', async () => {
    expect(await failure(database.app, 'DELETE FROM students')).toMatchObject({ code: '42501' });
    expect(await failure(database.app, 'DELETE FROM fee_items')).toMatchObject({ code: '42501' });
  });
});

describe('ledger checks', () => {
  const insertEntry = (fields: Record<string, unknown>) => {
    const entry = seed.ledgerEntries[0];
    const row = {
      id: newId(),
      student_id: entry?.studentId,
      term_id: entry?.termId,
      posted_on: '2026-11-30',
      ...fields,
    };
    const columns = Object.keys(row);
    return failure(
      database.app,
      `INSERT INTO ledger_entries (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
      Object.values(row).map((value) => (typeof value === 'bigint' ? String(value) : value)),
    );
  };

  it('refuses an amount with the wrong sign for its type', async () => {
    expect(await insertEntry({ entry_type: 'charge', amount_kobo: -100 })).toMatchObject({
      code: '23514',
    });
    expect(await insertEntry({ entry_type: 'payment', amount_kobo: 100 })).toMatchObject({
      code: '23514',
    });
    expect(await insertEntry({ entry_type: 'discount', amount_kobo: 0 })).toMatchObject({
      code: '23514',
    });
  });

  it('refuses a reversal without a reason, of the wrong amount, or of an entry already reversed', async () => {
    const [reversal] = seed.reversalEntries;
    const payment = seed.ledgerEntries.find(
      (e) => e.entryType === 'payment' && e.id !== reversal?.reversesEntryId,
    );
    const studentOf = { student_id: payment?.studentId };
    expect(
      await insertEntry({
        ...studentOf,
        entry_type: 'reversal',
        amount_kobo: -(payment?.amountKobo as bigint),
        reverses_entry_id: payment?.id,
      }),
    ).toMatchObject({ code: '23514' });
    expect(
      await insertEntry({
        ...studentOf,
        entry_type: 'reversal',
        amount_kobo: 1,
        reverses_entry_id: payment?.id,
        reason: 'Wrong amount',
      }),
    ).toMatchObject({ code: '23514' });
    expect(
      await insertEntry({
        student_id: reversal?.studentId,
        entry_type: 'reversal',
        amount_kobo: reversal?.amountKobo,
        reverses_entry_id: reversal?.reversesEntryId,
        reason: 'Second reversal',
      }),
    ).toMatchObject({ code: '23505' });
  });

  it('refuses a second open term', async () => {
    const planned = seed.terms.find((term) => term.status === 'planned');
    expect(
      await failure(database.app, `UPDATE terms SET status = 'open' WHERE id = $1`, [planned?.id]),
    ).toMatchObject({ code: '23505' });
  });
});

describe('payslips', () => {
  it('can change while the run is a draft and are locked once it is submitted', async () => {
    const runId = newId();
    const payslipId = newId();
    const staffId = seed.staff[0]?.id;
    await database.app.query(`INSERT INTO payroll_runs (id, month) VALUES ($1, '2026-11-01')`, [
      runId,
    ]);
    await database.app.query(
      `INSERT INTO payslips (id, payroll_run_id, staff_id, days_employed, days_in_month, gross_kobo, total_deductions_kobo, net_kobo)
       VALUES ($1, $2, $3, 30, 30, 15000000, 1500000, 13500000)`,
      [payslipId, runId, staffId],
    );
    const lineId = newId();
    await database.app.query(
      `INSERT INTO payslip_lines (id, payslip_id, description, amount_kobo) VALUES ($1, $2, 'Basic', 15000000)`,
      [lineId, payslipId],
    );
    expect(
      await failure(database.app, `UPDATE payslips SET gross_kobo = 16000000 WHERE id = $1`, [
        payslipId,
      ]),
    ).toBeNull();
    expect(
      await failure(database.app, `DELETE FROM payslips WHERE id = $1`, [payslipId]),
    ).toMatchObject({ code: '42501' });

    await database.app.query(`UPDATE payroll_runs SET status = 'submitted' WHERE id = $1`, [runId]);
    expect(
      await failure(database.app, `UPDATE payslips SET gross_kobo = 1 WHERE id = $1`, [payslipId]),
    ).toMatchObject({ code: '23001' });
    expect(
      await failure(database.app, `UPDATE payslip_lines SET amount_kobo = 1 WHERE id = $1`, [
        lineId,
      ]),
    ).toMatchObject({ code: '23001' });
    expect(
      await failure(database.app, `DELETE FROM payslip_lines WHERE id = $1`, [lineId]),
    ).toMatchObject({ code: '23001' });
    expect(
      await failure(database.owner, `DELETE FROM payslips WHERE id = $1`, [payslipId]),
    ).toMatchObject({ code: '23001' });

    // Rejected runs go back to draft and can be edited again (rules §11).
    await database.app.query(`UPDATE payroll_runs SET status = 'draft' WHERE id = $1`, [runId]);
    expect(
      await failure(database.app, `UPDATE payslips SET gross_kobo = 15000000 WHERE id = $1`, [
        payslipId,
      ]),
    ).toBeNull();

    // Once approved, a run cannot slip back to draft to unlock its payslips.
    await database.app.query(`UPDATE payroll_runs SET status = 'submitted' WHERE id = $1`, [runId]);
    await database.app.query(`UPDATE payroll_runs SET status = 'approved' WHERE id = $1`, [runId]);
    expect(
      await failure(database.app, `UPDATE payroll_runs SET status = 'draft' WHERE id = $1`, [
        runId,
      ]),
    ).toMatchObject({ code: '23001' });
    expect(
      await failure(database.app, `UPDATE payroll_runs SET total_net_kobo = 1 WHERE id = $1`, [
        runId,
      ]),
    ).toMatchObject({ code: '23001' });
  });
});

describe('balance cache', () => {
  it('after seeding, every cached balance equals the sum of its ledger', async () => {
    const { rows } = await database.owner.query<{ students: string; wrong: string }>(
      `SELECT count(*) AS students,
              count(*) FILTER (WHERE balance_kobo <> divhelp_ledger_balance(id)) AS wrong
       FROM students`,
    );
    expect(rows[0]).toEqual({ students: '300', wrong: '0' });
  });

  it('the nightly check records no differences, then finds and reports a wrong cache', async () => {
    const clean = await database.app.query(`SELECT * FROM divhelp_check_balances($1)`, [newId()]);
    expect(clean.rows[0]).toMatchObject({
      students_checked: 300,
      differences_found: 0,
      differences: [],
    });

    const studentId = await anyRow('students');
    const ledger = (
      await database.owner.query('SELECT divhelp_ledger_balance($1) AS kobo', [studentId])
    ).rows[0].kobo as string;
    await database.owner.query(
      'UPDATE students SET balance_kobo = balance_kobo + 1 WHERE id = $1',
      [studentId],
    );

    const dirty = await database.app.query(`SELECT * FROM divhelp_check_balances($1)`, [newId()]);
    expect(dirty.rows[0]).toMatchObject({
      differences_found: 1,
      differences: [
        { student_id: studentId, ledger_kobo: ledger, cached_kobo: String(BigInt(ledger) + 1n) },
      ],
    });

    const fixed = await database.app.query('SELECT divhelp_rebuild_balances() AS fixed');
    expect(fixed.rows[0]).toEqual({ fixed: 1 });
    const after = await database.app.query(`SELECT * FROM divhelp_check_balances($1)`, [newId()]);
    expect(after.rows[0]).toMatchObject({ differences_found: 0 });
  });
});

describe('search', () => {
  it('finds students by part of a name with the trigram index', async () => {
    const student = seed.students[0];
    const { rows } = await database.app.query<{ id: string }>(
      `SELECT id FROM students
       WHERE (first_name || ' ' || coalesce(middle_name, '') || ' ' || last_name) ILIKE $1`,
      [`%${student?.lastName.slice(1, 5)}%`],
    );
    expect(rows.map((row) => row.id)).toContain(student?.id);
  });
});
