import { defineConfig } from 'vitest/config';

// Tests against a real PostgreSQL 16. Each file makes its own throwaway database, using
// DATABASE_OWNER_URL from .env (start it with docker compose up -d) or from CI.
export default defineConfig({
  test: {
    include: ['src/**/*.db.test.ts'],
    setupFiles: ['src/db/test-support/load-env.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
