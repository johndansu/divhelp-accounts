import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { fixtures } from './office-pc.js';
import {
  animationsDone,
  fitsWidth,
  shot,
  signInWithScreen,
  SIZES,
  targetsAreBigEnough,
} from './ui.js';

// docs/04 S2, the authenticator code (security review S6). The test server runs with codes
// off, so the real sign-in is let through and only its answer is changed to "a code is still
// needed"; the code calls are answered here. What the server does with codes (one use per
// code, 30 days per device, setup) is tested in apps/api/src/auth/auth.db.test.ts.

const f = fixtures();
test.use({ actionTimeout: 15_000 });

const QR =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const KEY = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

async function codeAsked(browser: Browser, size: keyof typeof SIZES, setup: boolean) {
  // The app's offline worker must not answer the API calls, so they can be changed here.
  const context = await browser.newContext({ viewport: SIZES[size], serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.route('**/api/auth/sign-in', async (route) => {
    const response = await route.fetch();
    const answer = (await response.json()) as Record<string, unknown>;
    await route.fulfill({
      response,
      json: { ...answer, stage: 'awaiting_code', needsAuthenticatorSetup: setup },
    });
  });
  await page.goto('/');
  return page;
}

/** Answers each call in turn with the next reply, and counts them. */
async function answerInTurn(page: Page, path: string, replies: { status: number; json: object }[]) {
  const calls: unknown[] = [];
  await page.route(`**/api${path}`, async (route) => {
    calls.push(route.request().postDataJSON());
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)]!;
    await route.fulfill({ status: reply.status, json: reply.json });
  });
  return calls;
}

async function checks(page: Page, name: string) {
  await animationsDone(page);
  await fitsWidth(page);
  await targetsAreBigEnough(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
  await shot(page, name);
}

for (const size of ['phone', 'office'] as const) {
  test(`first sign-in on a ${size}: scan the QR code, then the first code finishes signing in`, async ({
    browser,
  }) => {
    const page = await codeAsked(browser, size, true);
    const starts = await answerInTurn(page, '/auth/authenticator/start', [
      {
        status: 200,
        json: {
          qrDataUrl: QR,
          secret: KEY,
          uri: `otpauth://totp/Divhelp%20Accounts:proprietor?secret=${KEY}&issuer=Divhelp%20Accounts`,
        },
      },
    ]);
    const codes = await answerInTurn(page, '/auth/authenticator/confirm', [
      { status: 401, json: { message: 'That code is wrong. Scan the QR code again and retry.' } },
      { status: 200, json: { stage: 'active', needsAuthenticatorSetup: false } },
    ]);
    await signInWithScreen(page, f.proprietor);

    await expect(
      page.getByRole('heading', { name: 'Set up your authenticator app' }),
    ).toBeVisible();
    await expect(
      page.getByText('Scan this with an authenticator app such as Google Authenticator'),
    ).toBeVisible();
    await expect(
      page.getByRole('img', { name: 'QR code for your authenticator app' }),
    ).toBeVisible();
    await expect(page.getByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')).toBeVisible();
    // On the phone itself, the QR code cannot be scanned: the link opens the app instead.
    await expect(
      page.getByRole('link', { name: 'Open it in your authenticator app' }),
    ).toHaveAttribute('href', new RegExp(`^otpauth://totp/.+secret=${KEY}`));
    await checks(page, `S2-setup-${size}`);

    // A pasted code with a space in it is taken as six digits; Enter sends it.
    const field = page.getByLabel('Code shown in the app');
    await expect(field).toBeFocused();
    await field.fill('12 34 56');
    await expect(field).toHaveValue('123456');
    await field.press('Enter');
    await expect(field).toHaveAccessibleDescription(
      'That code is wrong. Scan the QR code again and retry.',
    );
    await expect(field).toHaveValue('');

    await field.fill('654321');
    await field.press('Enter');
    await expect(page).toHaveURL(/\/overview$/, { timeout: 20_000 });
    expect(codes).toEqual([{ code: '123456' }, { code: '654321' }]);
    // One secret only: a second start would make the QR code on screen wrong.
    expect(starts).toHaveLength(1);
    await page.context().close();
  });
}

test('a remembered person: the code, a code used twice, and the 10-minute limit', async ({
  browser,
}) => {
  const page = await codeAsked(browser, 'office', false);
  const codes = await answerInTurn(page, '/auth/code', [
    {
      status: 401,
      json: {
        message:
          'That code was already used. Wait for the next code on your phone and enter that one.',
      },
    },
    { status: 401, json: { message: 'Sign in to continue.' } },
  ]);
  await signInWithScreen(page, f.admin);

  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await expect(page.getByText('Enter the 6-digit code from your authenticator app.')).toBeVisible();
  // Someone who never set one up learns at once that another person may have.
  await expect(page.getByText('Never set up an authenticator app for Divhelp')).toBeVisible();
  await checks(page, 'S2-code-office');

  const field = page.getByLabel('Code', { exact: true });
  await field.fill('12345');
  await field.press('Enter');
  await expect(field).toHaveAccessibleDescription(
    'Enter the 6 digits your authenticator app shows.',
  );
  expect(codes).toHaveLength(0);

  await field.fill('111111');
  await field.press('Enter');
  await expect(field).toHaveAccessibleDescription(
    'That code was already used. Wait for the next code on your phone and enter that one.',
  );

  // After 10 minutes the server has forgotten the password step: start again at S1.
  await field.fill('222222');
  await field.press('Enter');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText(
    'The code step lasts 10 minutes. Sign in again.',
  );
  await page.context().close();
});
