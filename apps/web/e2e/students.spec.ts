import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { fixtures } from './office-pc.js';
import { accountantAtPc, fitsWidth, localRows, shot, targetsAreBigEnough } from './ui.js';

// Build step 07: Students (A1), the student's account (A2), Record payment (A3), and the Add
// student and Edit details forms, on a real office PC copy against the test API.

const f = fixtures();
let counter = 0;
const ref = () => `E2E-S-${Date.now()}-${(counter += 1)}`;

interface Student {
  id: string;
  admission_no: string;
  first_name: string;
  last_name: string;
  balance: string;
}

/** The printer is stubbed: the test records what would have gone to paper. */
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

async function readyPc(page: Page) {
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });
}

async function student(page: Page, id: string): Promise<Student> {
  const [row] = await localRows<Student>(
    page,
    `SELECT id, admission_no, first_name, last_name, CAST(balance_kobo AS TEXT) AS balance
       FROM students WHERE id = ?`,
    [id],
  );
  return row!;
}

async function openPayPanel(page: Page, id: string) {
  await page.goto(`/students/${id}/pay`);
  await expect(page.getByRole('dialog', { name: /^Record payment for/ })).toBeVisible();
}

test('the whole payment, keyboard only, from search to receipt, in under 30 seconds', async ({
  browser,
}) => {
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await stubPrinter(page);
  await readyPc(page);
  const who = await student(page, f.students[4]!);
  const reference = ref();
  await expect(page.getByRole('heading', { name: 'Students', level: 1 })).toBeVisible();

  const started = Date.now();
  await page.keyboard.press('/');
  await page.keyboard.type(who.admission_no, { delay: 20 });
  // On Home the results fill the page; the first one is chosen.
  await expect(page.getByRole('option', { selected: true })).toContainText(who.admission_no);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toContainText(who.last_name);
  await expect(page.getByRole('button', { name: 'Record payment' })).toBeFocused();
  await page.keyboard.press('Enter');

  const panel = page.getByRole('dialog', { name: /^Record payment for/ });
  const amount = panel.getByLabel('Amount');
  await expect(amount).toBeFocused();
  // Pre-filled with what the student owes.
  expect(BigInt((await amount.inputValue()).replace(/,/g, '').split('.')[0]!) * 100n).toBe(
    BigInt(who.balance) - (BigInt(who.balance) % 100n),
  );
  await page.keyboard.type('5000', { delay: 20 });
  // Tab on to Reference: past Method, Paid into and Date paid (a date box has stops inside).
  const referenceBox = panel.getByLabel('Reference');
  const focused = () => referenceBox.evaluate((box) => box === document.activeElement);
  for (let i = 0; i < 8 && !(await focused()); i += 1) await page.keyboard.press('Tab');
  await expect(referenceBox).toBeFocused();
  await page.keyboard.type(reference, { delay: 10 });
  await page.keyboard.press('Enter');

  const saved = page.getByRole('dialog', { name: 'Payment saved' });
  await expect(saved).toContainText(/Receipt P-\d{6}/);
  const receiptNo = (await saved.getByRole('status').textContent())!.match(/P-\d{6}/)![0];
  // Print receipt has the cursor: Enter prints.
  await expect(saved.getByRole('button', { name: 'Print receipt' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { printed: string[] }).printed))
    .toEqual([expect.stringContaining(receiptNo)]);
  // Escape is Done: back to search, the box empty and ready.
  await page.keyboard.press('Escape');
  const search = page.getByRole('combobox', { name: /Search students/ });
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  const seconds = (Date.now() - started) / 1000;
  expect(seconds, 'the keyboard flow took too long').toBeLessThan(30);
  await expect(page.getByText(`Payment saved. Receipt ${receiptNo}.`)).toBeVisible();

  const [row] = await localRows<{ amount: string; receipt_no: string; method: string }>(
    page,
    `SELECT CAST(amount_kobo AS TEXT) AS amount, receipt_no, method FROM payments WHERE reference = ?`,
    [reference],
  );
  expect(row).toEqual({ amount: '500000', receipt_no: receiptNo, method: 'bank_transfer' });
  // Home's Today line counts it.
  await expect(page.getByText(/^Today: \d+ payments? · ₦/)).toBeVisible();
  // Screens for the design review (REVIEW_SHOTS), outside the timed part.
  await page.keyboard.type(who.last_name.slice(0, 3));
  await expect(page.getByRole('option').first()).toBeVisible();
  await shot(page, 'students-home-results');
  await page.goto(`/students/${who.id}`);
  await expect(page.getByRole('region', { name: 'History' })).toBeVisible();
  await targetsAreBigEnough(page);
  await fitsWidth(page);
  await shot(page, 'student-account');
  await page.context().close();
});

