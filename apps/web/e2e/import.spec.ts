import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtures } from './office-pc.js';
import {
  animationsDone,
  fitsWidth,
  openDevice,
  shot,
  signInWithScreen,
  targetsAreBigEnough,
} from './ui.js';

// Build step 16: the import from the old system (docs/07, docs/04 A11 and B2). The Admin adds
// the old files, fixes the problems and signs; the Proprietor opens the same report on his
// phone. The test stops at his confirm dialog and the Admin starts again: confirming would put
// the school's classes and these students into the database every later test shares. Moving
// the import to live is covered against the database in apps/api/src/import/import.db.test.ts.

const f = fixtures();
test.use({ actionTimeout: 15_000 });

// Made-up names, laid out as the old system's files are (docs/07 §1).
const TOP = 'DIV-HELP COLLEGE\n\nLIST OF ACTIVE STUDENTS\n\n';
const LIST_HEAD = 'Sn,Surname,First Name,Gender,Class,Status,School Bill Type,School';
const studentList = (fifthClass: string) =>
  TOP +
  [
    LIST_HEAD,
    '1,OKONJO,CHIDERA ANN,FEMALE,YEAR 11 ARTS,ACTIVE,REGULAR,COLLEGE',
    '2,OKONJO,TUNDE,MALE,TODDLER 1,ACTIVE,NEW IN-TAKE,PRIMARY',
    '3,BELLO,SADE,FEMALE,YEAR 9,ACTIVE,NEW IN-TAKE,COLLEGE',
    '4,ADEKUNLE,FEMI,MALE,YEAR 9,INACTIVE,REGULAR,COLLEGE',
    `5,NWOSU,IFEOMA,FEMALE,${fifthClass},ACTIVE,REGULAR,COLLEGE`,
  ].join('\n');

// The old system's .xls files are web pages holding one table.
const discountReport = `<html><body><table>
<tr><td>DIV-HELP COLLEGE</td></tr><tr><td></td></tr>
<tr><td>Sn</td><td>Surname</td><td>First Name</td><td>Class</td><td>Status</td><td>School Bill Type</td><td>School</td><td>Discount (=N=)</td><td>Discount type</td></tr>
<tr><td>1</td><td>BELLO</td><td>SADE</td><td>YEAR 9</td><td>ACTIVE</td><td>NEW IN-TAKE</td><td>COLLEGE</td><td>15,000.00</td><td>Scholarship</td></tr>
<tr><td></td></tr>
<tr><td></td><td></td><td></td><td></td><td></td><td></td><td>TOTAL DISCOUNT</td><td>15,000.00</td><td></td></tr>
</table></body></html>`;

const file = (name: string, mimeType: string, text: string) => ({
  name,
  mimeType,
  buffer: Buffer.from(text, 'utf8'),
});

