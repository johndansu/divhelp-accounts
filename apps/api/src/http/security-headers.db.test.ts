import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../db/test-support/database.js';
import { startApi, type RunningApi } from '../db/test-support/api.js';
import { SECURITY_HEADERS } from './security-headers.js';

let database: TestDatabase;
let api: RunningApi;

beforeAll(async () => {
  database = await createTestDatabase();
  api = await startApi(database);
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

describe('every API answer tells browsers and proxies not to keep it (prompt 19)', () => {
  it.each(['/health', '/auth/me'])('%s', async (path) => {
    const response = await fetch(`${api.url}${path}`);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(response.headers.get(name), name).toBe(value);
    }
    expect(response.headers.get('x-powered-by')).toBeNull();
    // The PCs read the server's time from this header (docs/06 §10): it must stay.
    expect(response.headers.get('date')).not.toBeNull();
  });
});