test('a reference used before is warned about, and needs a reason to save', async ({ browser }) => {
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);
  const reference = ref();
  await openPayPanel(page, f.students[5]!);
  let panel = page.getByRole('dialog', { name: /^Record payment for/ });
  await panel.getByLabel('Amount').fill('1,000');
  await panel.getByLabel('Reference').fill(reference);
  await panel.getByRole('button', { name: 'Save payment' }).click();
  const first = page.getByRole('dialog', { name: 'Payment saved' });
  const firstReceipt = (await first.getByRole('status').textContent())!.match(/P-\d{6}/)![0];
  // Save as PDF: one click, one file, named for the receipt. (Offline, the installed app's
  // service worker serves the font file; Vite's dev server here cannot.)
  const download = page.waitForEvent('download');
  await first.getByRole('button', { name: 'Save as PDF' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`Receipt ${firstReceipt}.pdf`);
  expect(
    readFileSync(await file.path())
      .subarray(0, 5)
      .toString(),
  ).toBe('%PDF-');
  await first.getByRole('button', { name: 'Done' }).click();

  await openPayPanel(page, f.students[5]!);
  panel = page.getByRole('dialog', { name: /^Record payment for/ });
  await panel.getByLabel('Amount').fill('1,000');
  // Spaces and capitals do not make it a different reference (rules §6).
  await panel.getByLabel('Reference').fill(` ${reference.toLowerCase()} `);
  const warning = panel.getByRole('alert', { name: 'Reference used before' });
  await expect(warning).toContainText(firstReceipt);
  await panel.getByRole('button', { name: 'Save payment' }).click();
  await expect(panel.getByText(/This reference was used before/)).toBeVisible();
  await shot(page, 'payment-duplicate-warning');
  await warning.getByLabel('It’s a different payment').check();
  await panel.getByRole('button', { name: 'Save payment' }).click();
  await expect(panel.getByText('Say why this is a different payment.')).toBeVisible();
  await panel.getByLabel('Why it is a different payment').fill('Two children, two transfers');
  await panel.getByLabel('Why it is a different payment').press('Enter');
  await expect(page.getByRole('dialog', { name: 'Payment saved' })).toBeVisible();

  const rows = await localRows<{ reason: string | null }>(
    page,
    `SELECT duplicate_override_reason AS reason FROM payments
      WHERE lower(trim(reference)) = lower(?) ORDER BY created_at`,
    [reference],
  );
  expect(rows.map((r) => r.reason)).toEqual([null, 'Two children, two transfers']);
  await page.context().close();
});

test('a transfer from a bank SMS with no reference saves; the same again is a likely repeat', async ({
  browser,
}) => {
  // Rules §6, no reference: the same student, account, amount and day needs a reason.
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);
  const who = f.students[5]!;
  await openPayPanel(page, who);
  let panel = page.getByRole('dialog', { name: /^Record payment for/ });
  await expect(panel.getByLabel('Reference (optional)')).toHaveValue('');
  await panel.getByLabel('Amount').fill('1,111');
  await panel.getByRole('button', { name: 'Save payment' }).click();
  const first = page.getByRole('dialog', { name: 'Payment saved' });
  const firstReceipt = (await first.getByRole('status').textContent())!.match(/P-\d{6}/)![0];
  await first.getByRole('button', { name: 'Done' }).click();

  await openPayPanel(page, who);
  panel = page.getByRole('dialog', { name: /^Record payment for/ });
  await panel.getByLabel('Amount').fill('1,111');
  const warning = panel.getByRole('alert', { name: 'Possible repeat' });
  await expect(warning).toContainText(firstReceipt);
  await panel.getByRole('button', { name: 'Save payment' }).click();
  await expect(panel.getByText(/This looks like a payment already recorded/)).toBeVisible();
  await shot(page, 'payment-likely-repeat');
  // With a reference from the alert it is an ordinary payment, so the warning goes.
  await panel.getByLabel('Reference (optional)').fill(ref());
  await expect(warning).toBeHidden();
  await panel.getByLabel('Reference (optional)').fill('');
  await expect(warning).toBeVisible();
  await warning.getByLabel('It’s a different payment').check();
  await panel.getByLabel('Why it is a different payment').fill('Two transfers, two SMS alerts');
  await panel.getByLabel('Why it is a different payment').press('Enter');
  await expect(page.getByRole('dialog', { name: 'Payment saved' })).toBeVisible();

  const rows = await localRows<{ reason: string | null }>(
    page,
    `SELECT duplicate_override_reason AS reason FROM payments
      WHERE student_id = ? AND CAST(amount_kobo AS TEXT) = '111100' ORDER BY created_at`,
    [who],
  );
  expect(rows.map((r) => r.reason)).toEqual([null, 'Two transfers, two SMS alerts']);
  await page.context().close();
});

