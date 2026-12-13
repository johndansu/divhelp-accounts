import { readFileSync } from 'node:fs';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

/** Written by apps/api/scripts/e2e-server.mjs when the test API starts. */
export interface Fixtures {
  readonly ada: Person;
  readonly bola: Person;
  readonly admin: Person;
  readonly proprietor: Person;
  readonly pcs: Record<
    'P' | 'Q' | 'R',
    { readonly id: string; readonly prefix: string; readonly token: string }
  >;
  readonly students: readonly string[];
  readonly bankId: string;
}
export interface Person {
  readonly id: string;
  readonly email: string;
  readonly password: string;
}

export function fixtures(): Fixtures {
  return JSON.parse(readFileSync(new URL('./.fixtures.json', import.meta.url), 'utf8')) as Fixtures;
}

export interface Status {
  state: string;
  waiting: number;
  flagged: number;
  lastSyncAt: string | null;
}

/** The registered office PC's cookie, as the Admin's setup leaves it in the browser. */
export async function registerPc(context: BrowserContext, token: string): Promise<void> {
  await context.addCookies([
    {
      name: 'divhelp_device',
      value: token,
      domain: 'localhost',
      path: '/',
      httpOnly: true,
      sameSite: 'Strict',
    },
  ]);
}

/**
 * One office PC in a browser tab. The screens come in step 06, so the test drives the PC's
 * local data through the dev hook main.tsx exposes.
 */
export class OfficePc {
  constructor(readonly page: Page) {}

  static async start(browser: Browser, token: string, person: Person): Promise<OfficePc> {
    const context = await browser.newContext();
    await registerPc(context, token);
    const pc = new OfficePc(await context.newPage());
    await pc.page.goto('/');
    await pc.signIn(person);
    await pc.open();
    await pc.syncedOnline();
    return pc;
  }

  async signIn(person: Person): Promise<void> {
    const status = await this.page.evaluate(
      async ({ email, password }) =>
        (
          await fetch('/api/auth/sign-in', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email, password }),
          })
        ).status,
      person,
    );
    expect(status).toBe(200);
  }

  async open(): Promise<void> {
    await this.page.evaluate(async () => {
      const hook = (window as unknown as { __divhelp: { openLocalData(): Promise<unknown> } })
        .__divhelp;
      Object.assign(window, { __local: await hook.openLocalData() });
    });
  }

  status(): Promise<Status> {
    return this.page.evaluate(() =>
      (
        window as unknown as { __local: { engine: { status(): Promise<Status> } } }
      ).__local.engine.status(),
    );
  }

  syncNow(): Promise<Status> {
    return this.page.evaluate(() =>
      (
        window as unknown as { __local: { engine: { syncNow(): Promise<Status> } } }
      ).__local.engine.syncNow(),
    );
  }

  /** Syncs until nothing waits and the copy is current. */
  async syncedOnline(): Promise<Status> {
    let status = await this.syncNow();
    for (let i = 0; i < 5 && (status.state !== 'synced' || status.waiting > 0); i += 1) {
      status = await this.syncNow();
    }
    expect(status).toMatchObject({ state: 'synced', waiting: 0 });
    return status;
  }

  /** Records a payment on this PC, online or not, and returns its receipt number. */
  pay(input: {
    studentId: string;
    amountKobo: string;
    moneyAccountId: string;
    reference: string;
  }): Promise<string> {
    return this.page.evaluate(async (payment) => {
      const local = (
        window as unknown as {
          __local: { recordPayment(input: unknown): Promise<{ receiptNo: string }> };
        }
      ).__local;
      const saved = await local.recordPayment({
        ...payment,
        amountKobo: BigInt(payment.amountKobo),
        postedOn: '2026-11-30',
        method: 'bank_transfer',
      });
      return saved.receiptNo;
    }, input);
  }

  /** Rows from this PC's local copy. */
  query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.page.evaluate(
      async ({ sql, params }) => {
        const local = (
          window as unknown as {
            __local: { db: { all(s: string, p: unknown[]): Promise<unknown[]> } };
          }
        ).__local;
        // bigint does not cross into the test: send whole numbers as text.
        const rows = (await local.db.all(sql, params)) as Record<string, unknown>[];
        return rows.map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([key, value]) => [
              key,
              typeof value === 'bigint' ? value.toString() : value,
            ]),
          ),
        );
      },
      { sql, params },
    ) as Promise<T[]>;
  }

  async balance(studentId: string): Promise<string> {
    const [row] = await this.query<{ balance: string | number }>(
      'SELECT CAST(balance_kobo AS TEXT) AS balance FROM students WHERE id = ?',
      [studentId],
    );
    return String(row?.balance);
  }

  close(): Promise<void> {
    return this.page.context().close();
  }
}
