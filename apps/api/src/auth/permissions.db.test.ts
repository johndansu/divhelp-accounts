import { Controller, Get, Post } from '@nestjs/common';
import { canStart, POLICY, ROLES, type Action, type Role } from '@divhelp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Can, SignedIn } from './actor.js';
import { createTestDatabase, type TestDatabase } from '../db/test-support/database.js';
import {
  addPerson,
  Browser,
  registerOfficePc,
  signIn,
  startApi,
  type RunningApi,
} from '../db/test-support/api.js';

/**
 * A stand-in controller with one route per row of docs/03, each guarded exactly as a real
 * route would be. The real routes come with their features; this proves the guard applies
 * the map to every row, for every role, before any of them exist.
 */
@Controller('probe')
class ProbeController {
  @Get('signed-in')
  @SignedIn()
  signedIn() {
    return { ok: true };
  }

  // No access rule at all: the guard must refuse it, whoever asks.
  @Get('forgotten')
  forgotten() {
    return { ok: true };
  }

  @Post('forgotten')
  forgottenChange() {
    return { ok: true };
  }
}

const ACTIONS = Object.keys(POLICY) as Action[];
const routeName = (action: Action) => `probe_${action.replace(/\W/g, '_')}`;

for (const action of ACTIONS) {
  const name = routeName(action);
  const prototype = ProbeController.prototype as unknown as Record<string, () => unknown>;
  prototype[name] = () => ({ ok: true });
  const descriptor = Object.getOwnPropertyDescriptor(prototype, name) as PropertyDescriptor;
  Get(`can/${action}`)(prototype, name, descriptor);
  Can(action)(prototype, name, descriptor);
}

let database: TestDatabase;
let api: RunningApi;
const browsers = new Map<Role, Browser>();

beforeAll(async () => {
  database = await createTestDatabase();
  api = await startApi(database, [ProbeController]);
  const admin = await addPerson(database, api.box, 'admin', 'Probe Admin');
  for (const role of ROLES) {
    const person =
      role === 'admin' ? admin : await addPerson(database, api.box, role, `Probe ${role}`);
    const browser = new Browser(api.url);
    if (role === 'accountant') await registerOfficePc(database, browser, admin, 'P');
    await signIn(browser, person);
    browsers.set(role, browser);
  }
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const as = (role: Role) => browsers.get(role) as Browser;

describe('every row of the docs/03 tables', () => {
  it.each(ACTIONS)('%s: allowed and refused as the map says', async (action) => {
    const statuses = Object.fromEntries(
      await Promise.all(
        ROLES.map(
          async (role) => [role, (await as(role).get(`/probe/can/${action}`)).status] as const,
        ),
      ),
    );
    const expected = Object.fromEntries(
      ROLES.map((role) => [role, canStart(role, action) ? 200 : 403]),
    );
    expect(statuses).toEqual(expected);
  });

  it('includes rows each role is refused, so the test can fail', () => {
    for (const role of ROLES) {
      expect(ACTIONS.some((action) => !canStart(role, action))).toBe(true);
      expect(ACTIONS.some((action) => canStart(role, action))).toBe(true);
    }
    // The Proprietor changes nothing directly, but can view.
    expect(canStart('proprietor', 'student.add')).toBe(false);
    expect(canStart('proprietor', 'report.view')).toBe(true);
  });
});

describe('routes without a rule', () => {
  it('are refused for every role, even an Admin', async () => {
    for (const role of ROLES) {
      expect((await as(role).get('/probe/forgotten')).status).toBe(403);
      expect((await as(role).post('/probe/forgotten')).status).toBe(403);
    }
  });

  it('are refused when signed out too', async () => {
    expect((await new Browser(api.url).get('/probe/forgotten')).status).toBe(403);
  });
});

describe('signed-out callers', () => {
  it('are asked to sign in for any guarded route', async () => {
    const stranger = new Browser(api.url);
    expect((await stranger.get('/probe/signed-in')).status).toBe(401);
    expect((await stranger.get('/probe/can/student.view')).status).toBe(401);
  });

  it('cannot pass a made-up session cookie', async () => {
    const forger = new Browser(api.url);
    forger.cookies.set('divhelp_session', 'not-a-real-token');
    expect((await forger.get('/probe/signed-in')).status).toBe(401);
  });
});

describe('anyone signed in', () => {
  it('can reach a @SignedIn route', async () => {
    for (const role of ROLES) expect((await as(role).get('/probe/signed-in')).status).toBe(200);
  });
});
