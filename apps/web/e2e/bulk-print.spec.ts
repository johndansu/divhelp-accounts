import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { fixtures } from './office-pc.js';
import { accountantAtPc, fitsWidth, localRows, shot, targetsAreBigEnough } from './ui.js';

// The breakdown for parents who owe, and printing many at once (John, 6 Dec 2026):
// breakdowns from Debtors, a class and the student account; bills for every class; and the
// receipts recorded on a day. Everything reads this PC's copy.

const f = fixtures();

interface Printed {
  /** Each sheet's name, as its aria-label gives it, in print order. */
  readonly sheets: string[];
  readonly text: string;
}

/**
 * The printer records what reached it, sheet by sheet, instead of opening a dialog. With
 * `keep`, the papers stay ready to print until the test lets them go (see printedPages).
 */
async function stubPrinter(page: Page, keep = false) {
  await page.evaluate((keep) => {
    const record = window as unknown as { printed: Printed[] };
    record.printed = [];
    window.print = () => {
      const area = document.querySelector('.print-area');
      record.printed.push({
        sheets: [...(area?.querySelectorAll('.sheet') ?? [])].map(
          (sheet) => sheet.getAttribute('aria-label') ?? '',
        ),
        text: area?.textContent ?? '',
      });
      if (!keep) window.dispatchEvent(new Event('afterprint'));
    };
  }, keep);
}

/** The pages a real printer would use: Chromium's own print, A4 with print.css margins. */
async function printedPages(page: Page): Promise<number> {
  const pdf = await page.pdf({ preferCSSPageSize: true });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  return (await PDFDocument.load(pdf)).getPageCount();
}

/** The next print job: printing waits for the sheets to be read and the fonts to load. */
async function nextPrint(page: Page, before: number): Promise<Printed> {
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { printed: Printed[] }).printed.length), {
      timeout: 60_000,
    })
    .toBe(before + 1);
  return page.evaluate(
    (index) => (window as unknown as { printed: Printed[] }).printed[index]!,
    before,
  );
}

async function readyPc(page: Page) {
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });
}

test('breakdowns for parents: from Debtors, a class, and the student account', async ({
  browser,
}) => {
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);

  // Debtors: one page per debtor shown, in the order shown.
  await page.goto('/debtors?min=100000');
  const table = page.getByRole('table');
  await expect(table.getByRole('row').nth(1)).toBeVisible();
  await stubPrinter(page);
  const names = await table.getByRole('row').locator('.name-cell > a').allTextContents();
  const firstOwed = await table.getByRole('row').nth(1).getByRole('cell').nth(2).textContent();
  await fitsWidth(page);
  await targetsAreBigEnough(page);
  await page.getByRole('button', { name: 'Print breakdowns' }).click();
  const fromDebtors = await nextPrint(page, 0);
  expect(fromDebtors.sheets).toEqual(names.map((name) => `Breakdown for ${name}`));
  // The first page's total is that debtor's amount owed.
  expect(fromDebtors.text).toContain('Breakdown of fees owed');
  expect(fromDebtors.text).toContain(`Total owed${firstOwed}`);
  await shot(page, 'debtors-breakdowns');

  // A class: one page for each student in it who owes.
  const [klass] = await localRows<{ id: string }>(
    page,
    `SELECT id FROM classes WHERE name = 'JSS 1' AND is_active = 1 LIMIT 1`,
  );
  const [owing] = await localRows<{ n: number }>(
    page,
    `SELECT count(DISTINCT s.id) AS n FROM students s
       LEFT JOIN bills b ON b.student_id = s.id
                        AND b.term_id = (SELECT id FROM terms WHERE status = 'open')
      WHERE ((s.class_id = ? AND s.status = 'active') OR b.class_id = ?) AND s.balance_kobo > 0`,
    [klass!.id, klass!.id],
  );
  await page.goto(`/classes/${klass!.id}`);
  await expect(page.getByRole('heading', { name: 'JSS 1', level: 1 })).toBeVisible();
  await stubPrinter(page);
  await targetsAreBigEnough(page);
  await page.getByRole('button', { name: 'Print breakdowns' }).click();
  const fromClass = await nextPrint(page, 0);
  expect(fromClass.sheets).toHaveLength(Number(owing!.n));
  expect(fromClass.sheets.every((sheet) => sheet.startsWith('Breakdown for '))).toBe(true);

  // The student account: one page, for that student.
  await page.goto('/debtors?min=100000');
  await page.getByRole('table').getByRole('link').first().click();
  await expect(page.getByRole('button', { name: 'Record payment' })).toBeVisible();
  await stubPrinter(page);
  await page.getByRole('button', { name: 'Print breakdown', exact: true }).click();
  const fromAccount = await nextPrint(page, 0);
  expect(fromAccount.sheets).toEqual([`Breakdown for ${names[0]}`]);
  expect(fromAccount.text).not.toContain('school office');
  await page.context().close();
});