test('an amount above the balance says how much will be kept as credit', async ({ browser }) => {
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);
  const who = await student(page, f.students[6]!);
  await openPayPanel(page, who.id);
  const panel = page.getByRole('dialog', { name: /^Record payment for/ });
  const owed = BigInt(who.balance);
  expect(owed).toBeGreaterThan(0n);
  const naira = (owed + 500_000n) / 100n; // ₦5,000 more than owed, kobo dropped
  await panel.getByLabel('Amount').fill(String(naira));
  const extra = naira * 100n - owed;
  const words = `₦${(extra / 100n).toLocaleString('en-GB')}${extra % 100n === 0n ? '' : `.${String(extra % 100n).padStart(2, '0')}`} will be kept as credit.`;
  await expect(panel.getByRole('status')).toHaveText(new RegExp(words.replace(/[.$]/g, '\\$&')));
  await targetsAreBigEnough(page);
  await shot(page, 'payment-credit-message');
  await page.context().close();
});

test('offline, a payment saves on the PC with its receipt number, and syncs later', async ({
  browser,
}) => {
  const page = await accountantAtPc(browser, f.pcs.Q.token, f.bola);
  await readyPc(page);
  const reference = ref();
  await page.goto(`/students/${f.students[7]}`);
  await expect(page.getByRole('button', { name: 'Record payment' })).toBeVisible();
  // Offline from here: no page loads, only the app, as on an office PC with the cable out.
  await page.context().setOffline(true);
  await page.getByRole('button', { name: 'Record payment' }).click();
  const panel = page.getByRole('dialog', { name: /^Record payment for/ });
  await panel.getByLabel('Amount').fill('2,500');
  await panel.getByLabel('Reference').fill(reference);
  await panel.getByLabel('Reference').press('Enter');
  const saved = page.getByRole('dialog', { name: 'Payment saved' });
  await expect(saved).toContainText(/Receipt Q-\d{6}/);
  await saved.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('link', { name: /^Offline/ })).toContainText('1 waiting');

  await page.context().setOffline(false);
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });
  const [row] = await localRows<{ n: number }>(
    page,
    `SELECT count(*) AS n FROM _queue WHERE status = 'waiting'`,
  );
  expect(row!.n).toBe(0);
  await page.context().close();
});

test('adds a student with messages that say how to fix each field, then edits them', async ({
  browser,
}) => {
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);
  await page.getByRole('link', { name: 'Add student' }).click();
  await expect(page.getByRole('heading', { name: 'Add student', level: 1 })).toBeVisible();
  const admission = page.getByRole('textbox', { name: 'Admission number' });
  // Empty until the class is chosen: the class's school picks DHS or DHC (John, 7 Dec 2026).
  await expect(admission).toHaveValue('');
  await page.getByRole('button', { name: 'Add student' }).click();
  await expect(page.getByText('Enter the first name.')).toBeVisible();
  await expect(page.getByText('Enter the surname.')).toBeVisible();
  await expect(page.getByText('Choose the class.')).toBeVisible();
  await expect(page.getByText('Enter an 11-digit phone number, like 0803 000 0000.')).toBeVisible();
  // The cursor goes to the first field to fix.
  await expect(page.getByLabel('First name')).toBeFocused();
  await fitsWidth(page);
  await shot(page, 'add-student-errors');

  const surname = `Testa${Date.now() % 100000}`;
  await page.getByLabel('First name').fill('Ifeoma');
  await page.getByLabel('Surname').fill(surname);
  await page.getByLabel('Class', { exact: true }).selectOption({ index: 1 });
  await expect(admission).toHaveValue(/^DH[SC]\/\d{4}\/\d{4,}$/);
  await page.getByLabel('Full name').fill('Chika Testa');
  await page.getByLabel('Phone').fill('+2348031234567');
  await page.getByLabel('Phone').press('Enter');
  await expect(page.getByRole('heading', { name: `Ifeoma ${surname}`, level: 1 })).toBeVisible();
  await expect(page.getByText('0803 123 4567')).toBeVisible();
  await expect(page.getByText('Paid', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('button', { name: /Request refund\s*Coming soon/ })).toBeDisabled();
  await page.getByRole('link', { name: 'Edit details' }).click();
  await page.getByLabel('Phone').fill('0805 555 1234');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Changes saved.')).toBeVisible();
  await expect(page.getByText('0805 555 1234')).toBeVisible();

  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });
  const queued = await localRows<{ action: string; status: string }>(
    page,
    `SELECT action, status FROM _queue WHERE action IN ('student.add', 'student.edit')
      AND json_extract(payload, '$.studentId') IN (SELECT id FROM students WHERE last_name = ?)
      ORDER BY seq`,
    [surname],
  );
  expect(queued).toEqual([
    { action: 'student.add', status: 'accepted' },
    { action: 'student.edit', status: 'accepted' },
  ]);
  await page.context().close();
});

