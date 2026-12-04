import { existsSync } from 'node:fs';
import { defineConfig } from 'drizzle-kit';

// Generating migrations reads only the schema files; it never connects to a database.
// Hand-written SQL (triggers, grants, functions) goes in custom migrations:
// pnpm --filter @divhelp/api db:generate --custom --name <what-it-does>
//
// pnpm db:studio browses the local database. It connects as the API's own login
// (DATABASE_URL), so money records stay locked there too.
if (existsSync('../../.env')) process.loadEnvFile('../../.env');
const url = process.env.DATABASE_URL;

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './drizzle',
  strict: true,
  verbose: true,
  ...(url ? { dbCredentials: { url } } : {}),
});
