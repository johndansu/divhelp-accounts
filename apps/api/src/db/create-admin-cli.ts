import { parseArgs } from 'node:util';
import { authenticatorRequired } from '../auth/authenticator-setting.js';
import { createLogin } from './create-login.js';
import { connect } from './database.js';
import { requireEnv } from './env.js';

/** "the Proprietor's login", "an Admin login": the school's words, with the right article. */
function loginWords(role: string): string {
  if (role === 'proprietor') return "the Proprietor's login";
  if (role === 'admin') return 'an Admin login';
  return `a login (${role})`;
}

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
    console.log(`Created ${loginWords(values.role)} for ${login.email}.`);
    console.log(`Temporary password: ${login.temporaryPassword}`);
    // The login is made with must_change_password, so the app itself asks for their own one.
    console.log(
      authenticatorRequired()
        ? 'Pass it on in person. It works for one sign-in: they choose their own password, then set up their authenticator app.'
        : 'Pass it on in person. It works for one sign-in: the app asks them to choose their own password straight away.',
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
