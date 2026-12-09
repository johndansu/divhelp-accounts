import { readFile } from 'node:fs/promises';
import { expect, test, type Browser, type Page } from '@playwright/test';
import readXlsxFile from 'read-excel-file/node';
import { fixtures } from './office-pc.js';
import {
  accountantAtPc,
  fitsWidth,
  localRows,
  openDevice,
  shot,
  signInWithScreen,
  targetsAreBigEnough,
} from './ui.js';

// Build step 10: Debtors (docs/04 A5) on an office PC, and a write-off request saved offline
// and decided by the Proprietor (rules §9; John, 5 Dec 2026).

const f = fixtures();

async function readyPc(page: Page) {
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });
}

/** "₦1,234,567.50" → 123456750n. */
const koboOf = (text: string): bigint => {
  const [whole = '0', part = ''] = text.replace(/[^\d.]/g, '').split('.');
  return BigInt(whole) * 100n + BigInt(part.padEnd(2, '0').slice(0, 2));
};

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

const totalOwed = (page: Page) =>
  page
    .getByRole('definition')
    .nth(1)
    .textContent()
    .then((text) => koboOf(text ?? ''));

test('the list: totals, filters kept in the address, sorting, print and Excel', async ({
  browser,
}) => {
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);
  await page.getByRole('link', { name: 'Debtors' }).click();
  await expect(page.getByRole('heading', { name: 'Debtors', level: 1 })).toBeVisible();

  // The total is the sum of the positive balances on this PC.
  const [sums] = await localRows<{ owing: number; total: string }>(
    page,
    `SELECT count(*) AS owing, CAST(sum(b) AS TEXT) AS total
       FROM (SELECT sum(amount_kobo) AS b FROM ledger_entries GROUP BY student_id) WHERE b > 0`,
  );
  await expect(page.getByRole('definition').first()).toHaveText(
    Number(sums!.owing).toLocaleString('en-NG'),
  );
  expect(await totalOwed(page)).toBe(BigInt(sums!.total));
  await fitsWidth(page);
  await targetsAreBigEnough(page);
  await shot(page, 'debtors');

  // Highest first, then a click on the column sorts it the other way.
  const owedColumn = page.getByRole('columnheader', { name: /Amount owed/ });
  await expect(owedColumn).toHaveAttribute('aria-sort', 'descending');
  await owedColumn.getByRole('button').click();
  await expect(owedColumn).toHaveAttribute('aria-sort', 'ascending');
  await expect(page).toHaveURL(/sort=owed-asc/);
  await owedColumn.getByRole('button').click();

  // Filters combine, show in the address, and survive a reload.
  await page.getByLabel('Class').selectOption({ label: 'JSS 1' });
  await page.getByLabel('Owes at least (₦)').fill('100000');
  await expect(page).toHaveURL(/class=.+&min=100000/);
  const rows = page.getByRole('table').getByRole('row');
  const [jss1] = await localRows<{ n: number }>(
    page,
    `SELECT count(*) AS n FROM students s JOIN classes c ON c.id = s.class_id
      WHERE c.name = 'JSS 1' AND s.balance_kobo >= 10000000`,
  );
  await expect(rows).toHaveCount(Number(jss1!.n) + 1);
  await page.reload();
  await expect(page.getByLabel('Class')).toHaveValue(/.+/);
  await expect(page.getByLabel('Owes at least (₦)')).toHaveValue('100000');
  await expect(rows).toHaveCount(Number(jss1!.n) + 1);

  // Print list: the paper says what it shows.
  await stubPrinter(page);
  await page.getByRole('button', { name: 'Print list' }).click();
  // Printing waits for the school's details, so the paper is checked once it has gone.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { printed: string[] }).printed[0] ?? ''))
    .toContain('JSS 1 · owes at least ₦100,000');

  // Export to Excel: the amounts open as numbers.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export to Excel' }).click();
  const file = await (await download).path();
  const [debtorsSheet] = await readXlsxFile(await readFile(file));
  expect(debtorsSheet!.sheet).toBe('Debtors');
  const sheet = debtorsSheet!.data;
  const header = sheet.findIndex((row) => row[0] === 'Student');
  expect(sheet[header]).toEqual([
    'Student',
    'Admission number',
    'Class',
    'Left school',
    'Amount owed (₦)',
    'Of which arrears (₦)',
    'Last payment',
    'Guardian phone',
  ]);
  const first = sheet[header + 1]!;
  expect(typeof first[4]).toBe('number');
  expect(typeof first[5]).toBe('number');
  expect(first[2]).toBe('JSS 1');
  expect(sheet).toHaveLength(header + 1 + Number(jss1!.n) + 1);

  // Export to CSV: the same rows, amounts as plain numbers.
  const csvDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export to CSV' }).click();
  const csvLines = (await readFile(await (await csvDownload).path(), 'utf8'))
    .split('\r\n')
    .filter((line) => line !== '');
  const csvHeader = csvLines.findIndex((line) => line.startsWith('Student,'));
  expect(csvLines[csvHeader + 1]).toMatch(/,JSS 1,[^,]*,\d+\.\d{2},\d+\.\d{2},/);
  expect(csvLines).toHaveLength(csvHeader + 1 + Number(jss1!.n) + 1);
  // Rule 13: the export goes up to be logged, with what the file showed.
  await expect
    .poll(async () =>
      localRows<{ status: string; shows: string; rows: number; kind: string }>(
        page,
        `SELECT status, json_extract(payload, '$.shows') AS shows,
                json_extract(payload, '$.rowCount') AS rows, json_extract(payload, '$.kind') AS kind
           FROM _queue WHERE action = 'export.record' ORDER BY seq`,
      ),
    )
    .toEqual(
      ['excel', 'csv'].map((kind) => ({
        status: 'accepted',
        shows: 'JSS 1 · owes at least ₦100,000',
        rows: Number(jss1!.n),
        kind,
      })),
    );

  // Opening a row goes to the student's account.
  await page.getByRole('table').getByRole('link').first().click();
  await expect(page.getByRole('button', { name: 'Record payment' })).toBeVisible();
  await page.context().close();
});