test('adds students from a sheet: problems first, then everyone at once (docs/04 A1)', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);
  await page.getByRole('link', { name: 'Add from a sheet' }).click();
  await expect(
    page.getByRole('heading', { name: 'Add students from a sheet', level: 1 }),
  ).toBeVisible();

  // Both templates download; the Excel one read back empty says so.
  const csvDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download the template (CSV)' }).click();
  expect((await csvDownload).suggestedFilename()).toBe('Students to add.csv');
  const excelDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download the template (Excel)' }).click();
  const excel = await excelDownload;
  expect(excel.suggestedFilename()).toBe('Students to add.xlsx');
  await page.getByLabel('Sheet file').setInputFiles({
    name: excel.suggestedFilename(),
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: readFileSync((await excel.path())!),
  });
  await expect(page.getByText('The sheet has no students in it.')).toBeVisible();

  const surname = `Sheeta${Date.now() % 100000}`;
  const sheet = (rows: string[][]) => ({
    name: 'new students.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      [
        'Surname,First name,Gender,Class,Parent or guardian,Parent phone',
        ...rows.map((row) => row.join(',')),
      ].join('\r\n'),
    ),
  });

  // A row with a problem: nobody is added, and each problem says its row.
  await page.getByLabel('Sheet file').setInputFiles(
    sheet([
      [surname, 'Musa', 'M', 'JS 1', 'Aisha Sheeta', '08031112222'],
      [surname, 'Ifeoma', 'F', 'JSS 2', 'Peter Sheeta', '123'],
    ]),
  );
  await expect(
    page.getByRole('heading', { name: '2 problems to fix in new students.csv' }),
  ).toBeVisible();
  await expect(
    page.getByRole('row', { name: /^2 Class "JS 1" is not a class in use/ }),
  ).toBeVisible();
  await expect(
    page.getByRole('row', { name: '3 Enter an 11-digit phone number, like 0803 000 0000.' }),
  ).toBeVisible();
  await fitsWidth(page);
  await targetsAreBigEnough(page);
  await shot(page, 'students-from-sheet-problems');

  // Fixed: both are ready, with numbers the app chose for each school.
  await page.getByLabel('Sheet file').setInputFiles(
    sheet([
      [surname, 'Musa', 'M', 'JSS 1', 'Aisha Sheeta', '08031112222'],
      [surname, 'Ifeoma', 'F', 'Grade 2', 'Peter Sheeta', '08032223333'],
    ]),
  );
  await expect(page.getByRole('heading', { name: '2 students ready to add' })).toBeVisible();
  await expect(
    page.getByRole('row', { name: /^2 Musa .* JSS 1 DHC\/\d{4}\/\d{4,} New/ }),
  ).toBeVisible();
  await expect(
    page.getByRole('row', { name: /^3 Ifeoma .* Grade 2 DHS\/\d{4}\/\d{4,} New/ }),
  ).toBeVisible();
  await fitsWidth(page);
  await shot(page, 'students-from-sheet-ready');
  await page.getByRole('button', { name: 'Add 2 students' }).click();
  await expect(page.getByText('2 students added.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Students', level: 1 })).toBeVisible();

  // Each went up as its own Add student, and the server took both. The top bar can still say
  // "Synced" from before the save while the sync it started is on its way, so wait on the
  // PC's own queue instead.
  const queued = () =>
    localRows<{ action: string; status: string }>(
      page,
      `SELECT action, status FROM _queue WHERE action = 'student.add'
        AND json_extract(payload, '$.studentId') IN (SELECT id FROM students WHERE last_name = ?)
        ORDER BY seq`,
      [surname],
    );
  await expect.poll(queued, { timeout: 30_000 }).toEqual([
    { action: 'student.add', status: 'accepted' },
    { action: 'student.add', status: 'accepted' },
  ]);
  await page.context().close();
});

