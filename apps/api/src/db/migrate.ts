import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

/** apps/api/drizzle, from src/db when tested and from dist/db when built. */
export const MIGRATIONS_FOLDER = path.resolve(__dirname, '../../drizzle');

/** The API's own login, which gets only the divhelp_app role's rights. */
export interface AppLogin {
  readonly user: string;
  readonly password: string;
}

/**
 * Runs every migration not yet applied, as the database owner, then re-applies the app
 * role's grants so tables added by new migrations get them too.
 */
export async function runMigrations(ownerUrl: string, appLogin?: AppLogin): Promise<void> {
  const pool = new pg.Pool({ connectionString: ownerUrl, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_FOLDER });
    await pool.query('SELECT divhelp_grant_app_role()');
    if (appLogin) await ensureAppLogin(pool, appLogin);
  } finally {
    await pool.end();
  }
}

async function ensureAppLogin(pool: pg.Pool, login: AppLogin): Promise<void> {
  if (!/^[a-z_][a-z0-9_]*$/.test(login.user)) {
    throw new Error('APP_DB_USER must be lowercase letters, digits and underscores.');
  }
  if (login.password.length < 12) {
    throw new Error('APP_DB_PASSWORD must be at least 12 characters.');
  }
  // CREATE ROLE takes no query parameters, so the name and password are escaped by pg.
  const client = await pool.connect();
  try {
    const user = client.escapeIdentifier(login.user);
    const password = client.escapeLiteral(login.password);
    const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [
      login.user,
    ]);
    const verb = rowCount === 0 ? 'CREATE' : 'ALTER';
    await client.query(
      `${verb} ROLE ${user} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD ${password}`,
    );
    await client.query(`GRANT divhelp_app TO ${user}`);
  } finally {
    client.release();
  }
}
