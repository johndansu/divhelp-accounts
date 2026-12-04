import { requireEnv } from './env.js';
import { runMigrations } from './migrate.js';

// pnpm db:migrate
async function main(): Promise<void> {
  await runMigrations(requireEnv('DATABASE_OWNER_URL'), {
    user: requireEnv('APP_DB_USER'),
    password: requireEnv('APP_DB_PASSWORD'),
  });
  console.log('Database is up to date.');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
