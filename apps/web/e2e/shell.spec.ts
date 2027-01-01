import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtures } from './office-pc.js';
import {
  accountantAtPc,
  fitsWidth,
  localRows,
  animationsDone,
  openDevice,
  PIN,
  shot,
  signInWithScreen,
  tabThrough,
  targetsAreBigEnough,
} from './ui.js';

// Build step 06: the shell, sign-in screens and Sync status (docs/04 Navigation, S1 to S4, A12),
// at 1366 × 768, 390 × 844 and 1366 × 768 with Windows text at 150%.

const f = fixtures();
const SECTIONS = [
  'Students',
  'Debtors',
  'Money',
  'Salaries',
  'Stock & assets',
  'Miscellaneous',
  'Reports',
];

async function noAxeViolations(page: Page) {
  await animationsDone(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
}

test.describe('an accountant on an office PC', () => {
  test('signs in, sets a PIN once, and gets the six sections with no Setup', async ({
    browser,
  }) => {
    const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
    const sections = page.getByRole('navigation', { name: 'Sections' });
    for (const name of SECTIONS) await expect(sections.getByRole('link', { name })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Setup' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Ada E2E/ })).toBeVisible();
    // Top bar: search, sync status in words, Approvals.
    await expect(page.getByRole('combobox', { name: /Search students/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /^(Synced|Setting up|Syncing)/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /^Approvals/ })).toBeVisible();
    // Every section is built (Reports came last, in step 14).
    await sections.getByRole('link', { name: 'Reports' }).click();
    await expect(page.getByRole('heading', { name: 'Reports', level: 1 })).toBeVisible();
    await page.goto('/setup');
    await expect(page.getByText('Only Admins can open Setup.')).toBeVisible();
    await fitsWidth(page);
    await shot(page, 'office-accountant-1366');
    await page.context().close();
  });

  test('presses / from anywhere to search; Enter opens the student', async ({ browser }) => {
    const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
    await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });
    const [student] = await localRows<{ admission_no: string }>(
      page,
      'SELECT admission_no FROM students WHERE id = ?',
      [f.students[7]],
    );
    await page
      .getByRole('navigation', { name: 'Sections' })
      .getByRole('link', { name: 'Money' })
      .click();
    await page.keyboard.press('/');
    const search = page.getByRole('combobox', { name: /Search students/ });
    await expect(search).toBeFocused();
    await search.fill(student!.admission_no);
    // Away from Home the results drop down under the box.
    await expect(page.getByRole('option').first()).toContainText(student!.admission_no);
    await search.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/students/${f.students[7]}$`));
    await page.context().close();
  });

  test('reaches everything with the keyboard alone, with focus always visible', async ({
    browser,
  }) => {
    const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
    // Until the PC has read its sync state the line says "Checking sync…", which is not a link.
    const syncLink = page.getByRole('link', { name: /^(Synced|Not synced|Setting up|Syncing)/ });
    await expect(syncLink).toBeVisible();
    const stops = await tabThrough(page);
    const joined = stops.join('\n');
    expect(joined).toContain('Skip to the page');
    for (const name of SECTIONS) expect(joined).toContain(`a:${name}`);
    expect(joined).toMatch(/input:Search students/);
    expect(joined).toMatch(/a:(Synced|Not synced|Setting up|Syncing)/);
    expect(joined).toMatch(/Approvals/);
    expect(joined).toMatch(/button:Ada E2E/);
    // The name menu opens and closes with the keyboard.
    await page.getByRole('button', { name: /^Ada E2E/ }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('link', { name: 'Change password' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('link', { name: 'Change password' })).toHaveCount(0);
    await page.context().close();
  });

  test('the screen locks after 15 idle minutes, keeps the page, and the PIN unlocks it', async ({
    browser,
  }) => {
    const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
    await page
      .getByRole('navigation', { name: 'Sections' })
      .getByRole('link', { name: 'Reports' })
      .click();
    await page.evaluate(() =>
      localStorage.setItem('divhelp.last_activity', String(Date.now() - 16 * 60_000)),
    );
    await expect(page.getByRole('heading', { name: 'This PC is locked' })).toBeVisible({
      timeout: 20_000,
    });
    // Every screen before the shell has the two schools and, folded below, help, like Sign in.
    await expect(page.getByRole('heading', { name: 'Div-Help College' })).toBeVisible();
    await expect(page.getByText('If something stops you', { exact: true })).toBeVisible();
    await shot(page, 'lock-pin-1366');
    await page.getByLabel('PIN').fill('000000');
    await page.getByLabel('PIN').press('Enter');
    await expect(page.getByText('Wrong PIN. 4 tries left.')).toBeVisible();
    await page.getByLabel('PIN').fill(PIN);
    await page.getByLabel('PIN').press('Enter');
    await expect(page.getByRole('heading', { name: 'Reports', level: 1 })).toBeVisible();
    await page.context().close();
  });

  test('with no connection the PC opens to Unlock this PC, and the work is saved there', async ({
    browser,
  }) => {
    const page = await accountantAtPc(browser, f.pcs.Q.token, f.bola);
    // The server cannot be reached; the app's own files still load, as the installed app
    // serves them from its cache. A test on the built app with the network really off is
    // still to come (the offline-test scenarios).
    await page.route('**/api/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Unlock this PC' })).toBeVisible();
    await expect(page.getByText('If something stops you', { exact: true })).toBeVisible();
    await shot(page, 'unlock-1366');
    await page.getByLabel('PIN').fill(PIN);
    await page.getByLabel('PIN').press('Enter');
    await expect(page.getByRole('link', { name: /^Offline/ })).toContainText('saved on this PC');
    await page.getByRole('link', { name: /^Offline/ }).click();
    await expect(page.getByRole('heading', { name: 'Sync status', level: 1 })).toBeVisible();
    await expect(page.getByText('Everything on this PC has been sent.')).toBeVisible();
    await shot(page, 'sync-status-offline-1366');
    await page.context().close();
  });

  test('signing out asks first, then clears the PIN on this PC', async ({ browser }) => {
    const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
    await page.getByRole('button', { name: /^Ada E2E/ }).click();
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Sign out of this PC?' });
    await expect(dialog).toContainText('Your PIN on this PC will be cleared');
    await dialog.getByRole('button', { name: 'Sign out' }).click();
    // Sign out sends this PC's waiting work first (security review S1), so it takes as long as
    // a sync, longer than 5 seconds when the PC is busy.
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'Unlock with your PIN instead' })).toHaveCount(0);
    await page.context().close();
  });
});

test.describe('small screens and large text', () => {
  test('on a phone-sized screen the sidebar is a Menu that opens a drawer', async ({ browser }) => {
    const page = await accountantAtPc(browser, f.pcs.P.token, f.ada, 'phone');
    await expect(page.getByRole('complementary', { name: 'Main menu' })).toBeHidden();
    await fitsWidth(page);
    await targetsAreBigEnough(page);
    await shot(page, 'office-accountant-390');
    await page.getByRole('button', { name: 'Menu' }).click();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await expect(drawer.getByRole('link', { name: 'Salaries' })).toBeVisible();
    await targetsAreBigEnough(page);
    await shot(page, 'office-drawer-390');
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await page.getByRole('button', { name: 'Menu' }).click();
    await drawer.getByRole('link', { name: 'Salaries' }).click();
    await expect(drawer).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Salaries', level: 1 })).toBeVisible();
    await page.context().close();
  });

  test('with Windows text at 150% on a 1366 × 768 screen, everything still fits', async ({
    browser,
  }) => {
    const page = await accountantAtPc(browser, f.pcs.P.token, f.ada, 'largeText');
    await fitsWidth(page);
    await targetsAreBigEnough(page);
    await page.goto('/sync');
    // A full reload: the app starts again, so wait for the page itself before measuring.
    await expect(page.getByRole('heading', { name: 'Sync status', level: 1 })).toBeVisible();
    await fitsWidth(page);
    await targetsAreBigEnough(page);
    await shot(page, 'office-large-text');
    await page.context().close();
  });
});

test.describe('an Admin', () => {
  test('signs in with a password alone and sees Setup, every page in it built', async ({
    browser,
  }) => {
    const page = await openDevice(browser, { token: f.pcs.P.token });
    await signInWithScreen(page, f.admin);
    await page.getByRole('link', { name: 'Setup' }).click();
    await expect(page.getByRole('heading', { name: 'Setup', level: 1 })).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'School details and letterhead', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Users and office PCs', exact: true }),
    ).toBeVisible();
    // Built pages say nothing more.
    await expect(page.getByRole('link', { name: 'Sessions and terms', exact: true })).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Classes and promotion order', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Approval thresholds', exact: true }),
    ).toBeVisible();
    await noAxeViolations(page);
    await shot(page, 'office-admin-setup-1366');
    await page.context().close();
  });

  test('away from the PC too long, types the password again', async ({ browser }) => {
    const page = await openDevice(browser, { token: f.pcs.P.token });
    await signInWithScreen(page, f.admin);
    await expect(page.getByRole('link', { name: 'Setup' })).toBeVisible();
    await page.evaluate(() =>
      localStorage.setItem('divhelp.last_activity', String(Date.now() - 16 * 60_000)),
    );
    await expect(page.getByRole('heading', { name: 'Divhelp is locked' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByLabel('Email')).toHaveValue(f.admin.email);
    await expect(page.getByText('If something stops you', { exact: true })).toBeVisible();
    await shot(page, 'lock-password-1366');
    await page.getByLabel('Password').fill(f.admin.password);
    await page.getByLabel('Password').press('Enter');
    await expect(page.getByRole('link', { name: 'Setup' })).toBeVisible();
    await page.context().close();
  });
});

test.describe('the Proprietor', () => {
  test('gets the phone layout: four tabs at the bottom, no Setup, no office screens', async ({
    browser,
  }) => {
    const page = await openDevice(browser, { size: 'phone' });
    await signInWithScreen(page, f.proprietor);
    await expect(page).toHaveURL(/\/overview$/);
    const tabs = page.getByRole('navigation', { name: 'Sections' });
    for (const name of ['Overview', 'Approvals', 'Reports', 'Search'])
      await expect(tabs.getByRole('link', { name })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Setup' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
    await fitsWidth(page);
    await targetsAreBigEnough(page);
    await noAxeViolations(page);
    await shot(page, 'proprietor-390');
    await page.goto('/debtors');
    await expect(page).toHaveURL(/\/overview$/);
    await page.goto('/setup');
    await expect(page).toHaveURL(/\/overview$/);
    await page.context().close();
  });
});

test.describe('the sign-in screens', () => {
  test('S1 says what went wrong, with no hint about which part was wrong', async ({ browser }) => {
    const page = await openDevice(browser, { size: 'phone' });
    await page.getByLabel('Email').fill(f.admin.email);
    await page.getByLabel('Password').fill('not the password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toHaveText('Email or password is wrong.');
    await targetsAreBigEnough(page);
    await noAxeViolations(page);
    await shot(page, 'sign-in-error-390');
    await page.context().close();
  });

  test('an accountant on a PC that is not registered is told to ask an Admin', async ({
    browser,
  }) => {
    const page = await openDevice(browser);
    await signInWithScreen(page, f.ada);
    await expect(page.getByRole('alert')).toHaveText(
      'This PC is not registered for the accounts app. Ask an Admin to register it.',
    );
    await page.context().close();
  });

  test('S3 refuses a PIN anyone would guess, next to the field', async ({ browser }) => {
    const page = await openDevice(browser, { token: f.pcs.Q.token });
    await signInWithScreen(page, f.bola);
    await page.getByLabel('PIN', { exact: true }).fill('123456');
    await page.getByLabel('Confirm PIN').fill('123456');
    await page.getByLabel('Confirm PIN').press('Enter');
    await expect(page.getByText('That PIN is easy to guess. Choose another.')).toBeVisible();
    // The cursor goes back to the field that needs changing.
    await expect(page.getByLabel('PIN', { exact: true })).toBeFocused();
    await expect(page.getByText('About your PIN', { exact: true })).toBeVisible();
    await noAxeViolations(page);
    await shot(page, 'set-pin-error-1366');
    await page.context().close();
  });
});
