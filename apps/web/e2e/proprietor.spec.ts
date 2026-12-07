import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { fixtures } from './office-pc.js';
import {
  animationsDone,
  fitsWidth,
  localRows,
  openDevice,
  shot,
  signInWithScreen,
  targetsAreBigEnough,
} from './ui.js';

// Build step 13: the Proprietor's phone (docs/04 B1 to B4) and the Approvals screen for the
// office and the phone (A10, B2). Figures are checked against the database in
// apps/api/src/dashboard/dashboard.db.test.ts; here, the screens and the flows.

const f = fixtures();
test.use({ actionTimeout: 15_000 });

const PHONES = [
  { name: '360', viewport: { width: 360, height: 640 } },
  { name: '390', viewport: { width: 390, height: 844 } },
] as const;

async function noAxeViolations(page: Page) {
  await animationsDone(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
}

async function phoneLayoutIsRight(page: Page, name: string) {
  await fitsWidth(page);
  await targetsAreBigEnough(page);
  await noAxeViolations(page);
  await shot(page, name);
}

async function proprietorPhone(browser: Browser, viewport: { width: number; height: number }) {
  const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.goto('/');
  await signInWithScreen(page, f.proprietor);
  await expect(page).toHaveURL(/\/overview$/);
  await expect(page.getByRole('heading', { name: 'First Term 2026/2027', level: 1 })).toBeVisible({
    timeout: 20_000,
  });
  return page;
}

for (const phone of PHONES) {
  test(`B1 to B4 at ${phone.viewport.width} × ${phone.viewport.height}: figures, tap through, search`, async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const page = await proprietorPhone(browser, phone.viewport);

    // B1: every part of the sketch, "as of" at the top, PCs with their sync state in words.
    await expect(page.getByText(/^As of /)).toBeVisible();
    await expect(page.getByText(/collected of ₦[\d,]+ expected/).first()).toBeVisible();
    await expect(page.getByText(/^\d+(\.\d)?% collected$/)).toBeVisible();
    for (const label of [
      'Still owed',
      'Today',
      'This week',
      'Salaries',
      'Expenses',
      'Money in',
      'Money out',
      'Stock value',
      'Asset value',
    ]) {
      await expect(page.getByRole('link', { name: new RegExp(`^${label}\\b`) })).toBeVisible();
    }
    const pcs = page.getByRole('region', { name: 'Office PCs' });
    await expect(pcs.getByText('E2E PC P')).toBeVisible();
    await expect(pcs.getByText(/Up to date|Behind|Never synced/).first()).toBeVisible();
    await phoneLayoutIsRight(page, `proprietor-overview-${phone.name}`);

    // A figure opens what makes it up.
    await page.getByRole('link', { name: /^Stock value/ }).click();
    await expect(page.getByRole('heading', { name: 'Stock value', level: 1 })).toBeVisible();
    await expect(page.getByText('Shirt, size 10')).toBeVisible();
    await phoneLayoutIsRight(page, `proprietor-figure-${phone.name}`);
    await page.getByRole('link', { name: 'Overview' }).first().click();

    // Class, then student, then that student's history.
    const classes = page.getByRole('region', { name: 'Collection by class' });
    const firstClass = classes.getByRole('link').first();
    const className = (await firstClass.locator('.dash__label').innerText()).split(
      '\n',
    )[0] as string;
    await firstClass.click();
    await expect(page.getByRole('heading', { name: className, level: 1 })).toBeVisible();
    await expect(page.getByText(/collected of ₦[\d,]+ expected/)).toBeVisible();
    await phoneLayoutIsRight(page, `proprietor-class-${phone.name}`);
    await page
      .getByRole('region', { name: /Students, owing most first/ })
      .getByRole('link')
      .first()
      .click();
    await expect(page.getByRole('heading', { name: 'History, newest first' })).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'First Term 2026/2027', level: 2 }),
    ).toBeVisible();
    await phoneLayoutIsRight(page, `proprietor-student-${phone.name}`);
    // Back returns to the class it came from.
    await page.getByRole('link', { name: 'Back' }).click();
    await expect(page.getByRole('heading', { name: className, level: 1 })).toBeVisible();

    // B4: find a student by name and open the account, read-only.
    await page
      .getByRole('navigation', { name: 'Sections' })
      .getByRole('link', { name: 'Search' })
      .click();
    await expect(page.getByRole('heading', { name: 'Search', level: 1 })).toBeVisible();
    await phoneLayoutIsRight(page, `proprietor-search-empty-${phone.name}`);
    const student = (await (
      await page.request.get(`/api/dashboard/students/${f.students[0]}`)
    ).json()) as { name: string; admissionNo: string };
    await page.getByLabel('Name or admission number').fill(student.admissionNo);
    const found = page.getByRole('list', { name: 'Students found' });
    await expect(found.getByRole('link').first()).toContainText(student.name);
    await phoneLayoutIsRight(page, `proprietor-search-${phone.name}`);
    await found.getByRole('link').first().click();
    await expect(page.getByRole('heading', { name: student.name, level: 1 })).toBeVisible();
    // Read-only: nothing on the page records or changes anything.
    for (const action of ['Record payment', 'More', 'Edit details']) {
      await expect(page.getByRole('button', { name: action })).toHaveCount(0);
    }
    await page.context().close();
  });
}

