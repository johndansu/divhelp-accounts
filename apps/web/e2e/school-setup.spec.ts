import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtures } from './office-pc.js';
import {
  animationsDone,
  fitsWidth,
  openDevice,
  shot,
  signInWithScreen,
  targetsAreBigEnough,
} from './ui.js';

// Setup, School details and letterhead, and Money accounts (docs/04 A11). Other specs print
// bills and record payments on the same server, so each test puts back what it changed.

const f = fixtures();
test.use({ actionTimeout: 15_000 });

async function noAxeViolations(page: Page) {
  await animationsDone(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
}

async function adminInSetup(page: Page, link: string, heading: string) {
  await signInWithScreen(page, f.admin);
  await expect(page.getByRole('link', { name: 'Setup' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: 'Setup' }).click();
  await page.getByRole('link', { name: link, exact: true }).click();
  await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
}

test("an Admin adds a bank account to a school's bills, then takes it off", async ({ browser }) => {
  test.setTimeout(120_000);
  const office = await openDevice(browser, { token: f.pcs.Q.token });
  await adminInSetup(office, 'School details and letterhead', 'School details and letterhead');
  const college = office.getByRole('region', { name: 'Div-Help College' });
  await expect(college.getByText('Leadership per Excellence')).toBeVisible();
  await expect(office.getByRole('region', { name: 'Letterhead' })).toBeVisible();
  await noAxeViolations(office);
  await targetsAreBigEnough(office);
  await shot(office, 'setup-school');

  await college.getByRole('button', { name: 'Change details for Div-Help College' }).click();
  const dialog = office.getByRole('dialog', { name: 'Change Div-Help College details' });
  await dialog.getByRole('button', { name: 'Add bank account' }).click();
  await dialog.getByLabel('Bank', { exact: true }).last().fill('GTBank');
  await dialog.getByLabel('Account name').last().fill('Div-Help College');
  await dialog.getByLabel('Account number').last().fill('01234');
  await dialog.getByRole('button', { name: 'Save details' }).click();
  await expect(dialog.getByText('Enter the 10-digit account number.')).toBeVisible();
  await dialog.getByLabel('Account number').last().fill('0123456789');
  await noAxeViolations(office);
  await shot(office, 'setup-school-dialog');
  await dialog.getByLabel('Account number').last().press('Enter');
  await expect(office.getByText('Div-Help College saved.')).toBeVisible();
  await expect(college.getByText('GTBank, Div-Help College, 0123456789')).toBeVisible();

  // Put it back as it was.
  await college.getByRole('button', { name: 'Change details for Div-Help College' }).click();
  const again = office.getByRole('dialog', { name: 'Change Div-Help College details' });
  const accounts = await again.getByRole('button', { name: /^Remove account/ }).count();
  await again.getByRole('button', { name: `Remove account ${accounts}` }).click();
  await again.getByRole('button', { name: 'Save details' }).click();
  await expect(college.getByText('GTBank, Div-Help College, 0123456789')).toHaveCount(0);
  await office.context().close();
});

test('an Admin sees the screen lock times, 1 hour on office PCs, and is told how to fix a wrong one', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const office = await openDevice(browser, { token: f.pcs.Q.token });
  await adminInSetup(office, 'School details and letterhead', 'School details and letterhead');
  const lock = office.getByRole('region', { name: 'Screen lock' });
  await expect(lock.getByText('1 hour', { exact: true })).toBeVisible();
  await expect(lock.getByText('30 minutes', { exact: true })).toBeVisible();

  await lock.getByRole('button', { name: 'Change lock times' }).click();
  const dialog = office.getByRole('dialog', { name: 'Change lock times' });
  await expect(dialog.getByLabel('Office PCs lock after (minutes)')).toHaveValue('60');
  await dialog.getByLabel('Office PCs lock after (minutes)').fill('300');
  await dialog.getByRole('button', { name: 'Save lock times' }).click();
  await expect(
    dialog.getByText('Enter a number of minutes from 1 to 240 (4 hours).'),
  ).toBeVisible();
  await noAxeViolations(office);
  await shot(office, 'setup-school-lock-dialog');
  // Saved as it was: other specs on this server sign in while this runs.
  await dialog.getByLabel('Office PCs lock after (minutes)').fill('60');
  await dialog.getByLabel('Office PCs lock after (minutes)').press('Enter');
  await expect(office.getByText('Lock times saved.', { exact: false })).toBeVisible();
  await expect(lock.getByText('1 hour', { exact: true })).toBeVisible();
  await office.context().close();
});

test('an Admin adds a money account, is told why an account with money cannot be taken out of use, and takes the new one out', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const office = await openDevice(browser, { token: f.pcs.Q.token });
  await adminInSetup(office, 'Money accounts', 'Money accounts');
  const table = office.getByRole('region', { name: 'Money accounts' });
  await expect(table.getByRole('row', { name: /^GTBank Fees GTBank, ending 4821/ })).toBeVisible();
  await noAxeViolations(office);
  await targetsAreBigEnough(office);
  await shot(office, 'setup-money-accounts');

  const name = `UBA Uniforms ${Date.now() % 100000}`;
  await office.getByRole('button', { name: 'Add account' }).click();
  const add = office.getByRole('dialog', { name: 'Add money account' });
  await add.getByLabel('Name').fill(name);
  await add.getByLabel('Bank', { exact: true }).fill('UBA');
  await add.getByLabel('Last 4 digits of the account number').fill('7710');
  await add.getByLabel('Opening balance (₦)').fill('0');
  await noAxeViolations(office);
  await add.getByLabel('Opening balance (₦)').press('Enter');
  await expect(office.getByText(`${name} saved.`)).toBeVisible();
  await expect(
    table.getByRole('row', { name: new RegExp(`^${name} UBA, ending 7710 ₦0`) }),
  ).toBeVisible();

  // GTBank Fees has money in it: the fixed fields are locked, and it cannot be put away.
  await table.getByRole('button', { name: 'Change GTBank Fees' }).click();
  const gtbank = office.getByRole('dialog', { name: 'Change GTBank Fees' });
  await expect(gtbank.getByLabel('Opening balance (₦)')).toBeDisabled();
  await gtbank.getByLabel('In use').uncheck();
  await gtbank.getByRole('button', { name: 'Save changes' }).click();
  await expect(gtbank.getByText(/^GTBank Fees still holds ₦/)).toBeVisible();
  await shot(office, 'setup-money-accounts-refused');
  await gtbank.getByRole('button', { name: 'Cancel' }).click();

  // The new one holds ₦0, so it can go: other specs never see it in Paid into.
  await table.getByRole('button', { name: `Change ${name}` }).click();
  const mine = office.getByRole('dialog', { name: `Change ${name}` });
  await mine.getByLabel('In use').uncheck();
  await mine.getByRole('button', { name: 'Save changes' }).click();
  await expect(
    table.getByRole('row', { name: new RegExp(`^${name} .* Not in use`) }),
  ).toBeVisible();

  await office.setViewportSize({ width: 390, height: 844 });
  await fitsWidth(office);
  await shot(office, 'setup-money-accounts-phone');
  await office.context().close();
});
