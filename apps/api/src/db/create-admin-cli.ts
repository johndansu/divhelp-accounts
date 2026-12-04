import { parseArgs } from 'node:util';
import { createLogin } from './create-login.js';
import { connect } from './database.js';
import { requireEnv } from './env.js';

// pnpm db:create-admin --name "Full Name" --email someone@example.com --role proprietor|admin
async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      name: { type: 'string' },
      email: { type: 'string' },
      role: { type: 'string', default: 'admin' },
    },
  });
  if (values.name === undefined || values.email === undefined) {
    throw new Error(
      'Usage: pnpm db:create-admin --name "Full Name" --email someone@example.com --role proprietor|admin',
    );
  }
  const { pool, db } = connect(requireEnv('DATABASE_URL'));
  try {
    const login = await createLogin(db, {
      fullName: values.name,
      email: values.email,
      role: values.role,
    });
    console.log(`Created a ${values.role} login for ${login.email}.`);
    console.log(`Temporary password: ${login.temporaryPassword}`);
    console.log(
      'Pass it on in person. They set up their authenticator app at their first sign-in.',
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