test('B2 and A10: an Admin asks, the Proprietor decides from his phone, the count moves', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  // The Admin, on an office PC, asks for two payment reversals.
  const office = await openDevice(browser, { token: f.pcs.Q.token });
  await signInWithScreen(office, f.admin);
  await expect(office.getByRole('link', { name: 'Setup' })).toBeVisible();
  await expect(office.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });
  const entries = await localRows<{ id: string }>(
    office,
    `SELECT e.id FROM ledger_entries e
      WHERE e.entry_type = 'payment'
        AND e.student_id NOT IN (${f.students.map(() => '?').join(', ')})
        AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = e.id)
        AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.entity_id = e.id)
      ORDER BY e.amount_kobo DESC LIMIT 2`,
    [...f.students],
  );
  expect(entries).toHaveLength(2);
  for (const [index, entry] of entries.entries()) {
    const reply = await office.request.post(`/api/ledger-entries/${entry.id}/reversal`, {
      data: { reason: index === 0 ? 'Paid into the wrong account' : 'Entered twice' },
    });
    expect(reply.status()).toBe(202);
  }

  // A10 on the office PC: the Admin sees their own requests waiting.
  await office.goto('/approvals');
  const mine = office.getByRole('region', { name: 'Your requests' });
  await expect(mine.getByText('Reason: Paid into the wrong account')).toBeVisible();
  await expect(mine.getByText('Waiting').first()).toBeVisible();
  await expect(mine.getByText(/^Reverse a payment for /).first()).toBeVisible();
  await targetsAreBigEnough(office);
  await noAxeViolations(office);
  await shot(office, 'approvals-office');

  // B2 on the phone: count on the tab, what, who asked, amount and reason.
  const page = await proprietorPhone(browser, PHONES[0].viewport);
  const tab = page
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('link', { name: /^Approvals/ });
  await expect(tab).toHaveAccessibleName(/^Approvals ?\d+ waiting$/);
  const before = Number(await tab.locator('.badge').innerText());
  await tab.click();
  const waiting = page.getByRole('region', { name: /^Waiting for you/ });
  const first = waiting.getByRole('listitem').filter({ hasText: 'Paid into the wrong account' });
  await expect(first.getByText(/^Reverse a payment for /)).toBeVisible();
  await expect(first.getByText(/^Asked by /)).toContainText('Asked by');
  await expect(first.getByText(/^₦[\d,]+$/)).toBeVisible();
  await phoneLayoutIsRight(page, 'approvals-phone-360');

  // Reject with a note, then approve the other.
  await first.getByRole('button', { name: 'Reject' }).click();
  const dialog = page.getByRole('dialog', { name: /^Reject: Reverse a payment for / });
  await dialog.getByLabel('Note (optional)').fill('Check with the bank first');
  await dialog.getByRole('button', { name: 'Reject' }).click();
  await expect(page.getByText(/^Rejected: Reverse a payment for /)).toBeVisible();
  const second = waiting.getByRole('listitem').filter({ hasText: 'Entered twice' });
  await second.getByRole('button', { name: 'Approve' }).click();
  await page
    .getByRole('dialog', { name: /^Approve: Reverse a payment for / })
    .getByRole('button', { name: 'Approve' })
    .click();
  await expect(page.getByText(/^Approved: Reverse a payment for /)).toBeVisible();
  await expect(waiting.getByText('Entered twice')).toHaveCount(0);
  const after = before - 2;
  if (after === 0) await expect(tab.locator('.badge')).toHaveCount(0);
  else await expect(tab.locator('.badge')).toHaveText(String(after));

  // The Admin sees both decisions, with the note.
  await office.reload();
  await expect(mine.getByText('Rejected').first()).toBeVisible();
  await expect(mine.getByText(/Check with the bank first/)).toBeVisible();
  await expect(mine.getByText('Approved').first()).toBeVisible();

  // Thresholds: the Proprietor changes them from his phone; Admins see them in Setup.
  await page.getByRole('link', { name: 'Approval thresholds' }).click();
  await expect(page.getByRole('heading', { name: 'Approval thresholds', level: 1 })).toBeVisible();
  const discount = page.getByLabel(/^Discounts above this need your approval/);
  await expect(discount).toHaveValue(/\d/);
  await discount.fill('60,000');
  await discount.press('Enter');
  await expect(page.getByText(/^Approval thresholds saved/)).toBeVisible();
  await phoneLayoutIsRight(page, 'thresholds-phone-360');

  await office.goto('/setup/thresholds');
  await expect(office.getByText('₦60,000')).toBeVisible();
  await expect(office.getByRole('button', { name: /Save/ })).toHaveCount(0);
  await expect(office.getByRole('textbox')).toHaveCount(0);

  // Put the default back for the other tests.
  await page.getByLabel(/^Discounts above this need your approval/).fill('50,000');
  await page.getByRole('button', { name: 'Save thresholds' }).click();
  await expect(page.getByText(/^Approval thresholds saved/)).toBeVisible();
  await page.context().close();
  await office.context().close();
});
