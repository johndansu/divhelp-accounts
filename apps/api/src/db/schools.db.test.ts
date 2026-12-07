import { COLLEGE, PRIMARY_SCHOOL, SCHOOLS } from '@divhelp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSeedData } from './seed/build.js';
import { insertSeedData } from './seed/insert.js';
import { createTestDatabase, type TestDatabase } from './test-support/database.js';

// The two schools (John, 7 Dec 2026): written by migration 0009, read by the sign-in screen
// from packages/shared, so the two must agree.

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
  await insertSeedData(database.appDb, buildSeedData());
});

afterAll(async () => {
  await database?.drop();
});

describe('the two schools', () => {
  it('the migrations write exactly the schools the app knows: crest, motto, addresses, phone, email', async () => {
    const { rows } = await database.owner.query(
      'SELECT id, name, motto, logo_key, addresses, phone, email FROM schools ORDER BY name',
    );
    expect(rows).toEqual(
      [...SCHOOLS]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((school) => ({
          id: school.id,
          name: school.name,
          motto: school.motto,
          logo_key: school.logoKey,
          addresses: [...school.addresses],
          phone: school.phone,
          email: school.email,
        })),
    );
  });

  it('Creche to Grade 6 belong to Div-Help Schools, JSS 1 to SS 3 to the College', async () => {
    const { rows } = await database.owner.query<{ name: string; school_id: string }>(
      'SELECT name, school_id FROM classes ORDER BY level_order',
    );
    const college = rows.filter((row) => row.school_id === COLLEGE.id).map((row) => row.name);
    const primary = rows
      .filter((row) => row.school_id === PRIMARY_SCHOOL.id)
      .map((row) => row.name);
    expect(college).toEqual(['JSS 1', 'JSS 2', 'JSS 3', 'SS 1', 'SS 2', 'SS 3']);
    expect(primary).toEqual([
      'Creche',
      'Nursery 1',
      'Nursery 2',
      'Grade 1',
      'Grade 2',
      'Grade 3',
      'Grade 4',
      'Grade 5',
      'Grade 6',
    ]);
  });

  it('a class cannot be saved without its school', async () => {
    await expect(
      database.owner.query(
        "INSERT INTO classes (id, name, level_order) VALUES ('01a24fce-0000-7000-8000-000000000001', 'No school', 98)",
      ),
    ).rejects.toThrow(/school_id/);
  });
});
