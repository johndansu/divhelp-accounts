import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtures } from './office-pc.js';
import {
  accountantAtPc,
  animationsDone,
  fitsWidth,
  openDevice,
  shot,
  signInWithScreen,
  targetsAreBigEnough,
} from './ui.js';

// Miscellaneous (John, 10 Dec 2026): the Setup screen for expense and income categories, with
// Miscellaneous in both lists from the start, and the Miscellaneous section of the menu.

const f = fixtures();
test.use({ actionTimeout: 15_000 });

async function noAxeViolations(page: Page) {
  await animationsDone(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
}

test('an Admin adds an income category and takes it out of use; Miscellaneous is always there', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const office = await openDevice(browser, { token: f.pcs.Q.token });
  await signInWithScreen(office, f.admin);
  await expect(office.getByRole('link', { name: 'Setup' })).toBeVisible({ timeout: 30_000 });
  await office.getByRole('link', { name: 'Setup' }).click();
  await office.getByRole('link', { name: /^Expense and income categories/ }).click();
  await expect(
    office.getByRole('heading', { name: 'Expense and income categories', level: 1 }),
  ).toBeVisible();
  for (const list of ['Expense categories', 'Income categories']) {
    await expect(
      office
        .getByRole('region', { name: list })
        .getByRole('row', { name: /^Miscellaneous Always there In use/ }),
    ).toBeVisible();
  }
  await noAxeViolations(office);
  await targetsAreBigEnough(office);
  await shot(office, 'setup-categories');

  const name = `Hall hire ${Date.now() % 100000}`;
  await office.getByRole('button', { name: 'Add category' }).click();
  const add = office.getByRole('dialog', { name: 'Add category' });
  await add.getByLabel('Income (money in)').check();
  await add.getByLabel('Name').fill(name);
  await noAxeViolations(office);
  await add.getByLabel('Name').press('Enter');
  await expect(office.getByText(`${name} saved.`)).toBeVisible();
  const income = office.getByRole('region', { name: 'Income categories' });
  await expect(income.getByRole('row', { name: new RegExp(`^${name} In use 0`) })).toBeVisible();

  // The same name again is refused, with the reason.
  await office.getByRole('button', { name: 'Add category' }).click();
  await add.getByLabel('Income (money in)').check();
  await add.getByLabel('Name').fill(name.toUpperCase());
  await add.getByLabel('Name').press('Enter');
  await expect(add.getByText(`There is already an income category called`)).toBeVisible();
  await add.getByRole('button', { name: 'Cancel' }).click();

  await income.getByRole('button', { name: `Change ${name}` }).click();
  const change = office.getByRole('dialog', { name: `Change ${name}` });
  await change.getByLabel('In use').uncheck();
  await change.getByRole('button', { name: 'Save changes' }).click();
  await expect(income.getByRole('row', { name: new RegExp(`^${name} Not in use`) })).toBeVisible();
  await office.context().close();
});

test('a Miscellaneous expense shows in the Miscellaneous section of the menu', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });

  const payee = `Sports day ${Date.now() % 100000}`;
  await page.goto('/money');
  await page.getByRole('button', { name: 'Record expense' }).click();
  const dialog = page.getByRole('dialog', { name: 'Record expense' });
  await dialog.getByLabel('Category').selectOption({ label: 'Miscellaneous' });
  await dialog.getByLabel('Amount (₦)').fill('1,750');
  await dialog.getByLabel('Paid from').selectOption({ label: 'Cash box' });
  await dialog.getByLabel('Paid to (optional)').fill(payee);
  await dialog.getByLabel('Paid to (optional)').press('Enter');
  await expect(dialog).toHaveCount(0);

  await page
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('link', { name: 'Miscellaneous' })
    .click();
  await expect(page.getByRole('heading', { name: 'Miscellaneous', level: 1 })).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Miscellaneous' }),
  ).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('link', { name: 'Reports' }).first()).toBeVisible();
  for (const heading of [
    'In and out',
    'Miscellaneous fee',
    'Miscellaneous expenses',
    'Miscellaneous income',
  ]) {
    await expect(page.getByRole('heading', { name: heading, level: 2 })).toBeVisible({
      timeout: 20_000,
    });
  }
  await expect(
    page
      .getByRole('region', { name: 'Miscellaneous expenses' })
      .getByRole('row', { name: new RegExp(`${payee} .*₦1,750`) }),
  ).toBeVisible();
  await noAxeViolations(page);
  await fitsWidth(page);
  await targetsAreBigEnough(page);
  await shot(page, 'miscellaneous');

  // It exports like every report, and the export is logged.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(/^Miscellaneous \d{4}-\d{2}-\d{2}\.csv$/);
  await page.context().close();
});
