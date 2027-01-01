import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { fixtures, OfficePc } from './office-pc.js';
import { localRows, openDevice, shot, signInWithScreen } from './ui.js';

// Build step 09: fee and discount setup, the bill on the account page, and Start new term.
// Starting a term closes the open one, so this file runs after the others (alphabetical,
// one worker) and its tests run in order.

test.describe.configure({ mode: 'serial' });

const f = fixtures();

async function adminAtPc(browser: Browser): Promise<Page> {
  const page = await openDevice(browser, { token: f.pcs.P.token });
  await signInWithScreen(page, f.admin);
  // The shell shows once this PC's copy is open; after a term start it holds every new bill.
  await expect(page.getByRole('link', { name: 'Setup' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });
  return page;
}

async function syncNow(page: Page) {
  await page.goto('/sync');
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 60_000 });
}

/** "₦1,234,567.50" → 123456750n. */
const koboOf = (text: string): bigint => {
  const [whole = '0', part = ''] = text.replace(/[^\d.]/g, '').split('.');
  return BigInt(whole) * 100n + BigInt(part.padEnd(2, '0').slice(0, 2));
};

async function addDiscountType(page: Page, name: string, percent: string) {
  await page.getByRole('button', { name: 'Add discount type' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add discount type' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByLabel('Comes off').selectOption('item');
  await dialog.getByLabel('Usual percentage (%)').fill(percent);
  await dialog.getByLabel('Usual percentage (%)').press('Enter');
  await expect(page.getByText(`${name} saved.`)).toBeVisible();
  await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
}

async function applyTuitionDiscount(page: Page, name: string, off: string) {
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Apply discount' }).click();
  const dialog = page.getByRole('dialog', { name: 'Apply discount' });
  await dialog.getByLabel('Discount').selectOption({ label: name });
  await dialog.getByLabel('For').selectOption({ label: 'Tuition' });
  await expect(dialog.getByRole('button', { name: 'Apply discount' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Apply discount' }).click();
  await expect(
    page.getByText(`${name} discount saved: ${off} off this term's bill.`),
  ).toBeVisible();
}

test('worked examples A and B, set up and applied on the screens, give the same bill', async ({
  browser,
}) => {
  // A fresh PC's first sync, three setup pages and a new student: just over a minute on
  // John's PC under load (11 Dec 2026).
  test.setTimeout(120_000);
  const page = await adminAtPc(browser);

  // Two discounts on tuition alone, as in the examples.
  await page.goto('/setup/discounts');
  await expect(page.getByRole('heading', { name: 'Discount types', level: 1 })).toBeVisible();
  await addDiscountType(page, 'Sibling, tuition only', '10');
  await addDiscountType(page, 'Scholarship, tuition only', '25');
  await shot(page, 'setup-discount-types');

  // Example A's amounts, for Creche this term. Its levy is ₦15,000 already, so 3 change.
  await page.goto('/setup/fees');
  await expect(
    page.getByRole('heading', { name: 'Fee items and amounts', level: 1 }),
  ).toBeVisible();
  for (const [item, amount] of [
    ['Tuition', '120,000'],
    ['Development levy', '15,000'],
    ['Books', '25,000'],
    ['School bus', '30,000'],
  ] as const) {
    await page.getByLabel(`${item}, Creche`).fill(amount);
  }
  await page.getByRole('button', { name: 'Save amounts' }).click();
  await expect(page.getByText('3 amounts saved for First Term 2026/2027.')).toBeVisible();
  await shot(page, 'setup-fees');

  // A student who joins now has no bill until an Admin makes it.
  await page.goto('/students/new');
  const surname = `Example${Date.now() % 100000}`;
  await page.getByLabel('First name').fill('Amaka');
  await page.getByLabel('Surname').fill(surname);
  await page.getByLabel('Class', { exact: true }).selectOption({ label: 'Creche' });
  await page.getByLabel('Full name').fill('Ngozi Example');
  await page.getByLabel('Phone').fill('0803 111 2222');
  await page.getByLabel('Phone').press('Enter');
  await expect(page.getByRole('heading', { name: `Amaka ${surname}`, level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No bill for this term yet' })).toBeVisible();
  // The student must reach the server before the server can bill them.
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: "Make this term's bill" }).click();
  const bill = page.getByRole('table', { name: "This term's bill" });
  await expect(bill).toBeVisible({ timeout: 30_000 });

  // Example A: the bus, then 10% of tuition. ₦160,000 + ₦30,000 − ₦12,000 = ₦178,000.
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Sign up for optional item' }).click();
  const signUp = page.getByRole('dialog', { name: 'Sign up for optional item' });
  await signUp.getByLabel('Item').selectOption({ label: 'School bus, ₦30,000' });
  await signUp.getByRole('button', { name: 'Sign up' }).click();
  await expect(
    page.getByText("Signed up for School bus. This term's bill is now ₦190,000."),
  ).toBeVisible();
  await applyTuitionDiscount(page, 'Sibling, tuition only', '₦12,000');
  await expect(bill.getByRole('row', { name: /Tuition\s*₦108,000/ })).toBeVisible();
  await expect(bill.getByRole('row', { name: /Total\s*₦178,000/ })).toBeVisible();
  await shot(page, 'student-bill-example-a');

  // Example B: 25% more of tuition is ₦30,000, worked on the gross, not on ₦108,000.
  await applyTuitionDiscount(page, 'Scholarship, tuition only', '₦30,000');
  await expect(bill.getByRole('row', { name: /Tuition\s*₦78,000/ })).toBeVisible();
  await expect(bill.getByRole('row', { name: /Total\s*₦148,000/ })).toBeVisible();

  // The server works the bill out again and agrees with the PC, to the kobo.
  await syncNow(page);
  const queued = await localRows<{ action: string; status: string }>(
    page,
    `SELECT action, status FROM _queue
      WHERE action IN ('optional_item.add', 'discount.apply')
        AND json_extract(payload, '$.studentId') IN (SELECT id FROM students WHERE last_name = ?)
      ORDER BY seq`,
    [surname],
  );
  expect(queued).toEqual([
    { action: 'optional_item.add', status: 'accepted' },
    { action: 'discount.apply', status: 'accepted' },
    { action: 'discount.apply', status: 'accepted' },
  ]);
  const lines = await localRows<{ line_kind: string; amount: string }>(
    page,
    `SELECT l.line_kind, CAST(l.amount_kobo AS TEXT) AS amount
       FROM bill_lines l JOIN bills b ON b.id = l.bill_id JOIN students s ON s.id = b.student_id
      WHERE s.last_name = ? ORDER BY l.line_kind, l.amount_kobo`,
    [surname],
  );
  expect(lines.map((line) => `${line.line_kind} ${line.amount}`)).toEqual([
    'charge 1500000',
    'charge 2500000',
    'charge 3000000',
    'charge 12000000',
    // A discount line holds what comes off, as a positive amount (docs/02).
    'discount 1200000',
    'discount 3000000',
  ]);
  await page.context().close();
});

test('optional items: carries on, sign up many, and ask to remove one (John, 1 Jan 2027)', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const page = await adminAtPc(browser);

  // The bus carries on to the next term: an Admin ticks it in Setup.
  await page.goto('/setup/fees');
  await page.getByRole('button', { name: 'Change School bus' }).click();
  const item = page.getByRole('dialog', { name: 'Change School bus' });
  await item.getByLabel('Carries on to the next term').check();
  const itemAxe = await new AxeBuilder({ page }).include('dialog').analyze();
  expect(itemAxe.violations).toEqual([]);
  await item.getByRole('button', { name: 'Save fee item' }).click();
  await expect(page.getByText('School bus saved.')).toBeVisible();
  await expect(page.getByRole('row', { name: /School bus\s*Optional, carries on/ })).toBeVisible();

  // Many Creche students at once: the one already signed up cannot be ticked.
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign up for an optional item' }).click();
  await expect(
    page.getByRole('heading', { name: 'Sign up for an optional item', level: 1 }),
  ).toBeVisible();
  await page.getByLabel('Optional item', { exact: true }).selectOption({ label: 'School bus' });
  await page.getByLabel('Class', { exact: true }).selectOption({ label: 'Creche' });
  const list = page.getByRole('table', { name: 'Students for School bus' });
  await expect(list.getByText('Already signed up').first()).toBeVisible();
  await page.getByLabel(/^Tick all shown/).check();
  const button = page.getByRole('button', { name: /^Sign up \d+ students?$/ });
  await expect(button).toBeEnabled();
  await shot(page, 'sign-up-many');
  const pageAxe = await new AxeBuilder({ page }).include('main').analyze();
  expect(pageAxe.violations).toEqual([]);
  const count = Number(/\d+/.exec((await button.textContent()) ?? '')?.[0]);
  await button.click();
  await expect(
    page.getByText(new RegExp(`^${count} students? signed up for School bus`)),
  ).toBeVisible({
    timeout: 30_000,
  });
  const queued = await localRows<{ n: number }>(
    page,
    `SELECT count(*) AS n FROM _queue WHERE action = 'optional_item.add'
        AND json_extract(payload, '$.feeItemId') = (SELECT id FROM fee_items WHERE name = 'School bus')`,
  );
  expect(Number(queued[0]?.n)).toBe(count);

  // Removing one is a request: the account says it waits, and the bill stays as it is.
  const [amaka] = await localRows<{ id: string }>(
    page,
    `SELECT id FROM students WHERE first_name = 'Amaka' AND last_name LIKE 'Example%' LIMIT 1`,
  );
  await page.goto(`/students/${amaka!.id}`);
  const bill = page.getByRole('table', { name: "This term's bill" });
  await expect(bill.getByRole('row', { name: /Total\s*₦148,000/ })).toBeVisible();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Remove optional item' }).click();
  const remove = page.getByRole('dialog', { name: 'Remove optional item' });
  await expect(remove.getByText(/Once approved, ₦30,000 comes off this term's bill/)).toBeVisible();
  await remove.getByLabel('Reason').fill('Stopped using the bus');
  const removeAxe = await new AxeBuilder({ page }).include('dialog').analyze();
  expect(removeAxe.violations).toEqual([]);
  await shot(page, 'remove-optional-item');
  await remove.getByLabel('Reason').press('Enter');
  await expect(
    page.getByText(`Removing School bus for Amaka`, { exact: false }).first(),
  ).toBeVisible();
  await expect(page.getByText('Remove School bus: Stopped using the bus')).toBeVisible();
  await expect(bill.getByRole('row', { name: /Total\s*₦148,000/ })).toBeVisible();
  await syncNow(page);
  const asked = await localRows<{ status: string }>(
    page,
    `SELECT status FROM _queue WHERE action = 'optional_item.remove' ORDER BY seq DESC LIMIT 1`,
  );
  expect(asked).toEqual([{ status: 'accepted' }]);
  await page.context().close();
});

test('Start new term: one bill per active student, the expected total, and the old term locked', async ({
  browser,
}) => {
  // Offline scenario 10 (prompt 20): PC Q is offline and takes a payment in First Term, which
  // closes on the server before Q is back. John's rule (7 Dec 2026, docs/06 §4): the payment
  // is kept, posted in the open term and dated as taken, so First Term's figures never move.
  // Two PCs syncing a whole new term's bills take a while.
  test.setTimeout(180_000);
  const pcQ = await OfficePc.start(browser, f.pcs.Q.token, f.bola);
  const student = f.students[11]!;
  const [firstTerm] = await pcQ.query<{ id: string }>(`SELECT id FROM terms WHERE status = 'open'`);
  await pcQ.page.context().setOffline(true);
  const lateReceipt = await pcQ.pay({
    studentId: student,
    amountKobo: '450000',
    moneyAccountId: f.bankId,
    reference: `LATE-${Date.now()}`,
  });

  const page = await adminAtPc(browser);
  await page.goto('/setup/terms');
  await expect(page.getByRole('heading', { name: 'Sessions and terms', level: 1 })).toBeVisible();
  await shot(page, 'setup-terms');
  await page.getByRole('link', { name: 'Start Second Term 2026/2027' }).click();

  await expect(page.getByRole('heading', { name: 'Dates', level: 2 })).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByRole('heading', { name: 'Fee amounts', level: 2 })).toBeVisible();
  await expect(
    page.getByText('No fee amounts are set for Second Term 2026/2027 yet.'),
  ).toBeVisible();
  await page.getByRole('button', { name: "Copy last term's amounts" }).click();
  await expect(page.getByText(/amounts copied\./)).toBeVisible();
  await expect(page.getByText('Fee amounts are set for 15 classes.')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();

  // Second Term: nobody moves class, so the next step is the bills.
  await expect(page.getByRole('heading', { name: 'Bills', level: 2 })).toBeVisible();
  const totals = page.getByRole('definition');
  const billCount = Number((await totals.nth(0).textContent())!.replace(/\D/g, ''));
  const expectedKobo = koboOf((await totals.nth(1).textContent())!);
  expect(billCount).toBeGreaterThan(0);
  await shot(page, 'start-term-bills');
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByRole('heading', { name: 'Confirm', level: 2 })).toBeVisible();
  await expect(page.getByText('First Term 2026/2027 will be closed and locked.')).toBeVisible();
  await shot(page, 'start-term-confirm');
  await page
    .getByRole('button', { name: 'Start Second Term 2026/2027 and close First Term 2026/2027' })
    .click();
  await expect(page.getByText(`Second Term 2026/2027 has started.`)).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByRole('row', { name: /First Term 2026\/2027.*Closed/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /Second Term 2026\/2027.*Open/ })).toBeVisible();

  // On the PC: exactly one bill for each active student, adding up to what was confirmed.
  await syncNow(page);
  const [counts] = await localRows<{
    active: number;
    bills: number;
    students: number;
    total: string;
  }>(
    page,
    `SELECT (SELECT count(*) FROM students WHERE status = 'active') AS active,
            count(*) AS bills, count(DISTINCT b.student_id) AS students,
            CAST(sum(b.net_kobo) AS TEXT) AS total
       FROM bills b JOIN terms t ON t.id = b.term_id
      WHERE t.status = 'open'`,
  );
  expect(Number(counts!.bills)).toBe(billCount);
  expect(Number(counts!.students)).toBe(billCount);
  expect(Number(counts!.active)).toBe(billCount);
  expect(BigInt(counts!.total)).toBe(expectedKobo);

  // The closed term's amounts are locked, on the screen and in the API.
  const [closed] = await localRows<{ id: string }>(
    page,
    `SELECT id FROM terms WHERE status = 'closed' ORDER BY starts_on DESC LIMIT 1`,
  );
  await page.goto(`/setup/fees?term=${closed!.id}`);
  // A full page load opens this PC's copy again, now holding a whole term's new bills.
  await expect(page.getByText('This term is closed. Its amounts are locked.')).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole('button', { name: 'Save amounts' })).toHaveCount(0);
  const refused = await page.evaluate(async (termId) => {
    const response = await fetch(`/api/terms/${termId}/fee-amounts`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rows: [] }),
    });
    return response.status;
  }, closed!.id);
  expect(refused).toBe(409);

  // PC Q comes back: its payment is accepted, not lost, under the same receipt number.
  await pcQ.page.context().setOffline(false);
  await pcQ.syncedOnline();
  const sent = await pcQ.query<{ status: string; reason: string | null }>(
    `SELECT status, reason FROM _queue WHERE action = 'payment.record' ORDER BY seq DESC LIMIT 1`,
  );
  expect(sent).toEqual([{ status: 'accepted', reason: null }]);
  const [late] = await pcQ.query<{ receipt_no: string; posted_on: string; term_id: string }>(
    `SELECT p.receipt_no, p.posted_on, e.term_id FROM payments p
       JOIN ledger_entries e ON e.id = p.ledger_entry_id
      WHERE p.receipt_no = ?`,
    [lateReceipt],
  );
  const [openNow] = await pcQ.query<{ id: string }>(`SELECT id FROM terms WHERE status = 'open'`);
  expect(late).toEqual({ receipt_no: lateReceipt, posted_on: '2026-11-30', term_id: openNow!.id });
  expect(openNow!.id).not.toBe(firstTerm!.id);
  await pcQ.close();
  await page.context().close();
});

test('Start new term with no internet: the term opens on the PC, and the server keeps it as made there', async ({
  browser,
}) => {
  // John, 7 Dec 2026 (docs/06 §3). Runs after the online start above: Second Term is open.
  // The server plans and saves a whole school's start when it arrives, which takes a while.
  test.setTimeout(300_000);
  const page = await adminAtPc(browser);
  const [third] = await localRows<{ id: string }>(
    page,
    `SELECT id FROM terms WHERE name = 'third'`,
  );
  // Fee amounts are setup, set online beforehand.
  const copied = await page.request.post(`/api/terms/${third!.id}/copy-fees`, { data: {} });
  expect(copied.ok()).toBe(true);
  await syncNow(page);

  // The server goes out of reach.
  await page.route('**/api/**', (route) => route.abort('internetdisconnected'));
  await page.getByRole('link', { name: 'Setup' }).click();
  await page.getByRole('link', { name: 'Sessions and terms', exact: true }).click();
  await expect(page.getByText(/^No internet: these are this PC/)).toBeVisible();
  await page.getByRole('link', { name: 'Start Third Term 2026/2027' }).click();
  await expect(
    page.getByText(/^No internet: Third Term 2026\/2027 starts on this PC/),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText(/Copying and changing fee amounts needs internet/)).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Bills', level: 2 })).toBeVisible();
  const totals = page.getByRole('definition');
  const billCount = Number((await totals.nth(0).textContent())!.replace(/\D/g, ''));
  expect(billCount).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page
    .getByRole('button', { name: 'Start Third Term 2026/2027 and close Second Term 2026/2027' })
    .click();
  await expect(page.getByText(/^Third Term 2026\/2027 has started on this PC/)).toBeVisible({
    timeout: 60_000,
  });
  const [onPc] = await localRows<{ status: string; bills: number }>(
    page,
    `SELECT status, (SELECT count(*) FROM bills WHERE term_id = terms.id) AS bills
       FROM terms WHERE name = 'third'`,
  );
  expect(onPc).toEqual({ status: 'open', bills: billCount });
  const billIds = (
    await localRows<{ id: string }>(page, `SELECT id FROM bills WHERE term_id = ?`, [third!.id])
  ).map((row) => row.id);

  // Back online: the server works the plan out again, finds the same, and keeps the PC's ids.
  await page.unroute('**/api/**');
  await page.goto('/sync');
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.getByRole('link', { name: /^Synced/ })).toBeVisible({ timeout: 180_000 });
  await expect
    .poll(async () =>
      localRows<{ status: string }>(page, `SELECT status FROM _queue WHERE action = 'term.start'`),
    )
    .toEqual([{ status: 'accepted' }]);
  const terms = (await (await page.request.get('/api/terms')).json()) as {
    id: string;
    status: string;
    bills: number;
  }[];
  expect(terms.find((term) => term.id === third!.id)).toMatchObject({
    status: 'open',
    bills: billCount,
  });
  const afterSync = (
    await localRows<{ id: string }>(page, `SELECT id FROM bills WHERE term_id = ?`, [third!.id])
  ).map((row) => row.id);
  expect(afterSync.sort()).toEqual(billIds.sort());
  await page.context().close();
});