async function noAxeViolations(page: Page) {
  await animationsDone(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
}

test('an Admin imports the old lists, signs, and the Proprietor sees the same report', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const office = await openDevice(browser, { token: f.pcs.Q.token });
  await signInWithScreen(office, f.admin);
  await expect(office.getByRole('link', { name: 'Setup' })).toBeVisible({ timeout: 30_000 });
  await office.goto('/setup/import');
  await expect(
    office.getByRole('heading', { name: 'Import from the old system', level: 1 }),
  ).toBeVisible();

  await office.getByRole('button', { name: 'Start the import' }).click();
  await expect(office.getByRole('button', { name: 'Add files' })).toBeVisible();
  await expect(office.getByText(/^No files yet/)).toBeVisible();

  // One wrong class in the list: a problem, and signing waits.
  await office
    .getByLabel('Files from the old system')
    .setInputFiles([
      file('YEAR LIST.csv', 'text/csv', studentList('YEAR 99')),
      file('REPORT OF DISCOUNT.xls', 'application/vnd.ms-excel', discountReport),
    ]);
  await expect(office.getByText('2 files added to the test copy.')).toBeVisible();
  await expect(office.getByRole('heading', { name: '1 problem to fix' })).toBeVisible();
  await expect(
    office.getByText(/Class "YEAR 99" is not one of the school's classes/),
  ).toBeVisible();
  await expect(office.getByRole('button', { name: 'Sign the import' })).toBeDisabled();
  await expect(office.getByText('Fix the problem first.')).toBeVisible();

  // Remove the wrong file and add the corrected one.
  await office.getByRole('button', { name: 'Remove YEAR LIST.csv' }).click();
  await expect(office.getByText('YEAR LIST.csv taken out.')).toBeVisible();
  await office
    .getByLabel('Files from the old system')
    .setInputFiles([file('YEAR LIST FIXED.csv', 'text/csv', studentList('YEAR 10 COMBINE CLASS'))]);
  await expect(office.getByText('1 file added to the test copy.')).toBeVisible();
  await expect(office.getByRole('heading', { name: 'No problems' })).toBeVisible();

  // The report: four students, the inactive one left out, the discount carried on.
  await expect(office.getByText(/^4 students\. 1 had a discount/)).toBeVisible();
  await expect(office.getByRole('heading', { name: 'Left out (1)' })).toBeVisible();
  await expect(office.getByText(/Adekunle Femi, YEAR 9: Marked INACTIVE/)).toBeVisible();
  await expect(office.getByRole('heading', { name: 'Spot check' })).toBeVisible();
  await noAxeViolations(office);
  await targetsAreBigEnough(office);
  await shot(office, 'setup-import');

  // Sign. Anything under To confirm must be ticked first.
  const tick = office.getByLabel(/^I have checked the/);
  if (await tick.isVisible()) await tick.check();
  await office.getByRole('button', { name: 'Sign the import' }).click();
  await expect(office.getByText(/^Signed by .*Waiting for the Proprietor/)).toBeVisible();
  await expect(office.getByRole('button', { name: 'Add files' })).toHaveCount(0);

  // The Proprietor, on his phone: Approvals says it waits, and opens the same report.
  const context = await browser.newContext({
    viewport: { width: 360, height: 640 },
    isMobile: true,
    hasTouch: true,
  });
  const phone = await context.newPage();
  await phone.goto('/');
  await signInWithScreen(phone, f.proprietor);
  await expect(phone).toHaveURL(/\/overview$/, { timeout: 30_000 });
  await phone.goto('/approvals');
  const waiting = phone.getByRole('region', { name: 'Import from the old system' });
  await expect(waiting.getByText(/has signed it\. It waits for you/)).toBeVisible();
  await waiting.getByRole('link', { name: 'Check and confirm' }).click();
  await expect(phone).toHaveURL(/\/approvals\/import$/);
  await expect(phone.getByText(/: 4 students, and 1 discount that carries on/)).toBeVisible();
  await expect(phone.getByRole('heading', { name: 'Left out (1)' })).toBeVisible();
  await fitsWidth(phone);
  await targetsAreBigEnough(phone);
  await noAxeViolations(phone);
  await shot(phone, 'proprietor-import-360');
  await phone.getByRole('button', { name: 'Confirm the import' }).click();
  const dialog = phone.getByRole('dialog', { name: 'Confirm the import?' });
  await expect(dialog.getByText(/This cannot be run again/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Go back' }).click();
  await expect(dialog).toBeHidden();

  // The Admin starts again: the signature is withdrawn and nothing went live.
  await office.reload();
  await office.getByRole('button', { name: 'Start again' }).click();
  const again = office.getByRole('dialog', { name: 'Start the import again?' });
  await expect(again.getByText(/your signature is withdrawn/)).toBeVisible();
  await again.getByRole('button', { name: 'Start again' }).click();
  await expect(office.getByRole('button', { name: 'Start the import' })).toBeVisible();
  await phone.goto('/approvals');
  await expect(phone.getByRole('heading', { name: 'Approvals', level: 1 })).toBeVisible();
  await expect(phone.getByRole('region', { name: 'Import from the old system' })).toHaveCount(0);
  await context.close();
});
