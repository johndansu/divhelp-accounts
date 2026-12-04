import { connect } from './database.js';
import { requireEnv } from './env.js';
import { buildSeedData } from './seed/build.js';
import { insertSeedData } from './seed/insert.js';

// pnpm db:seed: sample data for development, written through the API's own database role.
async function main(): Promise<void> {
  const { pool, db } = connect(requireEnv('DATABASE_URL'));
  try {
    const data = buildSeedData();
    await insertSeedData(db, data);
    console.log(
      `Seeded ${data.students.length} students, ${data.payments.length} payments and ${data.staff.length} staff.`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
