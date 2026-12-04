import { defineConfig } from 'vitest/config';

// Unit tests only. Tests that need PostgreSQL are *.db.test.ts and run with pnpm test:db.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.db.test.ts', 'node_modules/**', 'dist/**'],
  },
});
