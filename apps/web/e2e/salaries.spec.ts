import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { fixtures } from './office-pc.js';
import {
  accountantAtPc,
  animationsDone,
  fitsWidth,
  localRows,
  openDevice,
  shot,
  signInWithScreen,
  targetsAreBigEnough,
} from './ui.js';

// Build step 11: Salaries (docs/04 A7). The PAYE bands are entered in Setup; the month is
// started, changed and submitted on an office PC with no internet; the Proprietor approves;
// an Admin marks it paid and takes the bank file (rules §11; John, 6 Dec 2026).

const f = fixtures();

async function readyPc(page: Page) {
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });
}

async function syncNow(page: Page) {
  await page.goto('/sync');
  await page.getByRole('button', { name: 'Sync now' }).click();
  await readyPc(page);
}

async function adminAtPc(browser: Browser): Promise<Page> {
  const page = await openDevice(browser, { token: f.pcs.Q.token });
  await signInWithScreen(page, f.admin);
  await expect(page.getByRole('link', { name: 'Setup' })).toBeVisible();
  await readyPc(page);
  return page;
}

async function stubPrinter(page: Page) {
  await page.evaluate(() => {
    const record = window as unknown as { printed: string[] };
    record.printed = [];
    window.print = () => {
      record.printed.push(document.querySelector('.print-area')?.textContent ?? '');
      window.dispatchEvent(new Event('afterprint'));
    };
  });
}

async function approveAsProprietor(browser: Browser, approvalId: string) {
  const phone = await openDevice(browser, { size: 'phone' });
  const status = await phone.evaluate(
    async ({ person, id }) => {
      const signIn = await fetch('/api/auth/sign-in', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: person.email, password: person.password }),
      });
      if (signIn.status !== 200) return signIn.status;
      return (
        await fetch(`/api/approvals/${id}/approve`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
      ).status;
    },
    { person: f.proprietor, id: approvalId },
  );
  expect(status).toBe(200);
  await phone.context().close();
}