test('bills for every class, and the receipts recorded on a day', async ({ browser }) => {
  // Every class's bills, then a day's receipts printed for real to count the pages.
  test.setTimeout(120_000);
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);

  // Every class's bills, one each, even for a student who changed class.
  const [billed] = await localRows<{ n: number }>(
    page,
    `SELECT count(DISTINCT s.id) AS n FROM students s
       JOIN bills b ON b.student_id = s.id
                   AND b.term_id = (SELECT id FROM terms WHERE status = 'open')
       JOIN classes c ON c.is_active = 1
                     AND ((s.class_id = c.id AND s.status = 'active') OR b.class_id = c.id)`,
  );
  await page.getByRole('link', { name: 'Students' }).click();
  await stubPrinter(page);
  await page.getByRole('button', { name: 'Print bills for every class' }).click();
  const bills = await nextPrint(page, 0);
  expect(bills.sheets).toHaveLength(Number(billed!.n));
  expect(bills.sheets.every((sheet) => sheet.startsWith('Bill for '))).toBe(true);

  // Receipts for a day: the day on this PC's clock, as the office would say it.
  const created = await localRows<{ created_at: string }>(page, `SELECT created_at FROM payments`);
  const byDay = await page.evaluate(
    (stamps) => {
      const counts: Record<string, number> = {};
      for (const stamp of stamps) {
        const when = new Date(stamp.replace(' ', 'T').replace(/\+00$/, 'Z'));
        const pad = (n: number) => String(n).padStart(2, '0');
        const day = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`;
        counts[day] = (counts[day] ?? 0) + 1;
      }
      return counts;
    },
    created.map((row) => row.created_at),
  );
  const [day, count] = Object.entries(byDay).sort((a, b) => b[1] - a[1])[0]!;

  await page.getByRole('link', { name: 'Money' }).click();
  await stubPrinter(page, true);
  await page.getByRole('button', { name: 'Print receipts for a day' }).click();
  const dialog = page.getByRole('dialog', { name: 'Print receipts for a day' });
  await dialog.getByLabel('Day recorded').fill('2020-01-01');
  await dialog.getByLabel('Day recorded').press('Enter');
  await expect(dialog.getByText('No receipts were recorded on 1 Jan 2020.')).toBeVisible();
  await shot(page, 'print-receipts-day');
  await dialog.getByLabel('Day recorded').fill(day);
  await dialog.getByLabel('Day recorded').press('Enter');
  const receipts = await nextPrint(page, 0);
  expect(receipts.sheets).toHaveLength(count);
  const numbers = receipts.sheets.map((sheet) => sheet.replace('Receipt ', ''));
  expect(numbers).toEqual([...numbers].sort());
  // Each receipt, with its lines paid towards and the amount in words, fits one A4 page.
  expect(await printedPages(page)).toBe(count);
  await expect(dialog).toBeHidden();
  await page.context().close();
});

test('a receipt that paid several items prints on one A4 page', async ({ browser }) => {
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);
  // A Grade 3 payment that paid four items: with the amount in words and the lines paid
  // towards, its last line once fell onto a second sheet (docs/10).
  const [payer] = await localRows<{ id: string }>(
    page,
    `SELECT p.student_id AS id FROM payments p JOIN students s ON s.id = p.student_id
      JOIN classes c ON c.id = s.class_id WHERE c.name = 'Grade 3'
      ORDER BY p.amount_kobo % 100 DESC, p.posted_on DESC LIMIT 1`,
  );
  await page.goto(`/students/${payer!.id}`);
  await page
    .getByRole('button', { name: /^Receipt .*: print or save$/ })
    .first()
    .click();
  const receipt = page.getByRole('dialog', { name: 'Receipt' });
  await stubPrinter(page, true);
  await receipt.getByRole('button', { name: 'Print receipt' }).click();
  const printed = await nextPrint(page, 0);
  expect(printed.text).toContain('Paid towards');
  expect(await printedPages(page)).toBe(1);
  await page.context().close();
});
