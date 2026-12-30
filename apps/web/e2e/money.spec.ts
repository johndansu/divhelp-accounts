import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { fixtures } from './office-pc.js';
import {
  accountantAtPc,
  fitsWidth,
  localRows,
  openDevice,
  shot,
  signInWithScreen,
  tabThrough,
  targetsAreBigEnough,
} from './ui.js';

// Build step 08: Money (docs/04 A6) on a real office PC copy against the test API. The seed
// leaves GTBank's November statement worked through to the 20th, with six lines waiting: a
// cash deposit (the cash box transfer), three parents' transfers, diesel bought by card and the
// month's SMS charges. The tests below share that one database, in this order.
// Only Admins see the bank (John, 5 Dec 2026), and bank statements are worked on online and
// kept on the server only (security review S5, 30 Dec 2026): no PC holds a copy.

const f = fixtures();

/** The Admin signed in at an office PC. Admins have no PIN: they type the password. */
async function adminAtPc(browser: Browser, token: string): Promise<Page> {
  const page = await openDevice(browser, { token });
  await signInWithScreen(page, f.admin);
  await expect(page.getByRole('link', { name: 'Setup' })).toBeVisible();
  return page;
}

async function readyPc(page: Page) {
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });
}

async function openMoney(page: Page) {
  await page.goto('/money');
  await expect(page.getByRole('heading', { name: 'Cash position', level: 2 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recent transactions' })).toBeVisible();
}

const linesTable = (page: Page) =>
  page.getByRole('region', { name: 'Bank lines waiting, oldest first' });

/** The waiting line whose narration contains the text, with every line shown. */
async function line(page: Page, text: string | RegExp): Promise<Locator> {
  await expect(linesTable(page)).toBeVisible();
  const more = page.getByRole('button', { name: /^Show all \d+ lines$/ });
  if (await more.isVisible()) await more.click();
  return linesTable(page).getByRole('row').filter({ hasText: text });
}

/** "₦85,000" or "−₦1,075.50" as kobo. */
function koboOf(shown: string): bigint {
  const negative = /^[−-]/.test(shown.trim());
  const [whole = '0', part = ''] = shown.replace(/[^\d.]/g, '').split('.');
  const value = BigInt(whole) * 100n + BigInt(part.padEnd(2, '0'));
  return negative ? -value : value;
}

/** Kobo as typed into an amount box: "133730.00". */
const typed = (value: bigint) =>
  `${value < 0n ? '-' : ''}${(value < 0n ? -value : value) / 100n}.${String((value < 0n ? -value : value) % 100n).padStart(2, '0')}`;

test('the Overview: cash position, lines waiting, last month and the cash book', async ({
  browser,
}) => {
  const page = await adminAtPc(browser, f.pcs.P.token);
  await readyPc(page);
  await openMoney(page);

  // One headline figure with when it is as of, then the accounts in a ruled table.
  await expect(page.getByText('in all accounts')).toBeVisible();
  await expect(page.getByText(/^As of .+, from this PC’s records\./)).toBeVisible();
  const position = page.getByRole('region', { name: 'Balance of each account this month' });
  for (const name of ['GTBank Fees', 'Access Bank', 'Zenith Bank', 'Cash box']) {
    await expect(position.getByRole('row').filter({ hasText: name })).toHaveCount(1);
  }
  await expect(position.getByRole('rowheader', { name: 'Total' })).toHaveCount(1);

  // The heading counts the lines waiting; the deposit is suggested as the cash box transfer.
  await expect(page.getByText('6 lines are waiting.', { exact: false })).toBeVisible();
  await expect(await line(page, 'CASH DEPOSIT BY CHIAMAKA OBI')).toContainText(/transfer/i);

  // Last month: every bank, none reconciled yet.
  const reconcile = page.getByRole('region', { name: /^Bank accounts, / });
  await expect(reconcile.getByText('Not started')).toHaveCount(3);

  // The cash book filters by direction.
  const book = page.getByRole('region', { name: 'Cash book, newest first' });
  await expect(book.getByRole('row')).not.toHaveCount(0);
  await expect(book.getByRole('row').filter({ hasText: 'Fees:' })).not.toHaveCount(0);
  await page.getByLabel('Money out').check();
  // Fees are money in: none left once Money out is chosen.
  await expect(book.getByRole('row').filter({ hasText: 'Fees:' })).toHaveCount(0);
  await expect(book.getByRole('row')).not.toHaveCount(0);
  await page.getByLabel('All', { exact: true }).check();

  await fitsWidth(page);
  await targetsAreBigEnough(page);
  await shot(page, 'money-overview');
  await page.context().close();
});

test('accepts a suggestion, records a new payment from a line, and chooses another match', async ({
  browser,
}) => {
  const page = await adminAtPc(browser, f.pcs.P.token);
  await readyPc(page);
  await openMoney(page);

  // An existing record: the incoming side of the cash box transfer.
  await (
    await line(page, 'CASH DEPOSIT BY CHIAMAKA OBI')
  )
    .getByRole('button', { name: /^Accept/ })
    .click();
  await expect(page.getByText(/^Matched to /)).toBeVisible();
  await expect(await line(page, 'CASH DEPOSIT BY CHIAMAKA OBI')).toHaveCount(0);

  // A parent's transfer naming a student: Accept opens Record payment, filled from the line.
  const fees = 'NIP TRF FROM MRS ADAEZE ABUBAKAR FOR ONYINYE FEES';
  await (await line(page, fees)).getByRole('button', { name: /^Accept/ }).click();
  const panel = page.getByRole('dialog', { name: /^Record payment for/ });
  await expect(panel.getByLabel('Amount')).toHaveValue(/^100,000/);
  await expect(panel.getByLabel('Reference')).toHaveValue('FT26339921');
  await shot(page, 'money-payment-from-line');
  await panel.getByRole('button', { name: 'Save payment' }).click();
  const saved = page.getByRole('dialog', { name: 'Payment saved' });
  await expect(saved).toContainText(/Receipt P-\d{6}/);
  await saved.getByRole('button', { name: 'Done' }).click();
  await expect(await line(page, fees)).toHaveCount(0);
  const [payment] = await localRows<{ amount: string; account: string }>(
    page,
    `SELECT CAST(amount_kobo AS TEXT) AS amount, money_account_id AS account
       FROM payments WHERE reference = 'FT26339921'`,
  );
  expect(payment).toEqual({ amount: '10000000', account: f.bankId });

  // Choose another: tick the record by hand; the total must equal the line.
  const parent = 'NIP TRF FROM MR IFEANYI UDOH';
  await (await line(page, parent)).getByRole('button', { name: /^Choose/ }).click();
  const choose = page.getByRole('dialog', { name: 'Choose a match' });
  await choose.getByRole('button', { name: 'Match' }).click();
  await expect(choose.getByRole('alert')).toHaveText('Tick the record or records this line pays.');
  await choose.locator('label.match__choice').filter({ hasText: '165,000' }).first().click();
  await expect(choose.getByText(/^Ticked: ₦165,000 of ₦165,000$/)).toBeVisible();
  await shot(page, 'money-choose-match');
  await choose.getByRole('button', { name: 'Match' }).click();
  // Messages stay until closed, so the deposit's "Matched to" is still showing: wait for this one.
  await expect(page.getByText(/^Matched to Receipt /)).toBeVisible();
  await expect(await line(page, parent)).toHaveCount(0);
  await page.context().close();
});

test('skips a line only with a reason, and it stays on file', async ({ browser }) => {
  const page = await adminAtPc(browser, f.pcs.P.token);
  await readyPc(page);
  await openMoney(page);
  const charges = 'SMS ALERT CHARGES NOV 2026';
  await (await line(page, charges)).getByRole('button', { name: 'Skip' }).click();
  const dialog = page.getByRole('dialog', { name: 'Skip this bank line' });
  await dialog.getByRole('button', { name: 'Skip line' }).click();
  await expect(dialog.getByText('Enter reason.')).toBeVisible();
  await dialog.getByLabel('Reason').fill('Bank charges are recorded once a month.');
  await dialog.getByLabel('Reason').press('Enter');
  await expect(
    page.getByText('The line is skipped. It stays on file with your reason.'),
  ).toBeVisible();
  await expect(await line(page, charges)).toHaveCount(0);
  await page.context().close();
});

test('imports a CSV statement: columns guessed, preview shown, a second import adds nothing', async ({
  browser,
}) => {
  const page = await adminAtPc(browser, f.pcs.P.token);
  await readyPc(page);
  await openMoney(page);
  const csv = [
    'Zenith Bank Plc,,,,,',
    'Account statement,,,,,',
    'Trans Date,Narration,Reference,Debit,Credit,Balance',
    '01/12/2026,NIP TRF FROM MR TUNDE BELLO,FT26340001,,"45,000.00","130,000.00"',
    '02/12/2026,STAMP DUTY,,50.00,,"129,950.00"',
    '03/12/2026,COT CHARGES,,"1,075.50",,"128,874.50"',
  ].join('\r\n');
  const file = { name: 'zenith-december.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) };

  await page.getByRole('button', { name: 'Import bank statement' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Import bank statement' });
  // Old Excel files are explained, not guessed at.
  await dialog.getByLabel('Bank account').selectOption({ label: 'Zenith Bank' });
  await dialog.getByLabel('Statement file').setInputFiles({
    name: 'old.xls',
    mimeType: 'application/vnd.ms-excel',
    buffer: Buffer.from('not really excel'),
  });
  await expect(dialog.getByRole('alert')).toContainText('Save As, Excel Workbook (.xlsx)');

  await dialog.getByLabel('Statement file').setInputFiles(file);
  await expect(dialog.getByText('Guessed from the column names.', { exact: false })).toBeVisible();
  await expect(dialog.getByLabel('Date', { exact: true })).toHaveValue('0');
  await expect(dialog.getByLabel('Money in (credit)')).toHaveValue('4');
  await expect(dialog.getByRole('heading', { name: '3 lines found' })).toBeVisible();
  await expect(dialog.getByRole('row').filter({ hasText: 'COT CHARGES' })).toContainText(
    '₦1,075.50',
  );
  await shot(page, 'money-import');
  await dialog.getByRole('button', { name: 'Import lines' }).click();
  await expect(page.getByText('3 lines imported for Zenith Bank.')).toBeVisible();
  await expect(await line(page, 'STAMP DUTY')).toHaveCount(1);

  // The same file again: the columns are remembered and every line is already held.
  await page.getByRole('button', { name: 'Import bank statement' }).first().click();
  await dialog.getByLabel('Bank account').selectOption({ label: 'Zenith Bank' });
  await dialog.getByLabel('Statement file').setInputFiles(file);
  await expect(dialog.getByText('The columns chosen last time', { exact: false })).toBeVisible();
  await dialog.getByRole('button', { name: 'Import lines' }).click();
  await expect(
    page.getByText(
      'Every line in this file was already imported for Zenith Bank. Nothing was added.',
    ),
  ).toBeVisible();
  await expect(await line(page, 'STAMP DUTY')).toHaveCount(1);
  // Nothing of the statement is kept on the PC (security review S5).
  const tables = await localRows<{ n: number }>(
    page,
    "SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'bank_statement%'",
  );
  expect(tables[0]!.n).toBe(0);
  await page.context().close();
});

test('reconciles last month: agreeing balances lock it; a difference needs a note', async ({
  browser,
}) => {
  const page = await adminAtPc(browser, f.pcs.P.token);
  await readyPc(page);
  await openMoney(page);
  const table = page.getByRole('region', { name: /^Bank accounts, / });

  await table.getByRole('button', { name: 'Reconcile Zenith Bank' }).click();
  let dialog = page.getByRole('dialog', { name: /^Reconcile Zenith Bank, / });
  const app = (await dialog.locator('dd.money').textContent())!;
  const box = dialog.getByLabel('Closing balance on the bank statement (₦)');
  await expect(box).toBeFocused();
  await box.fill(typed(koboOf(app)));
  await expect(dialog.getByText('The balances agree.')).toBeVisible();
  await box.press('Enter');
  await expect(page.getByText(/^Zenith Bank is reconciled for /)).toBeVisible();
  const zenith = table.getByRole('row').filter({ hasText: 'Zenith Bank' });
  await expect(zenith).toContainText('Reconciled');
  await expect(zenith).toContainText('Locked');

  // Access Bank: ₦1,000 less on the statement than in the app.
  await table.getByRole('button', { name: 'Reconcile Access Bank' }).click();
  dialog = page.getByRole('dialog', { name: /^Reconcile Access Bank, / });
  const accessApp = koboOf((await dialog.locator('dd.money').textContent())!);
  await dialog
    .getByLabel('Closing balance on the bank statement (₦)')
    .fill(typed(accessApp - 100_000n));
  await expect(dialog.getByText(/^Difference −₦1,000: the bank shows less/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Save reconciliation' }).click();
  await expect(dialog.getByText('The balances differ. Say why', { exact: false })).toBeVisible();
  await shot(page, 'money-reconcile-difference');
  await dialog.getByLabel('Note').fill('POS charges not recorded yet.');
  await dialog.getByLabel('Note').press('Enter');
  await expect(page.getByText(/^Access Bank for .+ is saved with a difference of /)).toBeVisible();
  await expect(table.getByRole('row').filter({ hasText: 'Access Bank' })).toContainText(
    'Difference −₦1,000',
  );
  // Bank balances asks the server for each account's last reconciled month.
  await page.getByRole('link', { name: 'Bank balances' }).click();
  await expect(
    page
      .getByRole('region', { name: 'Every money account' })
      .getByRole('row')
      .filter({ hasText: 'Zenith Bank' }),
  ).toContainText(
    /(January|February|March|April|May|June|July|August|September|October|November|December) \d{4}/,
  );
  await page.context().close();
});

test('an accountant sees the cash book and their own records, but no bank lines or reconciliation', async ({
  browser,
}) => {
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);
  await page.goto('/money');
  await expect(page.getByRole('heading', { name: 'Cash position', level: 2 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recent transactions' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Bank lines to match/ })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: /^Reconciliation for/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Import bank statement' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Record expense' })).toHaveClass(/btn--primary/);
  await page
    .getByRole('navigation', { name: 'Money tabs' })
    .getByRole('link', { name: 'Bank balances' })
    .click();
  await expect(page.getByRole('region', { name: 'Every money account' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Last reconciled' })).toHaveCount(0);
  await shot(page, 'money-accountant');
  await page.context().close();
});

test('offline, an expense saves on the PC, then syncs', async ({ browser }) => {
  const page = await accountantAtPc(browser, f.pcs.Q.token, f.bola);
  await readyPc(page);
  await openMoney(page);
  await page.context().setOffline(true);
  await page.getByRole('button', { name: 'Record expense' }).click();
  const dialog = page.getByRole('dialog', { name: 'Record expense' });
  await dialog.getByLabel('Category').selectOption({ label: 'Diesel and generator' });
  await dialog.getByLabel('Amount (₦)').fill('12,500');
  await dialog.getByLabel('Paid from').selectOption({ label: 'Cash box' });
  await dialog.getByLabel('Paid to (optional)').fill('Mobil filling station, Ikeja');
  await dialog.getByLabel('Paid to (optional)').press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^Offline/ })).toContainText('1 waiting');
  await expect(
    page
      .getByRole('region', { name: 'Cash book, newest first' })
      .getByRole('row')
      .filter({ hasText: '₦12,500' })
      .first(),
  ).toBeVisible();

  await page.context().setOffline(false);
  await readyPc(page);
  const [row] = await localRows<{ n: number }>(
    page,
    `SELECT count(*) AS n FROM _queue WHERE status = 'waiting'`,
  );
  expect(row!.n).toBe(0);
  const [expense] = await localRows<{ amount: string; payee: string }>(
    page,
    `SELECT CAST(amount_kobo AS TEXT) AS amount, payee FROM expenses
      WHERE payee = 'Mobil filling station, Ikeja'`,
  );
  expect(expense).toEqual({ amount: '1250000', payee: 'Mobil filling station, Ikeja' });
  await page.context().close();
});

test('two Admins skip the same line: the second is told, and the list is asked again', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const card = 'POS PURCHASE TOTAL NIG PLC IKEJA';
  const p = await adminAtPc(browser, f.pcs.P.token);
  const q = await adminAtPc(browser, f.pcs.Q.token);
  await readyPc(p);
  await readyPc(q);
  await openMoney(q);
  await (await line(q, card)).getByRole('button', { name: 'Skip' }).click();
  const late = q.getByRole('dialog', { name: 'Skip this bank line' });
  await late.getByLabel('Reason').fill('Diesel paid by card, recorded with the cash expenses.');

  await openMoney(p);
  await (await line(p, card)).getByRole('button', { name: 'Skip' }).click();
  const first = p.getByRole('dialog', { name: 'Skip this bank line' });
  await first.getByLabel('Reason').fill('Recorded once with the month’s diesel.');
  await first.getByRole('button', { name: 'Skip line' }).click();
  await expect(p.getByText('The line is skipped.', { exact: false })).toBeVisible();

  await late.getByRole('button', { name: 'Skip line' }).click();
  await expect(late.getByRole('alert')).toHaveText(
    'This statement line was already skipped, maybe by the other Admin. Reload the list.',
  );
  await shot(q, 'money-skipped-by-other-admin');
  await late.getByRole('button', { name: 'Go back' }).click();
  await expect(await line(q, card)).toHaveCount(0);
  await p.context().close();
  await q.context().close();
});

test('offline, an Admin still sees the cash, and is told the bank work needs the internet', async ({
  browser,
}) => {
  const page = await adminAtPc(browser, f.pcs.P.token);
  await readyPc(page);
  await openMoney(page);
  await page.context().setOffline(true);
  // Opened again inside the app, as the page cannot be loaded from the server offline.
  await page.getByRole('link', { name: 'Bank balances' }).click();
  await expect(
    page
      .getByRole('region', { name: 'Every money account' })
      .getByRole('row')
      .filter({ hasText: 'Zenith Bank' }),
  ).toContainText('Needs internet');
  await page.getByRole('link', { name: 'Overview' }).click();
  await expect(
    page.getByRole('heading', { name: 'Connect to the internet to see bank lines' }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Connect to the internet to see reconciliation' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Cash position', level: 2 })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Cash book, newest first' })).toBeVisible();
  await shot(page, 'money-bank-needs-internet');
  await page.getByRole('button', { name: 'Import bank statement' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Import bank statement' });
  await dialog.getByLabel('Bank account').selectOption({ label: 'Zenith Bank' });
  await dialog.getByLabel('Statement file').setInputFiles({
    name: 'zenith.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'Trans Date,Narration,Reference,Debit,Credit,Balance\r\n04/12/2026,NIP TRF FROM ADA OBI,FT26340009,,"5,000.00","5,000.00"',
    ),
  });
  await dialog.getByRole('button', { name: 'Import lines' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(
    'Bank statements are kept on the server. Connect to the internet, then try again.',
  );
  await page.context().setOffline(false);
  await expect(linesTable(page)).toBeVisible({ timeout: 30_000 });
  await page.context().close();
});

test('the other tabs: expenses, transfers and an account with its month', async ({ browser }) => {
  const page = await adminAtPc(browser, f.pcs.P.token);
  await readyPc(page);
  const tabs = page.getByRole('navigation', { name: 'Money tabs' });

  await page.goto('/money/expenses');
  await page.getByLabel('Month').selectOption({ label: 'November 2026' });
  const expenses = page.getByRole('region', { name: 'Expenses, newest first' });
  await expect(expenses.getByRole('row').filter({ hasText: /Adebayo/i })).not.toHaveCount(0);
  await expect(expenses.getByRole('rowheader', { name: 'Total' })).toHaveCount(1);
  await shot(page, 'money-expenses');

  await tabs.getByRole('link', { name: 'Transfers' }).click();
  await page.getByLabel('Month').selectOption({ label: 'November 2026' });
  await expect(
    page.getByRole('region', { name: 'Transfers, newest first' }).getByRole('row').filter({
      hasText: 'Cash box',
    }),
  ).not.toHaveCount(0);

  await tabs.getByRole('link', { name: 'Bank balances' }).click();
  const balances = page.getByRole('region', { name: 'Every money account' });
  await expect(balances.getByRole('row').filter({ hasText: 'GTBank Fees' })).toContainText(
    'October 2026',
  );
  await shot(page, 'money-bank-balances');
  await balances.getByRole('link', { name: 'GTBank Fees' }).click();
  await expect(page.getByRole('heading', { name: 'GTBank Fees', level: 1 })).toBeVisible();
  await page.getByLabel('Month').selectOption({ label: 'November 2026' });
  await expect(page.getByText('Balance at the end')).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Movements in November 2026, newest first' }).getByRole('row'),
  ).not.toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reconcile November 2026' })).toBeVisible();
  await fitsWidth(page);
  await shot(page, 'money-account');
  await page.context().close();
});

test('on a phone: tables stack, nothing scrolls sideways, every target is 44 px', async ({
  browser,
}) => {
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada, 'phone');
  await readyPc(page);
  await openMoney(page);
  const cell = page
    .getByRole('region', { name: 'Balance of each account this month' })
    .locator('tbody td')
    .first();
  expect(await cell.evaluate((td) => getComputedStyle(td).display)).toBe('flex');
  await expect(cell).toHaveAttribute('data-label', 'Account');
  await fitsWidth(page);
  await targetsAreBigEnough(page);
  await shot(page, 'money-phone');
  await page.getByRole('button', { name: 'Record expense' }).click();
  await expect(page.getByRole('dialog', { name: 'Record expense' })).toBeVisible();
  await fitsWidth(page);
  await targetsAreBigEnough(page);
  await shot(page, 'money-phone-expense');
  await page.context().close();
});

test('the Overview is reachable with the keyboard alone, focus always visible', async ({
  browser,
}) => {
  const page = await adminAtPc(browser, f.pcs.P.token);
  await readyPc(page);
  await openMoney(page);
  const stops = await tabThrough(page, 200);
  for (const name of ['Import bank statement', 'Record expense', 'Record transfer']) {
    expect(stops).toContain(`button:${name}`);
  }
  expect(stops.some((stop) => stop.startsWith('button:Accept'))).toBe(true);
  await page.context().close();
});