test('a month from start to paid: offline on the PC, approved, paid, bank file', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  // The Admin enters the PAYE bands; until then the month cannot be submitted.
  const admin = await adminAtPc(browser);
  await admin.goto('/setup/pay');
  await expect(admin.getByRole('heading', { name: 'Staff pay', level: 1 })).toBeVisible();
  await expect(admin.getByText(/No PAYE bands yet, so payroll cannot be submitted/)).toBeVisible();
  await admin.getByRole('button', { name: /^Change bands from/ }).click();
  const bands = admin.getByRole('dialog', { name: /^PAYE bands from/ });
  // The Nigeria Tax Act 2025 figures, filled in for the Admin to check (John, 1 Jan 2027).
  await bands.getByRole('button', { name: 'Fill in the Nigeria Tax Act 2025 figures' }).click();
  await expect(bands.getByRole('status')).toContainText('in force from 1 January 2026');
  await expect(
    bands.getByRole('group', { name: 'Band 1' }).getByLabel('Up to (₦ a year)'),
  ).toHaveValue('800,000');
  await expect(bands.getByRole('group', { name: 'Band 2' }).getByLabel('Rate (%)')).toHaveValue(
    '15',
  );
  await expect(
    bands.getByRole('group', { name: 'Everything above' }).getByLabel('Rate (%)'),
  ).toHaveValue('25');
  await expect(bands.getByLabel(/^Rent relief \(%/)).toHaveValue('20');
  await expect(bands.getByLabel('Rent relief at most (₦ a year, optional)')).toHaveValue('500,000');
  await bands.getByLabel('Take Pension off before tax').check();
  await animationsDone(admin);
  const bandsAxe = await new AxeBuilder({ page: admin }).include('dialog').analyze();
  expect(bandsAxe.violations.map((v) => v.id)).toEqual([]);
  await shot(admin, 'salaries-paye-bands');
  await bands.getByRole('button', { name: 'Save bands' }).click();
  await expect(admin.getByText(/PAYE bands from .* saved\./)).toBeVisible();
  await expect(admin.getByText(/No PAYE bands yet/)).toHaveCount(0);
  await expect(
    admin.getByText(/20% of the yearly rent each person pays, at most ₦500,000/),
  ).toBeVisible();

  // The accountant's PC gets the bands, then works with no internet.
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);
  await syncNow(page);
  await page.goto('/salaries');
  await expect(page.getByRole('heading', { name: 'Salaries', level: 1 })).toBeVisible();
  await page.context().setOffline(true);
  await page.getByRole('button', { name: /^Start / }).click();
  await expect(page.getByText(/payroll started\./)).toBeVisible();
  const table = page.getByRole('table');
  await expect(table.getByRole('row')).toHaveCount(25 + 2);
  await fitsWidth(page);
  await targetsAreBigEnough(page);
  await shot(page, 'salaries-payroll-draft');

  // One payslip: the cooperative left at ₦0 for this month only.
  const [teacher] = await localRows<{ id: string; name: string }>(
    page,
    `SELECT s.id, s.full_name AS name FROM staff s
       JOIN staff_pay_components p ON p.staff_id = s.id
       JOIN pay_components c ON c.id = p.pay_component_id AND c.name = 'Cooperative'
      ORDER BY s.staff_no LIMIT 1`,
  );
  await table.getByRole('button', { name: teacher!.name }).click();
  const slip = page.getByRole('dialog', { name: new RegExp(`^${teacher!.name},`) });
  await expect(slip.getByRole('region', { name: 'Deductions' }).getByText('PAYE')).toBeVisible();
  await slip.getByLabel('Pay item').selectOption({ label: 'Cooperative' });
  await slip.getByLabel('Cooperative this month (₦)').fill('0');
  await slip.getByLabel('Why (optional)').fill('Paid in cash');
  await slip.getByLabel('Why (optional)').press('Enter');
  await expect(page.getByText(/Cooperative for .* is ₦0 for /)).toBeVisible();
  await expect(slip.getByText('Changed this month')).toBeVisible();
  await shot(page, 'salaries-payslip');
  await slip.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(page.getByText(/payroll sent to the Proprietor for approval\./)).toBeVisible();
  await expect(page.getByText('Waiting for approval')).toBeVisible();
  await expect(page.getByRole('link', { name: /^Offline/ })).toContainText('3 waiting');

  // Back online: the server checks the totals and stores the payslips.
  await page.context().setOffline(false);
  await readyPc(page);
  const queued = await localRows<{ action: string; status: string; approval: string | null }>(
    page,
    `SELECT action, status, json_extract(payload, '$.approvalId') AS approval FROM _queue
      WHERE action LIKE 'payroll.%' ORDER BY seq`,
  );
  expect(queued.map((row) => [row.action, row.status])).toEqual([
    ['payroll.start', 'accepted'],
    ['payroll.adjust', 'accepted'],
    ['payroll.submit', 'accepted'],
  ]);
  await approveAsProprietor(browser, queued[2]!.approval!);

  // The accountant sees it approved, but marking it paid is for an Admin.
  await syncNow(page);
  await page.goto('/salaries');
  await expect(page.getByText('Approved', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mark as paid' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Bank file/ })).toHaveCount(0);
  await stubPrinter(page);
  await page.getByRole('button', { name: 'Print all payslips' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { printed: string[] }).printed.length))
    .toBe(1);
  const printed = await page.evaluate(
    () => (window as unknown as { printed: string[] }).printed[0],
  );
  expect(printed!.match(/Payslip/g)?.length).toBe(25);
  const pdf = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save all as PDF' }).click();
  expect((await pdf).suggestedFilename()).toMatch(/^Payslips .* \d{4}\.pdf$/);
  await page.context().close();

  // The Admin pays it from the bank and takes the bank file.
  await syncNow(admin);
  await admin.goto('/salaries');
  const csv = admin.waitForEvent('download');
  await admin.getByRole('button', { name: 'Bank file (CSV)' }).click();
  const file = await readFile((await (await csv).path())!, 'utf8');
  expect(file.split('\r\n')[0]).toBe('Staff name,Account number,Bank,Amount,Narration');
  expect(file.split('\r\n').filter((line) => line !== '')).toHaveLength(26);
  await admin.getByRole('button', { name: 'Mark as paid' }).click();
  const paying = admin.getByRole('dialog', { name: /^Mark .* as paid$/ });
  await expect(paying.getByText('Total out')).toBeVisible();
  await paying.getByLabel('Paid from').selectOption({ index: 1 });
  await shot(admin, 'salaries-mark-paid');
  await paying.getByRole('button', { name: 'Mark as paid' }).click();
  await expect(admin.getByText(/payroll marked paid on /)).toBeVisible();
  await expect(admin.getByText('Paid', { exact: true })).toBeVisible();
  await readyPc(admin);
  const [paid] = await localRows<{ status: string; movements: number }>(
    admin,
    `SELECT q.status, (SELECT count(*) FROM cash_movements WHERE source_type = 'payroll') AS movements
       FROM _queue q WHERE q.action = 'payroll.mark_paid'`,
  );
  // 25 net pay lines, plus PAYE, pension and the cooperative.
  expect(paid).toEqual({ status: 'accepted', movements: 25 + 3 });
  await admin.context().close();
});

