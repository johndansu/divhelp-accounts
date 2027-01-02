import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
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

// Build step 12: Stock & assets (docs/04 A8). An accountant's PC with no internet records a
// purchase, sells to a student, runs a stock count, adds an asset and asks to dispose of one;
// back online, the server accepts every one (rules §13, §14; John, 6 Dec 2026).

const f = fixtures();

async function readyPc(page: Page) {
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });
}

async function noAxeViolations(page: Page) {
  await animationsDone(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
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

const printed = (page: Page) =>
  page.evaluate(() => (window as unknown as { printed: string[] }).printed);

test('stock offline: a purchase, a sale to a student and a stock count, all accepted', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);
  const student = f.students[11]!;
  await page.goto(`/students/${student}`);
  await expect(page.getByRole('button', { name: 'More' })).toBeVisible();
  await page.context().setOffline(true);

  // Sell from the student's account; Record payment is offered next.
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Sell stock item' }).click();
  const sell = page.getByRole('dialog', { name: 'Sell stock item' });
  await sell.getByLabel('Item').selectOption({ label: 'Shirt, size 10, ₦5,000 (40 on hand)' });
  await sell.getByLabel('Quantity').fill('41');
  await sell.getByLabel('Quantity').press('Enter');
  await expect(sell.getByText(/There are only 40 of Shirt, size 10 on hand/)).toBeVisible();
  await sell.getByLabel('Quantity').fill('2');
  await expect(sell.getByText(/Adds ₦10,000 to /)).toBeVisible();
  await sell.getByRole('button', { name: 'Sell' }).click();
  await expect(
    sell.getByText(/2 Shirt, size 10 sold to .* ₦10,000 is on their account\./),
  ).toBeVisible();
  await expect(sell.getByRole('button', { name: 'Record payment' })).toBeFocused();
  await sell.getByRole('button', { name: 'Done' }).click();

  // Stock: Low is a word beside the colour; the purchase moves the average.
  await page
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('link', { name: 'Stock & assets' })
    .click();
  await expect(page.getByRole('heading', { name: 'Stock & assets', level: 1 })).toBeVisible();
  const table = page.getByRole('table');
  await expect(table.getByRole('row', { name: /Sportswear set/ }).getByText('Low')).toBeVisible();
  await expect(table.getByRole('row', { name: /Shirt, size 10/ })).toContainText('38 piece');
  await page.getByRole('button', { name: 'Record purchase' }).click();
  const buy = page.getByRole('dialog', { name: 'Record purchase' });
  await buy.getByLabel('Item').selectOption({ label: 'Shirt, size 10 (38 on hand)' });
  await buy.getByLabel('Quantity bought').fill('62');
  await buy.getByLabel('Total cost (₦)').fill('217,000');
  await buy.getByLabel('Paid from').selectOption({ index: 1 });
  await buy.getByLabel('Supplier (optional)').fill('Uniform House');
  await buy.getByLabel('Supplier (optional)').press('Enter');
  await expect(page.getByText('Purchase saved: 62 Shirt, size 10 for ₦217,000.')).toBeVisible();
  // (38 × ₦3,000 + ₦217,000) ÷ 100 = ₦3,310.
  const shirts = table.getByRole('row', { name: /Shirt, size 10/ });
  await expect(shirts).toContainText('100 piece');
  await expect(shirts).toContainText('₦3,310');
  await fitsWidth(page);
  await targetsAreBigEnough(page);
  await shot(page, 'stock-table');
  // Any list sorts by a column's name (John, 2 Jan 2027): A to Z first, then turned round.
  await table.getByRole('button', { name: 'Category' }).click();
  await expect(table.getByRole('columnheader', { name: 'Category' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  await expect(table.getByRole('row').nth(1)).toContainText('Exercise books');
  await table.getByRole('button', { name: 'Category' }).click();
  await expect(table.getByRole('row').nth(1)).toContainText('Uniforms');
  // Money sorts largest first.
  await table.getByRole('button', { name: 'Stock value' }).click();
  await expect(table.getByRole('columnheader', { name: 'Stock value' })).toHaveAttribute(
    'aria-sort',
    'descending',
  );

  // A stock count: print the sheet, enter what was found, review, post.
  await page.getByRole('button', { name: 'Start stock count' }).click();
  await page
    .getByRole('dialog', { name: 'Start stock count' })
    .getByRole('button', { name: 'Start count' })
    .click();
  await expect(page.getByRole('heading', { name: /^Stock count, / })).toBeVisible();
  await stubPrinter(page);
  await page.getByRole('button', { name: 'Print count sheet' }).click();
  await expect.poll(async () => (await printed(page)).length).toBe(1);
  const sheet = (await printed(page))[0]!;
  expect(sheet).toContain('Exercise books, pack of 10');
  expect(sheet).not.toContain('120');
  await page.getByRole('textbox', { name: /Exercise books, pack of 10/ }).fill('118');
  await page.getByRole('textbox', { name: /Exercise books, pack of 10/ }).press('Enter');
  await expect(page.getByText('Counts saved.')).toBeVisible();
  await shot(page, 'stock-count');
  await page.getByRole('button', { name: 'Review and post' }).click();
  const review = page.getByRole('dialog', { name: 'Review and post the count' });
  await expect(review.getByRole('row', { name: /Exercise books/ })).toContainText('-2');
  await expect(review.getByRole('row', { name: /Exercise books/ })).toContainText(
    'Adjusted at once',
  );
  await review.getByRole('button', { name: 'Post count' }).click();
  await expect(page.getByText('Stock count posted. 1 adjusted.')).toBeVisible();
  await expect(table.getByRole('row', { name: /Exercise books/ })).toContainText('118 pack');
  await expect(page.getByRole('link', { name: /^Offline/ })).toContainText('waiting');

  await page.context().setOffline(false);
  await readyPc(page);
  const queued = await localRows<{ action: string; status: string }>(
    page,
    `SELECT action, status FROM _queue WHERE action LIKE 'stock%' ORDER BY seq`,
  );
  expect(queued).toEqual([
    { action: 'stock.sell', status: 'accepted' },
    { action: 'stock.purchase', status: 'accepted' },
    { action: 'stock_count.start', status: 'accepted' },
    { action: 'stock_count.save', status: 'accepted' },
    { action: 'stock_count.post', status: 'accepted' },
  ]);
  await page.context().close();
});

test('assets offline: add one with its tag, see its value, ask to dispose, print labels', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);
  await page.goto('/stock/assets');
  await expect(page.getByRole('heading', { name: 'Asset register' })).toBeVisible();
  await page.context().setOffline(true);

  await page.getByRole('button', { name: 'Add asset' }).click();
  const add = page.getByRole('dialog', { name: 'Add asset' });
  await add.getByLabel('Category').selectOption({ label: 'Generators' });
  await expect(
    add.getByText(new RegExp(`Its tag will be DHC-GEN-${f.pcs.P.prefix}\\d{3}\\.`)),
  ).toBeVisible();
  await add.getByLabel('Name').fill('Generator, 20 kVA');
  await add.getByLabel('Cost (₦)').fill('1,200,000');
  await add.getByLabel('Location (optional)').fill('Hostel');
  await add.getByLabel('Location (optional)').press('Enter');
  await expect(
    page.getByText(
      new RegExp(`Generator, 20 kVA added to the register as DHC-GEN-${f.pcs.P.prefix}\\d{3}\\.`),
    ),
  ).toBeVisible();

  // Filters by category and location.
  await page.getByLabel('Location').selectOption('Hostel');
  await expect(page.getByRole('table').getByRole('row')).toHaveCount(1 + 1 + 1);
  await page.getByLabel('Location').selectOption('');
  await page.getByLabel('Category').selectOption({ label: 'Land' });
  await expect(page.getByRole('row', { name: /School land/ })).toContainText('₦');
  await page.getByLabel('Category').selectOption('');

  await stubPrinter(page);
  await page.getByRole('button', { name: 'Print tag labels' }).click();
  await expect.poll(async () => (await printed(page)).length).toBe(1);
  expect((await printed(page))[0]).toContain('DHC-GEN-A001');
  expect((await printed(page))[0]).toContain('Generator, 20 kVA');
  await fitsWidth(page);
  await shot(page, 'assets-register');

  // The generator of worked example G: its value over time, then Dispose with the loss shown.
  await page.getByRole('link', { name: 'Generator, 60 kVA' }).click();
  await expect(page.getByRole('heading', { name: 'Generator, 60 kVA', level: 1 })).toBeVisible();
  await expect(
    page.getByRole('img', { name: /Value of Generator, 60 kVA: ₦4,800,000 on 15 Mar 2026/ }),
  ).toBeVisible();
  await page.getByLabel('As of').fill('2026-12-31');
  await expect(page.getByText('₦4,125,000').first()).toBeVisible();
  await shot(page, 'asset-page');
  await page.getByRole('button', { name: 'Dispose' }).click();
  const dispose = page.getByRole('dialog', { name: 'Dispose of Generator, 60 kVA' });
  await dispose.getByLabel('Sold for (₦)').fill('100,000');
  await expect(dispose.getByText('Loss on disposal')).toBeVisible();
  await dispose.getByLabel('Reason').fill('Replaced');
  await dispose.getByLabel('Reason').press('Enter');
  await expect(dispose.getByText('Choose the account the money went into.')).toBeVisible();
  await dispose.getByLabel('Received into').selectOption({ index: 1 });
  await dispose.getByRole('button', { name: 'Send for approval' }).click();
  await expect(
    page.getByText('Disposing of Generator, 60 kVA sent to the Proprietor for approval.'),
  ).toBeVisible();
  await expect(page.getByText('Disposal waiting for the Proprietor')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Dispose' })).toHaveCount(0);
  await noAxeViolations(page);

  await page.context().setOffline(false);
  await readyPc(page);
  const queued = await localRows<{ action: string; status: string }>(
    page,
    `SELECT action, status FROM _queue WHERE action LIKE 'asset%' ORDER BY seq`,
  );
  expect(queued).toEqual([
    { action: 'asset.add', status: 'accepted' },
    { action: 'asset.dispose', status: 'accepted' },
  ]);
  await page.context().close();
});

test('an Admin keeps the stock items and asset categories in Setup', async ({ browser }) => {
  const page = await openDevice(browser, { token: f.pcs.Q.token });
  await signInWithScreen(page, f.admin);
  await expect(page.getByRole('link', { name: 'Setup' })).toBeVisible();
  await page.goto('/setup/stock-items');
  await expect(page.getByRole('heading', { name: 'Stock items', level: 1 })).toBeVisible();
  await expect(page.getByRole('row', { name: /UNI-SH10/ })).toContainText('₦5,000');
  // The category is picked from a list (John, 2 Jan 2027).
  await page.getByRole('button', { name: 'Change Shirt, size 10' }).click();
  const item = page.getByRole('dialog', { name: 'Change Shirt, size 10' });
  await expect(item.getByLabel('Category (optional)')).toHaveValue('Uniforms');
  await expect(item.getByLabel('Category (optional)').locator('option')).toContainText([
    'No category',
    'Uniforms',
    'Textbooks',
    'Other',
  ]);
  await noAxeViolations(page);
  await item.getByRole('button', { name: 'Cancel' }).click();
  await noAxeViolations(page);
  await page.goto('/setup/asset-categories');
  await expect(
    page.getByRole('heading', { name: 'Asset categories and useful lives', level: 1 }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Change Generators' }).click();
  const change = page.getByRole('dialog', { name: 'Change Generators' });
  await expect(change.getByLabel('Tag code')).toHaveAttribute('readonly', '');
  await change.getByRole('button', { name: 'Cancel' }).click();
  await noAxeViolations(page);

  // Adding one: the usual categories to pick, those already added left out; the tag code and
  // useful life fill in (John, 2 Jan 2027).
  await page.getByRole('button', { name: 'Add category' }).click();
  const add = page.getByRole('dialog', { name: 'Add category' });
  const picker = add.getByLabel('Category', { exact: true });
  await expect(picker.locator('option', { hasText: 'Generators' })).toHaveCount(0);
  await add.getByRole('button', { name: 'Add category' }).click();
  await expect(add.getByText('Choose a category, or Another category to type one.')).toBeVisible();
  await picker.selectOption({ label: 'Office equipment' });
  await expect(add.getByLabel('Tag code')).toHaveValue('OFF');
  await expect(add.getByLabel('Useful life (years)')).toHaveValue('5');
  await noAxeViolations(page);
  await add.getByRole('button', { name: 'Add category' }).click();
  await expect(page.getByText(/^Office equipment saved\./)).toBeVisible();
  await expect(page.getByRole('row', { name: /Office equipment/ })).toContainText('OFF');
  await page.context().close();
});
