import { defineConfig } from 'drizzle-kit';

// Generating migrations reads only the schema files; it never connects to a database.
// Hand-written SQL (triggers, grants, functions) goes in custom migrations:
// pnpm --filter @divhelp/api db:generate --custom --name <what-it-does>
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './drizzle',
  strict: true,
  verbose: true,
});
