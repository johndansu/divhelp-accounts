import { chromium, expect, test } from '@playwright/test';
import { fixtures, OfficePc, registerPc } from './office-pc.js';

// docs/06-offline-sync.md §13: the five scenarios from build step 05, with real browsers,
// the real API and a throwaway PostgreSQL database.

const f = fixtures();
let reference = 0;
const ref = () => `E2E-${Date.now()}-${(reference += 1)}`;

test('two PCs record payments offline, then sync: nothing lost, nothing doubled, receipts unique', async ({
  browser,
}) => {
  const [studentA, studentB] = [f.students[0]!, f.students[1]!];
  const pcP = await OfficePc.start(browser, f.pcs.P.token, f.ada);
  const pcQ = await OfficePc.start(browser, f.pcs.Q.token, f.bola);
  const before = { a: BigInt(await pcP.balance(studentA)), b: BigInt(await pcP.balance(studentB)) };
  const paymentsBefore = (await pcP.query<{ n: number }>('SELECT count(*) AS n FROM payments'))[0]!
    .n;

  await pcP.page.context().setOffline(true);
  await pcQ.page.context().setOffline(true);
  const receipts: string[] = [];
  for (let i = 0; i < 3; i += 1) {
    receipts.push(
      await pcP.pay({
        studentId: studentA,
        amountKobo: '1000000',
        moneyAccountId: f.bankId,
        reference: ref(),
      }),
    );
    receipts.push(
      await pcQ.pay({
        studentId: studentB,
        amountKobo: '700000',
        moneyAccountId: f.bankId,
        reference: ref(),
      }),
    );
  }
  expect(await pcP.status()).toMatchObject({ waiting: 3 });
  // Offline, each PC already shows its own payments in the balance.
  expect(BigInt(await pcP.balance(studentA))).toBe(before.a - 3_000_000n);

  await pcP.page.context().setOffline(false);
  await pcQ.page.context().setOffline(false);
  await pcP.syncedOnline();
  await pcQ.syncedOnline();
  await pcP.syncedOnline(); // P now downloads what Q sent.

  expect(new Set(receipts).size).toBe(6);
  expect(receipts.filter((receipt) => receipt.startsWith('P-'))).toHaveLength(3);
  const onP = await pcP.query<{ receipt_no: string }>(
    'SELECT receipt_no FROM payments WHERE receipt_no IN (' +
      receipts.map(() => '?').join(', ') +
      ')',
    receipts,
  );
  expect(onP.map((row) => row.receipt_no).sort()).toEqual([...receipts].sort());
  expect((await pcP.query<{ n: number }>('SELECT count(*) AS n FROM payments'))[0]!.n).toBe(
    paymentsBefore + 6,
  );
  // Both PCs agree with the server, to the kobo.
  expect(BigInt(await pcP.balance(studentB))).toBe(before.b - 2_100_000n);
  expect(await pcQ.balance(studentA)).toBe(await pcP.balance(studentA));
  await pcP.close();
  await pcQ.close();
});

test('the network drops halfway through an upload, then returns: every payment saved once', async ({
  browser,
}) => {
  const student = f.students[2]!;
  const pc = await OfficePc.start(browser, f.pcs.P.token, f.ada);
  await pc.page.context().setOffline(true);
  const receipts = [];
  for (let i = 0; i < 3; i += 1) {
    receipts.push(
      await pc.pay({
        studentId: student,
        amountKobo: '250000',
        moneyAccountId: f.bankId,
        reference: ref(),
      }),
    );
  }
  // The server gets the upload and saves it, but its answer never reaches the PC. Set up
  // before going online: coming back online starts a sync at once.
  let dropped = 0;
  await pc.page.route('**/api/sync/upload', async (route) => {
    await route.fetch();
    dropped += 1;
    await route.abort('connectionreset');
  });
  await pc.page.context().setOffline(false);
  await pc.syncNow();
  // The server saves the upload before the answer is dropped: allow a slow CI machine time.
  await expect.poll(() => dropped, { timeout: 20_000 }).toBeGreaterThan(0);
  // Saved on the server, but the PC never heard: all three still wait.
  expect(await pc.status()).toMatchObject({ waiting: 3 });

  await pc.page.unroute('**/api/sync/upload');
  await pc.syncedOnline();
  const rows = await pc.query<{ receipt_no: string }>(
    `SELECT receipt_no FROM payments WHERE receipt_no IN (?, ?, ?)`,
    receipts,
  );
  expect(rows).toHaveLength(3);
  await pc.close();
});

