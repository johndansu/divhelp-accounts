import { expect, test, type Browser, type Page } from '@playwright/test';
import type { DashboardOverview, StudentReadOnly } from '@divhelp/shared';
import { fixtures, OfficePc, registerPc, type Person } from './office-pc.js';
import {
  accountantAtPc,
  localRows,
  nextPrint,
  openDevice,
  setPinWithScreen,
  shot,
  signInWithScreen,
  SIZES,
  stubPrinter,
} from './ui.js';

// The offline scenarios of prompt 20 that sync.spec.ts does not already cover (docs/06 §13):
// 1 ten payments offline with receipts printed, 2 two PCs paying for the same student,
// 7 a PC clock set two days wrong, 8 setup with no connection, 9 a PC that is behind.
// Scenario 10 (a term closed while a PC was offline) runs in terms.spec.ts, which starts terms.

const f = fixtures();
let count = 0;
const ref = () => `OFF-${Date.now()}-${(count += 1)}`;

/** A browser signed in to the server as this person, for reading what the server holds. */
async function serverAs(browser: Browser, person: Person): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/');
  const status = await page.evaluate(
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
  return page;
}

/** A link in the office sidebar, not the "Setup" back link a setup page also has. */
function menuLink(page: Page, name: string) {
  return page.getByRole('complementary', { name: 'Main menu' }).getByRole('link', { name });
}

async function getJson<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(`/api${path}`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as T;
}

/** Saves a payment on the PC's own copy, as Record payment does, and returns its receipt. */
function payOnPc(
  page: Page,
  input: { studentId: string; amountKobo: string; postedOn: string; reference: string },
): Promise<string> {
  return page.evaluate(
    async ({ studentId, amountKobo, postedOn, reference, bankId }) => {
      const hook = (
        window as unknown as {
          __divhelp: {
            openLocalData(): Promise<{
              recordPayment(input: unknown): Promise<{ receiptNo: string }>;
            }>;
          };
        }
      ).__divhelp;
      const local = await hook.openLocalData();
      const saved = await local.recordPayment({
        studentId,
        amountKobo: BigInt(amountKobo),
        postedOn,
        method: 'bank_transfer',
        moneyAccountId: bankId,
        reference,
      });
      return saved.receiptNo;
    },
    { ...input, bankId: f.bankId },
  );
}

/** "2026-12-11" on this machine's clock: the PC's today, as the app's todayIso works it out. */
function todayHere(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

test('1. ten payments offline with receipts printed: all sync, receipt numbers unchanged, the Proprietor sees them', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const owner = await serverAs(browser, f.proprietor);
  const before = await getJson<DashboardOverview>(owner, '/dashboard/overview');
  const students = [f.students[8]!, f.students[9]!];
  const balancesBefore = await Promise.all(
    students.map(async (id) =>
      BigInt((await getJson<StudentReadOnly>(owner, `/dashboard/students/${id}`)).balanceKobo),
    ),
  );

  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });
  await page.context().setOffline(true);

  // Ten payments, five for each student, each with its own amount and bank reference.
  const receipts: string[] = [];
  const paid = [0n, 0n];
  for (let i = 0; i < 10; i += 1) {
    const amount = 100_000n + BigInt(i) * 1_000n;
    paid[i % 2]! += amount;
    receipts.push(
      await payOnPc(page, {
        studentId: students[i % 2]!,
        amountKobo: amount.toString(),
        postedOn: before.today,
        reference: ref(),
      }),
    );
  }
  expect(new Set(receipts).size).toBe(10);
  expect(receipts.every((receipt) => /^P-\d{6}$/.test(receipt))).toBe(true);

  // Printed offline, from this PC's copy: every one of the ten receipts is on paper.
  await page.getByRole('link', { name: 'Money' }).click();
  await stubPrinter(page);
  await page.getByRole('button', { name: 'Print receipts for a day' }).click();
  const dialog = page.getByRole('dialog', { name: 'Print receipts for a day' });
  await dialog.getByLabel('Day recorded').fill(todayHere());
  await dialog.getByLabel('Day recorded').press('Enter');
  const printed = await nextPrint(page, 0);
  for (const receipt of receipts) expect(printed.sheets).toContain(`Receipt ${receipt}`);
  await expect(page.getByRole('link', { name: /^Offline/ })).toContainText('10 waiting');
  await shot(page, 'offline-ten-waiting');

  await page.context().setOffline(false);
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 60_000 });
  const [waiting] = await localRows<{ n: number }>(
    page,
    `SELECT count(*) AS n FROM _queue WHERE status = 'waiting'`,
  );
  expect(waiting!.n).toBe(0);

  // The server holds each payment once, under the receipt number printed offline.
  for (const [index, id] of students.entries()) {
    const account = await getJson<StudentReadOnly>(owner, `/dashboard/students/${id}`);
    const onServer = account.history
      .map((row) => row.receiptNo)
      .filter((receipt): receipt is string => receipt !== null && receipts.includes(receipt));
    expect(onServer.sort()).toEqual(receipts.filter((_, i) => i % 2 === index).sort());
    expect(BigInt(account.balanceKobo)).toBe(balancesBefore[index]! - paid[index]!);
  }
  // The Proprietor's Overview counts them in today's money, to the kobo.
  const after = await getJson<DashboardOverview>(owner, '/dashboard/overview');
  expect(BigInt(after.collectedToday.kobo) - BigInt(before.collectedToday.kobo)).toBe(
    paid[0]! + paid[1]!,
  );
  expect(after.collectedToday.payments - before.collectedToday.payments).toBe(10);
  await page.context().close();
  await owner.context().close();
});

