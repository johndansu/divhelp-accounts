import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtures } from './office-pc.js';
import {
  animationsDone,
  openDevice,
  setPinWithScreen,
  shot,
  signInWithScreen,
  targetsAreBigEnough,
} from './ui.js';

// Setup, Users and office PCs (docs/04 A11): an Admin adds an accountant, who signs in with the
// temporary password on an office PC and must choose her own at once (S1a); a new browser
// becomes an office PC, and is then removed.

const f = fixtures();
test.use({ actionTimeout: 15_000 });

test('an Admin adds an accountant, registers a new PC and removes it', async ({ browser }) => {
  test.setTimeout(180_000);
  const office = await openDevice(browser, { token: f.pcs.Q.token });
  await signInWithScreen(office, f.admin);
  await expect(office.getByRole('link', { name: 'Setup' })).toBeVisible({ timeout: 30_000 });
  await office.goto('/setup/people');
  await expect(
    office.getByRole('heading', { name: 'Users and office PCs', level: 1 }),
  ).toBeVisible();
  const people = office.getByRole('region', { name: 'People' });
  await expect(people.getByText(f.admin.email)).toBeVisible();
  await expect(office.getByText(/^You are on /)).toBeVisible();
  await animationsDone(office);
  const axe = await new AxeBuilder({ page: office }).analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await targetsAreBigEnough(office);
  await shot(office, 'setup-people');

  // Add an accountant; the temporary password is shown once.
  const email = `new.accountant.${Date.now()}@example.com`;
  await office.getByRole('button', { name: 'Add a person' }).click();
  const add = office.getByRole('dialog', { name: 'Add a person' });
  await add.getByLabel('Full name').fill('Kemi Bello');
  await add.getByLabel('Email').fill(email);
  await add.getByLabel('Email').press('Enter');
  const shown = office.getByRole('dialog', { name: 'Temporary password for Kemi Bello' });
  const password = (await shown.locator('.temp-password').innerText()).trim();
  expect(password).toMatch(/^\S{8,}$/);
  await shot(office, 'setup-people-password');
  await shown.getByRole('button', { name: 'Done' }).click();
  await expect(people.getByText(email)).toBeVisible();

  // She signs in on a registered office PC with it, and chooses her own before anything else.
  const kemi = await openDevice(browser, { token: f.pcs.P.token });
  await signInWithScreen(kemi, { id: '', email, password });
  await expect(kemi.getByRole('heading', { name: 'Choose your own password' })).toBeVisible();
  await animationsDone(kemi);
  const newPasswordAxe = await new AxeBuilder({ page: kemi }).analyze();
  expect(newPasswordAxe.violations.map((v) => v.id)).toEqual([]);
  await targetsAreBigEnough(kemi);
  await shot(kemi, 'new-password');
  // The temporary password itself is refused, with the reason next to the field.
  await kemi.getByLabel('New password', { exact: true }).fill(password);
  await kemi.getByLabel('New password again').fill(password);
  await kemi.getByLabel('New password again').press('Enter');
  await expect(kemi.getByText(/not the temporary one/)).toBeVisible();
  await kemi.getByLabel('New password', { exact: true }).fill('kemi first phrase');
  await kemi.getByLabel('New password again').fill('kemi first phrase');
  await kemi.getByLabel('New password again').press('Enter');
  await setPinWithScreen(kemi);
  await expect(kemi.getByRole('combobox', { name: /Search students/ })).toBeVisible({
    timeout: 30_000,
  });
  // She can change it again from the menu under her name.
  await kemi.getByRole('button', { name: /^Kemi Bello/ }).click();
  await kemi.getByRole('link', { name: 'Change password' }).click();
  await kemi.getByLabel('Current password').fill('kemi first phrase');
  await kemi.getByLabel('New password', { exact: true }).fill('kemi bursary office');
  await kemi.getByLabel('New password again').fill('kemi bursary office');
  await kemi.getByLabel('New password again').press('Enter');
  await expect(kemi.getByText(/^Password changed/)).toBeVisible();
  await kemi.context().close();

  // A new browser becomes an office PC with the first free letter.
  const fresh = await openDevice(browser);
  await signInWithScreen(fresh, f.admin);
  await expect(fresh.getByRole('link', { name: 'Setup' })).toBeVisible({ timeout: 20_000 });
  await fresh.goto('/setup/people');
  await expect(fresh.getByText('This browser is not an office PC.')).toBeVisible();
  await fresh.getByRole('button', { name: 'Register this PC' }).click();
  const register = fresh.getByRole('dialog', { name: 'Register this PC' });
  await register.getByLabel('Name').fill('E2E Bursary PC');
  const letter = await register.getByLabel('Receipt letter').inputValue();
  expect(letter).toMatch(/^[A-Z]$/);
  await register.getByRole('button', { name: 'Register this PC' }).click();
  await expect(fresh.getByText(/^E2E Bursary PC is registered/)).toBeVisible();
  // The app restarts as that PC: Sync status shows only on office PCs.
  await expect(fresh.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 60_000 });

  // From the first PC, remove it: everyone on it is signed out.
  await office.reload();
  const pcs = office.getByRole('region', { name: 'Office PCs' });
  const row = pcs.getByRole('row').filter({ hasText: 'E2E Bursary PC' });
  await expect(row.getByText(`${letter}-000001`)).toBeVisible();
  await row.getByRole('button', { name: /^Remove/ }).click();
  const confirm = office.getByRole('dialog', { name: 'Remove E2E Bursary PC?' });
  await confirm.getByRole('button', { name: 'Remove PC' }).click();
  await expect(office.getByText(/^E2E Bursary PC is removed/)).toBeVisible();
  await expect(row.getByText('Removed')).toBeVisible();

  await fresh.context().close();
  await office.context().close();
});
