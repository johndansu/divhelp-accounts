import {
  canStart,
  newId,
  ROLES,
  SYNC_ACTION_PERMISSION,
  SYNC_ACTIONS,
  type Role,
  type SyncAction,
  type UploadEntry,
} from '@divhelp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../db/test-support/database.js';
import {
  addPerson,
  Browser,
  registerOfficePc,
  signIn,
  startApi,
  type Person,
  type RunningApi,
} from '../db/test-support/api.js';

// CLAUDE.md rule 12 for the queue: most writes reach the server through POST /sync/upload, so
// the guard's route rule is not enough. Each entry is checked against its author's role
// (docs/03 through SYNC_ACTION_PERMISSION) before anything in it is read, so an empty payload
// is enough to prove the refusal. Security review, prompt 19 (30 Dec 2026).

let database: TestDatabase;
let api: RunningApi;
const people = new Map<Role, Person>();
/** Each person signed in on the same office PC, so each uploads their own work (S1). */
const browsers = new Map<Role, Browser>();

beforeAll(async () => {
  database = await createTestDatabase();
  api = await startApi(database);
  for (const role of ROLES)
    people.set(role, await addPerson(database, api.box, role, `Sync ${role}`));
  const admin = people.get('admin') as Person;
  const pc = new Browser(api.url);
  await registerOfficePc(database, pc, admin, 'S');
  // Everyone signs in on this PC and sends their own work, so only the role can be the
  // reason for a refusal.
  for (const [role, person] of people) {
    const browser = new Browser(api.url);
    browser.cookies.set('divhelp_device', pc.cookies.get('divhelp_device') as string);
    await signIn(browser, person);
    browsers.set(role, browser);
  }
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const refused = ROLES.flatMap((role) =>
  SYNC_ACTIONS.filter((action) => !canStart(role, SYNC_ACTION_PERMISSION[action])).map(
    (action) => ({ role, action }),
  ),
);

describe('a queue entry is refused when its author’s role may not do it (docs/03)', () => {
  it('covers the roles that are refused something', () => {
    // An Admin does everything an accountant does, plus the Admin work; what an Admin may not
    // decide (write-offs, disposals) they may still ask for, so no queue entry is refused.
    expect(new Set(refused.map((item) => item.role))).toEqual(
      new Set(['accountant', 'proprietor']),
    );
    // The Admin-only work in docs/03 is among what an accountant is refused. Bank statements
    // and reconciliations are not queue work at all: they are online only (money/bank.db.test).
    const accountant = refused.filter((item) => item.role === 'accountant').map((i) => i.action);
    for (const action of ['receipt.cancel_refused', 'payroll.mark_paid', 'term.start'] as const) {
      expect(accountant).toContain(action);
    }
    // The Proprietor "changes nothing directly": he may only have an export logged.
    const proprietorMay = SYNC_ACTIONS.filter((action) =>
      canStart('proprietor', SYNC_ACTION_PERMISSION[action]),
    );
    expect(proprietorMay).toEqual(['export.record']);
  });

  it.each(refused)('$action made by the $role', async ({ role, action }) => {
    const entry = {
      id: newId(),
      action: action as SyncAction,
      authorId: (people.get(role) as Person).id,
      madeAt: new Date().toISOString(),
      payload: {},
    } as UploadEntry;
    const reply = await (browsers.get(role) as Browser).post('/sync/upload', {
      entries: [entry],
    });
    expect(reply.status).toBe(200);
    expect(reply.body.results).toEqual([
      {
        id: entry.id,
        status: 'refused',
        reason: 'The person who made this is not allowed to do it.',
      },
    ]);
  });
});
