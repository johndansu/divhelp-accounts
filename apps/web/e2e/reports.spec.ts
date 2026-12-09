import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import readXlsxFile from 'read-excel-file/node';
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

// Build step 14: Reports (docs/04 A9 and B3, docs/09). On an office PC a report is worked
// out from the PC's own copy; on the Proprietor's phone the server works it out. Every print,
// PDF and Excel export is logged (CLAUDE.md rule 13).

const f = fixtures();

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

async function noAxeViolations(page: Page) {
  await animationsDone(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
}

test('an Admin opens Term fees on an office PC, prints it and exports it to Excel', async ({
  browser,
}) => {
  const page = await openDevice(browser, { token: f.pcs.Q.token });
  await signInWithScreen(page, f.admin);
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });

  await page.getByRole('link', { name: 'Reports' }).click();
  await expect(page.getByRole('heading', { name: 'Reports', level: 1 })).toBeVisible();
  for (const group of ['Fees', 'Salaries', 'Money', 'Stock and assets', 'Overall', 'System']) {
    await expect(page.getByRole('heading', { name: group, level: 2 })).toBeVisible();
  }
  await noAxeViolations(page);
  await fitsWidth(page);
  await shot(page, 'reports-1366');

  await page.getByRole('link', { name: /^Term fees/ }).click();
  await expect(page.getByRole('heading', { name: 'Term fees', level: 1 })).toBeVisible();
  await expect(page.getByText(/^Worked out on this PC/)).toBeVisible();
  const table = page.getByRole('region', { name: 'Term fees' });
  await expect(table.getByRole('rowheader', { name: 'Total' })).toBeVisible({ timeout: 20_000 });
  await expect(table.getByRole('columnheader', { name: 'Collection rate' })).toBeVisible();
  await page.getByLabel('Show').selectOption('fee-item');
  await expect(table.getByRole('columnheader', { name: 'Fee item' })).toBeVisible();
  await noAxeViolations(page);
  await targetsAreBigEnough(page);
  await shot(page, 'report-term-fees-1366');

  // Print: the paper names the report and what it shows.
  await stubPrinter(page);
  await page.getByRole('button', { name: 'Print' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { printed: string[] }).printed[0] ?? ''))
    .toContain('By fee item');

  // Excel: money opens as numbers, with a totals row.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Excel' }).click();
  const file = await (await download).path();
  const [sheet] = await readXlsxFile(await readFile(file));
  const rows = sheet!.data;
  expect(rows[0]![0]).toBe('Term fees');
  const header = rows.findIndex((row) => row[0] === 'Fee item');
  expect(rows[header]).toEqual([
    'Fee item',
    'Expected',
    'Collected',
    'Outstanding',
    'Collection rate',
  ]);
  expect(typeof rows[header + 1]![1]).toBe('number');
  expect(rows.some((row) => row[0] === 'Total')).toBe(true);

  // CSV: the same layout as text, money exact to the kobo with no commas.
  const csvDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSV' }).click();
  const csv = await csvDownload;
  expect(csv.suggestedFilename()).toMatch(/^Term fees \d{4}-\d{2}-\d{2}\.csv$/);
  const csvLines = (await readFile(await csv.path(), 'utf8')).split('\r\n');
  expect(csvLines[0]).toBe(`${String.fromCharCode(0xfeff)}Term fees`);
  const csvHeader = csvLines.indexOf('Fee item,Expected,Collected,Outstanding,Collection rate');
  expect(csvHeader).toBeGreaterThan(0);
  expect(csvLines[csvHeader + 1]).toMatch(/^[^,]+,-?\d+\.\d{2},/);
  expect(csvLines.some((line) => line.startsWith('Total,'))).toBe(true);

  // Rule 13: the print and the export go up to be logged.
  await expect
    .poll(async () =>
      localRows<{ report: string; kind: string; status: string }>(
        page,
        `SELECT json_extract(payload, '$.report') AS report, json_extract(payload, '$.kind') AS kind,
                status
           FROM _queue WHERE action = 'export.record' ORDER BY seq`,
      ),
    )
    .toEqual([
      { report: 'term-fees', kind: 'print', status: 'accepted' },
      { report: 'term-fees', kind: 'excel', status: 'accepted' },
      { report: 'term-fees', kind: 'csv', status: 'accepted' },
    ]);
  await page.context().close();
});

test('an accountant sees every report but Bank and cash and the audit log', async ({ browser }) => {
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await page.goto('/reports');
  await expect(page.getByRole('link', { name: /^Daily collections/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Bank and cash/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^Audit log/ })).toHaveCount(0);
  await page.goto('/reports/bank-cash');
  await expect(page.getByText('Only Admins and the Proprietor open this report.')).toBeVisible();

  await page.goto('/reports/daily-collections');
  await expect(page.getByRole('heading', { name: 'By accountant', level: 2 })).toBeVisible({
    timeout: 20_000,
  });
  // On a day with no payments it says so, rather than showing an empty table.
  await expect(
    page.getByRole('region', { name: 'By accountant' }).or(page.getByText(/^No payments recorded/)),
  ).toBeVisible();

  // CLAUDE.md rule 11: with the server out of reach, the office PC still works its reports out
  // from its own copy. (The app's own files come from the service worker on a real PC; the
  // test server has none, so only the API is cut, as the other offline tests do.)
  await page.route('**/api/**', (route) => route.abort('internetdisconnected'));
  await page.getByRole('link', { name: 'Reports', exact: true }).first().click();
  await page.getByRole('link', { name: /^Term fees/ }).click();
  await expect(
    page.getByRole('region', { name: 'Term fees' }).getByRole('rowheader', { name: 'Total' }),
  ).toBeVisible({ timeout: 20_000 });
  await page.context().close();
});

test('the Proprietor opens a report on his phone and saves it as a PDF', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  await page.goto('/');
  await signInWithScreen(page, f.proprietor);
  await expect(page).toHaveURL(/\/overview$/);
  await page.getByRole('link', { name: 'Reports' }).click();
  await expect(page.getByRole('link', { name: /^Bank and cash/ })).toBeVisible();
  await page.getByRole('link', { name: /^Income and expenditure/ }).click();
  await expect(page.getByRole('region', { name: 'Income' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/^Worked out on this PC/)).toHaveCount(0);
  await fitsWidth(page);
  await noAxeViolations(page);
  await shot(page, 'report-income-390');

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /PDF/ }).click();
  const pdf = await (await download).path();
  expect((await readFile(pdf)).subarray(0, 4).toString()).toBe('%PDF');
  await context.close();
});