test('2. two PCs offline both take money from the same student: the balance comes down by both', async ({
  browser,
}) => {
  const student = f.students[10]!;
  const pcP = await OfficePc.start(browser, f.pcs.P.token, f.ada);
  const pcQ = await OfficePc.start(browser, f.pcs.Q.token, f.bola);
  const before = BigInt(await pcP.balance(student));
  expect(await pcQ.balance(student)).toBe(before.toString());

  await pcP.page.context().setOffline(true);
  await pcQ.page.context().setOffline(true);
  await pcP.pay({
    studentId: student,
    amountKobo: '1500000',
    moneyAccountId: f.bankId,
    reference: ref(),
  });
  await pcQ.pay({
    studentId: student,
    amountKobo: '800000',
    moneyAccountId: f.bankId,
    reference: ref(),
  });

  await pcP.page.context().setOffline(false);
  await pcQ.page.context().setOffline(false);
  await pcP.syncedOnline();
  await pcQ.syncedOnline();
  await pcP.syncedOnline();
  expect(BigInt(await pcP.balance(student))).toBe(before - 2_300_000n);
  expect(await pcQ.balance(student)).toBe(await pcP.balance(student));

  const owner = await serverAs(browser, f.proprietor);
  const account = await getJson<StudentReadOnly>(owner, `/dashboard/students/${student}`);
  expect(BigInt(account.balanceKobo)).toBe(before - 2_300_000n);
  await owner.context().close();
  await pcP.close();
  await pcQ.close();
});

