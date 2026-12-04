import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { connect, type Db } from '../database.js';
import { requireEnv } from '../env.js';
import { runMigrations } from '../migrate.js';

export interface TestDatabase {
  /** Connected as the owner, who runs migrations. */
  readonly owner: pg.Pool;
  /** Connected as the API's own login, with only the divhelp_app role's rights. */
  readonly app: pg.Pool;
  readonly appDb: Db;
  /** The API login's connection string, for starting the API against this database. */
  readonly appUrl: string;
  drop(): Promise<void>;
}

const APP_LOGIN = 'divhelp_api_test';

function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

/** A new, empty database with every migration applied. Dropped again by drop(). */
export async function createTestDatabase(): Promise<TestDatabase> {
  const ownerUrl = requireEnv('DATABASE_OWNER_URL');
  const name = `divhelp_test_${process.pid}_${randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ownerUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const testOwnerUrl = withDatabase(ownerUrl, name);
  const password = randomBytes(18).toString('base64url');
  await runMigrations(testOwnerUrl, { user: APP_LOGIN, password });

  const appUrl = new URL(testOwnerUrl);
  appUrl.username = APP_LOGIN;
  appUrl.password = password;

  const owner = new pg.Pool({ connectionString: testOwnerUrl });
  const { pool: app, db: appDb } = connect(appUrl.toString());

  return {
    owner,
    app,
    appDb,
    appUrl: appUrl.toString(),
    async drop() {
      await Promise.all([owner.end(), app.end()]);
      const cleanup = new pg.Client({ connectionString: ownerUrl });
      await cleanup.connect();
      await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await cleanup.end();
    },
  };
}
