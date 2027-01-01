import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import readXlsxFile from 'read-excel-file/node';
import { fixtures } from './office-pc.js';
import {
  animationsDone,
  fitsWidth,
  openDevice,
  shot,
  signInWithScreen,
  targetsAreBigEnough,
} from './ui.js';

// Export all records (docs/14 §2, docs/04 A11 and B3): Admin from Setup, the Proprietor from
// Reports. The server sends the records; the browser writes the Excel file or the CSV zip.

const f = fixtures();
test.use({ actionTimeout: 15_000 });

async function noAxeViolations(page: Page) {
  await animationsDone(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
}

test('an Admin exports every record to Excel and to CSV, and is told when there is no internet', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const office = await openDevice(browser, { token: f.pcs.Q.token });
  await signInWithScreen(office, f.admin);
  await expect(office.getByRole('link', { name: 'Setup' })).toBeVisible({ timeout: 30_000 });
  await office.getByRole('link', { name: 'Setup' }).click();
  await office.getByRole('link', { name: 'Export all records' }).click();
  await expect(office.getByRole('heading', { name: 'Export all records', level: 1 })).toBeVisible();
  await expect(office.getByText(/Nigeria Data Protection Act 2023/)).toBeVisible();
  await noAxeViolations(office);
  await targetsAreBigEnough(office);
  await shot(office, 'export-records');

  const download = office.waitForEvent('download');
  await office.getByRole('button', { name: 'Export to Excel' }).click();
  const excel = await download;
  expect(excel.suggestedFilename()).toMatch(/^All records \d{4}-\d{2}-\d{2}\.xlsx$/);
  const sheets = await readXlsxFile(await readFile(await excel.path()));
  expect(sheets[0]!.sheet).toBe('Read me');
  const names = sheets.map((sheet) => sheet.sheet);
  for (const name of [
    'Students',
    'Account entries',
    'Payments',
    'Cash book',
    'Staff',
    'Audit log',
  ]) {
    expect(names).toContain(name);
  }
  const students = sheets.find((sheet) => sheet.sheet === 'Students')!.data;
  expect(students[0]!.slice(0, 3)).toEqual(['Admission number', 'Surname', 'First name']);
  expect(students.length).toBeGreaterThan(1);
  const owes = students[0]!.indexOf('Owes (minus: in credit) (₦)');
  expect(typeof students[1]![owes]).toBe('number');
  await expect(office.getByRole('status')).toContainText(/^Saved All records .+\.xlsx: \d+ sheets/);

  const zipped = office.waitForEvent('download');
  await office.getByRole('button', { name: 'Export as CSV files (zip)' }).click();
  const zip = await zipped;
  expect(zip.suggestedFilename()).toMatch(/^All records \d{4}-\d{2}-\d{2}\.zip$/);
  expect((await readFile(await zip.path())).subarray(0, 2).toString()).toBe('PK');

  await office.route('**/api/**', (route) => route.abort('internetdisconnected'));
  await office.getByRole('button', { name: 'Export to Excel' }).click();
  await expect(office.getByRole('alert')).toHaveText(/needs internet/);
  await office.context().close();
});

test('the Proprietor exports every record from Reports on his phone', async ({ browser }) => {
  test.setTimeout(120_000);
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
  await page.getByRole('link', { name: /^Export all records/ }).click();
  await expect(page.getByRole('heading', { name: 'Export all records', level: 1 })).toBeVisible();
  await fitsWidth(page);
  await noAxeViolations(page);
  await shot(page, 'export-records-390');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export to Excel' }).click();
  expect((await download).suggestedFilename()).toMatch(/^All records .+\.xlsx$/);
  await context.close();
});