test('staff details: an accountant never sees the private ones; an Admin opens them with Show', async ({
  browser,
}) => {
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);
  await page.goto('/salaries/staff');
  const table = page.getByRole('table');
  await expect(table.getByRole('row')).toHaveCount(25 + 1);
  await table.locator('tbody').getByRole('button').first().click();
  const profile = page.getByRole('dialog');
  await expect(profile.getByText('Pay this month')).toBeVisible();
  await expect(profile.getByRole('button', { name: 'Show' })).toHaveCount(0);
  await expect(profile.getByRole('button', { name: 'Change pay' })).toHaveCount(0);
  await page.context().close();

  const admin = await adminAtPc(browser);
  await admin.goto('/salaries/staff');
  await admin.getByRole('table').locator('tbody').getByRole('button').first().click();
  const shown = admin.getByRole('dialog');
  await shown.getByRole('button', { name: 'Show' }).click();
  await expect(shown.getByText('Account number', { exact: true })).toBeVisible();
  await expect(shown.getByText('Not given').first()).toBeVisible();
  await shot(admin, 'salaries-staff-profile');

  // Their yearly rent, for the rent relief, goes in with their pay. From next month, so the
  // month the payroll test works on is not changed under it.
  await shown.getByRole('button', { name: 'Change pay' }).click();
  const pay = admin.getByRole('dialog', { name: /'s pay$/ });
  await pay.getByLabel('From').selectOption({ index: 1 });
  await pay.getByLabel('Rent they pay each year (₦)').fill('1,200,000');
  await shot(admin, 'salaries-staff-pay-rent');
  await pay.getByLabel('Rent they pay each year (₦)').fill('abc');
  await pay.getByRole('button', { name: 'Save pay' }).click();
  await expect(pay.getByLabel('Rent they pay each year (₦)')).toHaveAttribute(
    'aria-invalid',
    'true',
  );
  await pay.getByLabel('Rent they pay each year (₦)').fill('1,200,000');
  await pay.getByLabel('Rent they pay each year (₦)').press('Enter');
  await expect(admin.getByText(/'s pay saved from /)).toBeVisible();
  await syncNow(admin);
  expect(
    await localRows<{ kobo: string }>(
      admin,
      'SELECT CAST(yearly_rent_kobo AS TEXT) AS kobo FROM staff_rents',
    ),
  ).toEqual([{ kobo: '120000000' }]);
  await admin.context().close();
});

test('a loan asked for by an accountant waits for the Proprietor', async ({ browser }) => {
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);
  await page.goto('/salaries/loans');
  // The seed has a loan and an advance being repaid.
  await expect(page.getByRole('table').getByRole('row')).toHaveCount(2 + 1);
  await page.getByRole('button', { name: 'Ask for a loan or advance' }).click();
  const dialog = page.getByRole('dialog', { name: 'Ask for a loan or advance' });
  await dialog.getByLabel('Staff').selectOption({ index: 1 });
  await dialog.getByLabel('Amount lent (₦)').fill('50,000');
  await dialog.getByLabel('Repaid each month (₦)').fill('60,000');
  await dialog.getByLabel('What it is for').fill('Rent');
  await dialog.getByLabel('What it is for').press('Enter');
  await expect(
    dialog.getByText('The monthly repayment cannot be more than the amount lent.'),
  ).toBeVisible();
  await dialog.getByLabel('Repaid each month (₦)').fill('10,000');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText(/sent to the Proprietor for approval\./)).toBeVisible();
  await expect(page.getByText('Waiting for the Proprietor')).toBeVisible();
  await readyPc(page);
  const [queued] = await localRows<{ status: string }>(
    page,
    `SELECT status FROM _queue WHERE action = 'staff_loan.add'`,
  );
  expect(queued!.status).toBe('accepted');
  await page.context().close();
});