async function adminAtPc(browser: Browser): Promise<Page> {
  const page = await openDevice(browser, { token: f.pcs.Q.token });
  await signInWithScreen(page, f.admin);
  await expect(page.getByRole('link', { name: 'Setup' })).toBeVisible();
  await readyPc(page);
  return page;
}

test('a write-off for a debtor who left: asked offline, decided by the Proprietor', async ({
  browser,
}) => {
  const page = await adminAtPc(browser);
  // A debtor the other tests do not use.
  const [student] = await localRows<{ id: string; name: string; balance: string }>(
    page,
    `SELECT id, first_name || coalesce(' ' || nullif(middle_name, ''), '') || ' ' || last_name AS name, CAST(balance_kobo AS TEXT) AS balance
       FROM students WHERE status = 'active' AND balance_kobo > 500000 AND id NOT IN (${f.students
         .map(() => '?')
         .join(',')})
      ORDER BY balance_kobo LIMIT 1`,
    [...f.students],
  );
  const owed = BigInt(student!.balance);

  // An Admin withdraws the student; they show as "Left school".
  await page.goto(`/students/${student!.id}`);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Withdraw student' }).click();
  const withdraw = page.getByRole('dialog', { name: 'Withdraw student' });
  await withdraw.getByLabel('Reason').fill('Family moved to Abuja');
  await withdraw.getByRole('button', { name: 'Withdraw student' }).click();
  // Saved on the PC before moving on: "Synced" may still show from before the save, and
  // leaving the page too soon would drop it.
  await expect(page.getByText(`${student!.name} is marked Left school.`)).toBeVisible();
  await readyPc(page);

  await page.goto('/debtors?left=1');
  const row = page.getByRole('row').filter({ hasText: student!.name });
  await expect(row.getByText('Left school')).toBeVisible();

  // Offline: the request is saved on the PC.
  await page.context().setOffline(true);
  await row.getByRole('button', { name: /Request write-off/ }).click();
  const dialog = page.getByRole('dialog', { name: `Request write-off for ${student!.name}` });
  const amount = dialog.getByLabel('Amount to write off (₦)');
  expect(koboOf(await amount.inputValue())).toBe(owed);
  await amount.fill('1,000');
  await dialog.getByLabel('Reason').fill('Family moved to Abuja, agreed to pay the rest');
  await shot(page, 'debtors-write-off');
  await dialog.getByLabel('Reason').press('Enter');
  await expect(page.getByText(/is waiting for the Proprietor\./)).toBeVisible();
  await expect(row.getByText('Write-off waiting')).toBeVisible();
  await expect(page.getByRole('link', { name: /^Offline/ })).toContainText('1 waiting');

  await page.context().setOffline(false);
  await readyPc(page);
  const [queued] = await localRows<{ status: string; approval: string }>(
    page,
    `SELECT status, json_extract(payload, '$.approvalId') AS approval FROM _queue
      WHERE action = 'write_off.request' ORDER BY seq DESC LIMIT 1`,
  );
  expect(queued!.status).toBe('accepted');

  // The Proprietor approves from their phone; the PC then shows the smaller debt.
  const phone = await openDevice(browser, { size: 'phone' });
  const status = await phone.evaluate(
    async ({ person, approvalId }) => {
      const signIn = await fetch('/api/auth/sign-in', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: person.email, password: person.password }),
      });
      if (signIn.status !== 200) return signIn.status;
      return (
        await fetch(`/api/approvals/${approvalId}/approve`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
      ).status;
    },
    { person: f.proprietor, approvalId: queued!.approval },
  );
  expect(status).toBe(200);
  await phone.context().close();

  await page.goto('/sync');
  await page.getByRole('button', { name: 'Sync now' }).click();
  await readyPc(page);
  await page.goto('/debtors?left=1');
  await expect(row.getByText('Write-off waiting')).toHaveCount(0);
  const [after] = await localRows<{ balance: string }>(
    page,
    `SELECT CAST(sum(amount_kobo) AS TEXT) AS balance FROM ledger_entries WHERE student_id = ?`,
    [student!.id],
  );
  expect(BigInt(after!.balance)).toBe(owed - 100_000n);
  await page.context().close();
});