test('the browser is closed while offline, then reopened: the work is still there and syncs', async () => {
  // Inside test-results, which Playwright clears at the next run: Windows keeps Chromium's
  // profile files locked for a while after the browser closes, so the test cannot delete them.
  const profile = test.info().outputPath('pc-profile');
  const student = f.students[3]!;
  const first = await chromium.launchPersistentContext(profile, {
    baseURL: 'http://localhost:5174',
  });
  await registerPc(first, f.pcs.Q.token);
  const pc = new OfficePc(first.pages()[0] ?? (await first.newPage()));
  await pc.page.goto('/');
  await pc.signIn(f.bola);
  await pc.open();
  await pc.syncedOnline();
  const before = BigInt(await pc.balance(student));

  await first.setOffline(true);
  const receipt = await pc.pay({
    studentId: student,
    amountKobo: '330000',
    moneyAccountId: f.bankId,
    reference: ref(),
  });
  await first.close(); // The browser closes with the payment still waiting.

  // Reopened with no way to reach the server: every API call fails from the first one. The
  // app's own files still load from Vite; on the office PCs the installed app's service worker
  // serves them, which the step 06 tests cover with the built app.
  const second = await chromium.launchPersistentContext(profile, {
    baseURL: 'http://localhost:5174',
  });
  const again = new OfficePc(second.pages()[0] ?? (await second.newPage()));
  await again.page.route('**/api/**', (route) => route.abort('internetdisconnected'));
  await again.page.goto('/');
  await again.open();
  await second.setOffline(true);
  await again.page.unroute('**/api/**');
  expect(await again.status()).toMatchObject({ waiting: 1 });
  expect(BigInt(await again.balance(student))).toBe(before - 330_000n);

  await second.setOffline(false);
  await again.syncedOnline();
  expect(
    await again.query('SELECT receipt_no FROM payments WHERE receipt_no = ?', [receipt]),
  ).toHaveLength(1);
  await second.close();
});

test('browser storage is cleared, then the PC signs in again: the copy comes back and receipts carry on', async ({
  browser,
}) => {
  const pc = await OfficePc.start(browser, f.pcs.P.token, f.ada);
  const used = await pc.query<{ receipt_no: string }>(
    `SELECT receipt_no FROM payments WHERE receipt_no LIKE 'P-%'`,
  );
  const highest = Math.max(0, ...used.map((row) => Number.parseInt(row.receipt_no.slice(2), 10)));
  expect(highest).toBeGreaterThan(0);
  await pc.close();

  // Same PC (its registration cookie survives), but every byte of site storage is gone.
  const wiped = await OfficePc.start(browser, f.pcs.P.token, f.ada);
  const receipt = await wiped.pay({
    studentId: f.students[4]!,
    amountKobo: '100000',
    moneyAccountId: f.bankId,
    reference: ref(),
  });
  expect(receipt).toBe(`P-${String(highest + 1).padStart(6, '0')}`);
  await wiped.syncedOnline();
  await wiped.close();
});

test('the same bank reference on two PCs offline: both kept, the second flagged for an Admin', async ({
  browser,
}) => {
  const pcP = await OfficePc.start(browser, f.pcs.P.token, f.ada);
  const pcQ = await OfficePc.start(browser, f.pcs.Q.token, f.bola);
  const shared = ref();
  await pcP.page.context().setOffline(true);
  await pcQ.page.context().setOffline(true);
  const first = await pcP.pay({
    studentId: f.students[5]!,
    amountKobo: '500000',
    moneyAccountId: f.bankId,
    reference: shared,
  });
  const second = await pcQ.pay({
    studentId: f.students[6]!,
    amountKobo: '500000',
    moneyAccountId: f.bankId,
    reference: shared.toLowerCase().replace('-', ' - '),
  });

  await pcP.page.context().setOffline(false);
  await pcP.syncedOnline();
  await pcQ.page.context().setOffline(false);
  const status = await pcQ.syncedOnline();
  expect(status.flagged).toBeGreaterThan(0);
  const answered = await pcQ.query<{ status: string; reason: string }>(
    `SELECT status, reason FROM _queue WHERE json_extract(payload, '$.receiptNo') = ?`,
    [second],
  );
  expect(answered).toEqual([
    { status: 'flagged', reason: expect.stringContaining(`Same reference as receipt ${first}`) },
  ]);
  expect(
    await pcQ.query('SELECT receipt_no FROM payments WHERE receipt_no IN (?, ?)', [first, second]),
  ).toHaveLength(2);
  const flags = await pcQ.query<{ status: string }>(
    `SELECT status FROM review_flags WHERE reason LIKE ?`,
    [`%${first}%`],
  );
  expect(flags).toEqual([{ status: 'open' }]);
  await pcP.close();
  await pcQ.close();
});
