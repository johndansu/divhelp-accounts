// The API for the browser tests (apps/web/e2e), on its own throwaway database.
// Run after `pnpm --filter @divhelp/api build`. Needs DATABASE_OWNER_URL, as pnpm test:db does.
// Writes the people and PCs it made to apps/web/e2e/.fixtures.json for the tests to read.
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const require = createRequire(import.meta.url);
const { runMigrations } = require('../dist/db/migrate.js');
const { connect } = require('../dist/db/database.js');
const { buildSeedData } = require('../dist/db/seed/build.js');
const { insertSeedData } = require('../dist/db/seed/insert.js');
const { hashPassword, hashToken } = require('../dist/auth/credentials.js');
const { devices, users } = require('../dist/db/schema/index.js');
const { newId } = require('@divhelp/shared');

const PORT = process.env.E2E_API_PORT ?? '3100';
const DATABASE = 'divhelp_e2e';
const APP_LOGIN = 'divhelp_api_e2e';
const FIXTURES = fileURLToPath(new URL('../../web/e2e/.fixtures.json', import.meta.url));

const ownerUrl = process.env.DATABASE_OWNER_URL;
if (!ownerUrl) throw new Error('Set DATABASE_OWNER_URL (see .env.example).');

// A fresh database every run, so tests never see an earlier run's payments.
const admin = new pg.Client({ connectionString: ownerUrl });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`);
await admin.query(`CREATE DATABASE ${DATABASE}`);
await admin.end();

const testOwnerUrl = new URL(ownerUrl);
testOwnerUrl.pathname = `/${DATABASE}`;
const password = randomBytes(18).toString('base64url');
await runMigrations(testOwnerUrl.toString(), { user: APP_LOGIN, password });
const appUrl = new URL(testOwnerUrl);
appUrl.username = APP_LOGIN;
appUrl.password = password;

const { pool, db } = connect(appUrl.toString());
const seed = buildSeedData();
await insertSeedData(db, seed);

async function person(name, role = 'accountant') {
  const id = newId();
  const email = `${name.toLowerCase()}@e2e.example.com`;
  const secret = `${name}-e2e-password`;
  await db.insert(users).values({
    id,
    fullName: `${name} E2E`,
    email,
    role,
    passwordHash: await hashPassword(secret),
  });
  return { id, email, password: secret };
}
const owner = await person('Owner');
async function pc(prefix) {
  const id = newId();
  const token = randomBytes(32).toString('base64url');
  await db.insert(devices).values({
    id,
    userId: owner.id,
    name: `E2E PC ${prefix}`,
    receiptPrefix: prefix,
    tokenHash: hashToken(token),
  });
  return { id, prefix, token };
}

const debtors = (
  await pool.query('SELECT id FROM students ORDER BY balance_kobo DESC, admission_no LIMIT 12')
).rows.map((row) => row.id);
const fixtures = {
  ada: await person('Ada'),
  bola: await person('Bola'),
  // Codes are off (John, 4 Dec 2026), so these sign in with a password alone.
  admin: await person('Funmi', 'admin'),
  proprietor: await person('Pops', 'proprietor'),
  pcs: { P: await pc('P'), Q: await pc('Q'), R: await pc('R') },
  students: debtors,
  bankId: seed.moneyAccounts.find((account) => account.kind === 'bank').id,
};
// PC R last synced two hours ago and is never used: the Proprietor's Overview marks it
// Behind (docs/06 §13, offline scenario 9).
await pool.query(`UPDATE devices SET last_synced_at = now() - interval '2 hours' WHERE id = $1`, [
  fixtures.pcs.R.id,
]);
await pool.end();
writeFileSync(FIXTURES, JSON.stringify(fixtures, null, 2));

process.env.DATABASE_URL = appUrl.toString();
process.env.DATA_ENCRYPTION_KEY = randomBytes(32).toString('base64');
process.env.API_PORT = PORT;
// The flows sign the Proprietor and Admins in with a password alone, whatever .env says; the
// code screen has its own spec (code.spec.ts) and the server's codes their own db tests.
process.env.AUTHENTICATOR_REQUIRED = 'false';
require('../dist/main.js');