test('parent details from a sheet: the list, the problems, then all at once (docs/04 A1)', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  // Three JSS 2 students in the seed have no parent, as imported students come (John, 2 Jan 2027).
  const page = await accountantAtPc(browser, f.pcs.P.token, f.ada);
  await readyPc(page);
  await expect(page.getByText(/^3 students have no parent details yet\./)).toBeVisible();
  await page.getByRole('link', { name: 'Fill them in from a sheet' }).click();
  await expect(page.getByRole('heading', { name: 'Parent details', level: 1 })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: '3 students have no parent details yet' }),
  ).toBeVisible();
  await expect(page.getByRole('row', { name: /^JSS 2\S* 3 of \d+$/ })).toBeVisible();
  await fitsWidth(page);
  await targetsAreBigEnough(page);
  await shot(page, 'parent-details');

  // The list for JSS 2: each student with empty parent columns.
  await page.getByRole('combobox', { name: 'Class' }).selectOption({ index: 1 });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download the list (CSV)' }).click();
  const listed = await download;
  expect(listed.suggestedFilename()).toMatch(/^Parent details, JSS 2.*\.csv$/);
  const lines = readFileSync((await listed.path())!, 'utf8')
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/);
  expect(lines[0]).toBe(
    'Admission number,Student,Class,Parent or guardian,Relationship,Parent phone',
  );
  expect(lines).toHaveLength(1 + 3);
  const numbers = lines.slice(1).map((line) => line.split(',')[0] as string);
  const sheet = (rows: [string, string, string, string][]) => ({
    name: 'parents JSS 2.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      [
        'Admission number,Parent or guardian,Relationship,Parent phone',
        ...rows.map((row) => row.join(',')),
      ].join('\r\n'),
    ),
  });

  // A wrong phone: nothing is saved, and the row says why.
  await page.getByLabel('Sheet file').setInputFiles(
    sheet([
      [numbers[0]!, 'Mrs Kemi Sheet', 'Mother', '0803 111'],
      [numbers[1]!, 'Mr Obi Sheet', 'Father', '08032223333'],
      [numbers[2]!, '', '', ''],
    ]),
  );
  await expect(
    page.getByRole('heading', { name: '1 problem to fix in parents JSS 2.csv' }),
  ).toBeVisible();
  await expect(
    page.getByRole('row', { name: /^2 .*: Enter an 11-digit phone number/ }),
  ).toBeVisible();

  // Fixed: two are saved, the empty row is left for later.
  await page.getByLabel('Sheet file').setInputFiles(
    sheet([
      [numbers[0]!, 'Mrs Kemi Sheet', 'Mother', '8031112222'],
      [numbers[1]!, 'Mr Obi Sheet', 'Father', '08032223333'],
      [numbers[2]!, '', '', ''],
    ]),
  );
  await expect(
    page.getByRole('heading', { name: 'Parent details ready for 2 students' }),
  ).toBeVisible();
  await expect(
    page.getByRole('row', { name: /Mrs Kemi Sheet Mother 0803 111 2222$/ }),
  ).toBeVisible();
  await fitsWidth(page);
  await shot(page, 'parent-details-ready');
  await page.getByRole('button', { name: 'Save parent details for 2 students' }).click();
  await expect(page.getByText('Parent details saved for 2 students.')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: '1 student has no parent details yet' }),
  ).toBeVisible();

  // Each went up as an Edit details, and the server took both.
  const queued = () =>
    localRows<{ status: string }>(
      page,
      `SELECT status FROM _queue WHERE action = 'student.edit'
        AND json_extract(payload, '$.changes.guardianName') IN ('Mrs Kemi Sheet', 'Mr Obi Sheet')
        ORDER BY seq`,
    );
  await expect
    .poll(queued, { timeout: 30_000 })
    .toEqual([{ status: 'accepted' }, { status: 'accepted' }]);

  // The one left: their page says so, with a way to add them.
  const [left] = await localRows<{ id: string }>(
    page,
    `SELECT id FROM students WHERE admission_no = ?`,
    [numbers[2]!],
  );
  await page.goto(`/students/${left!.id}`);
  await expect(page.getByText('No parent details yet')).toBeVisible();
  await page.getByRole('link', { name: 'Add parent details' }).click();
  await expect(
    page.getByRole('group', { name: 'Parent or guardian' }).getByLabel('Full name'),
  ).toBeVisible();
  await page.context().close();
});
