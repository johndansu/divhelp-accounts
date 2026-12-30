import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import type { Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { newId, type Role } from '@divhelp/shared';
import { AppModule } from '../../app.module.js';
import { currentCode, hashPassword, hashToken, newAuthenticator } from '../../auth/credentials.js';
import { SecretBox } from '../../crypto/secret-box.js';
import { allowLargeUploads } from '../../http/body-limit.js';
import { addSecurityHeaders } from '../../http/security-headers.js';
import { devices, users } from '../schema/index.js';
import type { TestDatabase } from './database.js';

export interface RunningApi {
  readonly url: string;
  readonly box: SecretBox;
  close(): Promise<void>;
}

/** The real API on a free port, talking to the test database as the API's own login. */
export async function startApi(
  database: TestDatabase,
  extraControllers: Type[] = [],
): Promise<RunningApi> {
  const key = randomBytes(32).toString('base64');
  process.env.DATABASE_URL = database.appUrl;
  process.env.DATA_ENCRYPTION_KEY = key;
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
    controllers: extraControllers,
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  addSecurityHeaders(app);
  allowLargeUploads(app);
  await app.listen(0, '127.0.0.1');
  return { url: await app.getUrl(), box: new SecretBox(key), close: () => app.close() };
}

export interface Reply {
  readonly status: number;
  readonly body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** A browser stand-in: sends JSON and keeps the cookies the API sets, as a browser would. */
export class Browser {
  readonly cookies = new Map<string, string>();

  constructor(private readonly baseUrl: string) {}

  get(path: string): Promise<Reply> {
    return this.call('GET', path);
  }

  post(path: string, body: unknown = {}, contentType = 'application/json'): Promise<Reply> {
    return this.call('POST', path, body, contentType);
  }

  put(path: string, body: unknown): Promise<Reply> {
    return this.call('PUT', path, body);
  }

  async call(
    method: string,
    path: string,
    body?: unknown,
    contentType = 'application/json',
  ): Promise<Reply> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = contentType;
    if (this.cookies.size > 0) {
      headers.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    const response = await fetch(this.baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = '', ...attributes] = cookie.split(';');
      const index = pair.indexOf('=');
      const name = pair.slice(0, index).trim();
      const expired = attributes.some((attribute) =>
        /expires=thu, 01 jan 1970/i.test(attribute.trim()),
      );
      if (expired || pair.slice(index + 1) === '') this.cookies.delete(name);
      else this.cookies.set(name, pair.slice(index + 1));
    }
    const text = await response.text();
    return { status: response.status, body: text === '' ? null : JSON.parse(text) };
  }
}

export interface Person {
  readonly id: string;
  readonly email: string;
  readonly password: string;
  readonly role: Role;
  /** The authenticator secret, for the roles that need a code. */
  readonly secret: string | null;
}

/** Adds a person who can sign in. The Proprietor and Admins get an authenticator app set up. */
export async function addPerson(
  database: TestDatabase,
  box: SecretBox,
  role: Role,
  name: string,
  options: { withAuthenticator?: boolean } = {},
): Promise<Person> {
  const id = newId();
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}@example.com`;
  const password = `${name}-password-123`;
  const withAuthenticator = options.withAuthenticator ?? role !== 'accountant';
  const secret = withAuthenticator ? (await newAuthenticator(email)).secret : null;
  await database.appDb.insert(users).values({
    id,
    fullName: name,
    email,
    role,
    passwordHash: await hashPassword(password),
    totpSecret: secret === null ? null : box.seal(secret),
    mfaEnabled: secret !== null,
  });
  return { id, email, password, role, secret };
}

/** Registers an office PC directly and puts its cookie in the browser, as an Admin's setup would. */
export async function registerOfficePc(
  database: TestDatabase,
  browser: Browser,
  owner: Person,
  prefix: string,
): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const id = newId();
  await database.appDb.insert(devices).values({
    id,
    userId: owner.id,
    name: `Office PC ${prefix}`,
    receiptPrefix: prefix,
    tokenHash: hashToken(token),
  });
  browser.cookies.set('divhelp_device', token);
  return id;
}

/** Signs in all the way, with the code where the role needs one. */
export async function signIn(browser: Browser, person: Person): Promise<void> {
  const first = await browser.post('/auth/sign-in', {
    email: person.email,
    password: person.password,
  });
  if (first.status !== 200)
    throw new Error(`Sign-in failed: ${first.status} ${JSON.stringify(first.body)}`);
  if (first.body.stage === 'awaiting_code') {
    const second = await browser.post('/auth/code', { code: currentCode(person.secret as string) });
    if (second.status !== 200)
      throw new Error(`Code failed: ${second.status} ${JSON.stringify(second.body)}`);
  }
}
