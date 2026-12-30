import { parseArgs } from 'node:util';
import { connect } from './database.js';
import { requireEnv } from './env.js';
import { resetAuthenticator } from './reset-authenticator.js';

// pnpm db:reset-authenticator --email someone@example.com
async function main(): Promise<void> {
  const { values } = parseArgs({ options: { email: { type: 'string' } } });
  if (values.email === undefined) {
    throw new Error('Usage: pnpm db:reset-authenticator --email someone@example.com');
  }
  const { pool, db } = connect(requireEnv('DATABASE_URL'));
  try {
    const person = await resetAuthenticator(db, values.email);
    console.log(`Reset the authenticator app for ${person.fullName} (${person.email}).`);
    console.log(
      'They are signed out everywhere, and set up their authenticator app again when they next sign in.',
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