test('7. the PC clock is two days behind: a warning on every screen, and the payment date must be typed', async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: SIZES.office });
  // The PC's clock, two days behind; everything else about the browser is as usual.
  await context.addInitScript(() => {
    const shift = -2 * 24 * 60 * 60 * 1000;
    const RealDate = Date;
    class PcDate extends RealDate {
      constructor(...args: unknown[]) {
        if (args.length === 0) super(RealDate.now() + shift);
        else super(...(args as [string]));
      }
      static override now() {
        return RealDate.now() + shift;
      }
    }
    (globalThis as unknown as { Date: DateConstructor }).Date = PcDate as DateConstructor;
  });
  await registerPc(context, f.pcs.Q.token);
  const page = await context.newPage();
  await page.goto('/');
  await signInWithScreen(page, f.bola);
  await setPinWithScreen(page);
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });

  const warning = page.getByRole('alert').filter({ hasText: "This PC's clock is" });
  await expect(warning).toHaveText(
    "This PC's clock is 2 days behind the server. Set the right date and time in Windows, then check the date on anything you save.",
  );
  await shot(page, 'clock-wrong');

  // Record payment: the date starts empty, so the PC's wrong date is never saved unseen.
  const student = f.students[10]!;
  await page.goto(`/students/${student}/pay`);
  const panel = page.getByRole('dialog', { name: /^Record payment for/ });
  await expect(panel.getByLabel('Date paid')).toHaveValue('');
  await expect(
    panel.getByText(
      "This PC's clock is 2 days behind the server, so type the date the money was paid.",
    ),
  ).toBeVisible();
  await expect(warning).toBeVisible();
  await panel.getByLabel('Amount').fill('1,000');
  const reference = ref();
  await panel.getByLabel('Reference').fill(reference);
  await panel.getByLabel('Reference').press('Enter');
  await expect(panel.getByText('Enter the date the money was paid.')).toBeVisible();
  await shot(page, 'clock-wrong-payment');

  // The real date, two days after the PC's, is allowed.
  const today = todayHere();
  await panel.getByLabel('Date paid').fill(today);
  await panel.getByLabel('Reference').press('Enter');
  await expect(page.getByRole('dialog', { name: 'Payment saved' })).toContainText(
    /Receipt Q-\d{6}/,
  );
  const [row] = await localRows<{ posted_on: string }>(
    page,
    `SELECT posted_on FROM payments WHERE reference = ?`,
    [reference],
  );
  expect(row!.posted_on).toBe(today);
  await context.close();
});

test('8. setup with no connection: the Admin is told it needs internet, and nothing changes', async ({
  browser,
}) => {
  const page = await openDevice(browser, { token: f.pcs.P.token });
  await signInWithScreen(page, f.admin);
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });
  await menuLink(page, 'Setup').click();
  await page.getByRole('link', { name: 'Fee items and amounts' }).click();
  await expect(page.getByRole('heading', { name: 'Fee items', level: 2 })).toBeVisible();

  await page.context().setOffline(true);
  const name = `Offline item ${Date.now() % 100000}`;
  await page.getByRole('button', { name: 'Add fee item' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add fee item' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByLabel('Priority').fill('99');
  await dialog.getByLabel('Priority').press('Enter');
  await expect(
    dialog.getByText('Changing setup needs internet. Connect and try again.'),
  ).toBeVisible();
  await shot(page, 'setup-offline');

  // Opening a setup page offline says the same.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await menuLink(page, 'Setup').click();
  await page.getByRole('link', { name: 'Fee items and amounts' }).click();
  await expect(
    page.getByText('Changing setup needs internet. Connect and try again.'),
  ).toBeVisible();

  await page.context().setOffline(false);
  const items = (await (await page.request.get('/api/fee-items')).json()) as { name: string }[];
  expect(items.map((item) => item.name)).not.toContain(name);

  // An accountant has no Setup at all, online or not.
  const accountant = await accountantAtPc(browser, f.pcs.Q.token, f.bola);
  await expect(menuLink(accountant, 'Setup')).toHaveCount(0);
  await accountant.context().close();
  await page.context().close();
});

test('9. a PC that last synced two hours ago is marked Behind on the Proprietor Overview', async ({
  browser,
}) => {
  const page = await openDevice(browser, { size: 'phone' });
  await signInWithScreen(page, f.proprietor);
  const row = page.getByRole('listitem').filter({ hasText: 'E2E PC R' });
  await expect(row).toContainText('Behind');
  await expect(row).toContainText(/Last sync /);
  // A PC that synced during this run is up to date.
  await expect(page.getByRole('listitem').filter({ hasText: 'E2E PC P' })).toContainText(
    'Up to date',
  );
  await row.scrollIntoViewIfNeeded();
  await shot(page, 'overview-pc-behind');
  await page.context().close();
});
