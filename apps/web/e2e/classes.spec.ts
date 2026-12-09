import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtures } from './office-pc.js';
import { animationsDone, openDevice, shot, signInWithScreen, targetsAreBigEnough } from './ui.js';

// Setup, Classes (docs/04 A11, John, 9 Dec 2026). An Admin adds an arm to a level, sees the
// students left without one, moves a student and back, then takes the arm out of use, so the
// database the later tests share ends as it began (one class not in use more).

const f = fixtures();
test.use({ actionTimeout: 15_000 });

async function noAxeViolations(page: Page) {
  await animationsDone(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
}

test('an Admin adds an arm, moves students into it and takes it out of use', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const office = await openDevice(browser, { token: f.pcs.Q.token });
  await signInWithScreen(office, f.admin);
  await expect(office.getByRole('link', { name: 'Setup' })).toBeVisible({ timeout: 30_000 });
  await office.goto('/setup/classes');
  await expect(
    office.getByRole('heading', { name: 'Classes and promotion order', level: 1 }),
  ).toBeVisible();
  const table = office.getByRole('table', { name: 'Classes in school order' });
  const creche = table.getByRole('row', { name: /^Creche Div-Help Schools Nursery 1 \d+/ });
  await expect(creche).toBeVisible();
  await noAxeViolations(office);
  await targetsAreBigEnough(office);
  await shot(office, 'setup-classes');

  // Add an arm to Creche: its students now have no arm, and the page says so.
  await office.getByRole('button', { name: 'Add a class' }).click();
  const add = office.getByRole('dialog', { name: 'Add a class' });
  await add.getByLabel('Class name').fill('Creche');
  await add.getByLabel('Arm (optional)').fill('Blue');
  await add.getByLabel('School').selectOption({ label: 'Div-Help Schools' });
  await add.getByLabel('Moves up to').selectOption({ label: 'Nursery 1' });
  await add.getByLabel('Arm (optional)').press('Enter');
  await expect(office.getByText('Creche Blue saved.')).toBeVisible();
  await expect(office.getByText(/^\d+ students in Creche have no arm yet\./)).toBeVisible();

  // Move one student into the arm, from the notice.
  await office.getByRole('button', { name: 'Move Creche students' }).click();
  const move = office.getByRole('dialog', { name: 'Move students from Creche' });
  await expect(move.getByLabel('Move to')).toHaveValue(/.+/);
  await expect(move.getByLabel('Move to').locator('option:checked')).toHaveText('Creche Blue');
  const first = move.getByRole('checkbox').nth(1);
  await first.check();
  await noAxeViolations(office);
  await shot(office, 'setup-classes-move');
  await move.getByRole('button', { name: 'Move 1 student' }).click();
  await expect(office.getByText('1 student moved to Creche Blue.')).toBeVisible();
  const blue = table.getByRole('row', { name: /^Creche Blue Div-Help Schools Nursery 1 1 / });
  await expect(blue).toBeVisible();

  // A class with a student in it stays in use.
  await blue.getByRole('button', { name: 'Change Creche Blue' }).click();
  const change = office.getByRole('dialog', { name: 'Change Creche Blue' });
  await change.getByLabel(/^In use/).uncheck();
  await change.getByRole('button', { name: 'Save class' }).click();
  await expect(
    change.getByText('Creche Blue has 1 student. Move them to another class first.'),
  ).toBeVisible();
  await change.getByRole('button', { name: 'Cancel' }).click();

  // Back to Creche, then the arm goes out of use and the notice with it.
  await blue.getByRole('button', { name: 'Move students from Creche Blue' }).click();
  const back = office.getByRole('dialog', { name: 'Move students from Creche Blue' });
  await back.getByLabel('Move to').selectOption({ label: 'Creche' });
  await back.getByLabel(/^Tick all/).check();
  await back.getByRole('button', { name: 'Move 1 student' }).click();
  await expect(office.getByText('1 student moved to Creche.')).toBeVisible();
  await table.getByRole('button', { name: 'Change Creche Blue' }).click();
  const off = office.getByRole('dialog', { name: 'Change Creche Blue' });
  await off.getByLabel(/^In use/).uncheck();
  await off.getByRole('button', { name: 'Save class' }).click();
  await expect(office.getByText('Creche Blue saved.')).toBeVisible();
  await expect(office.getByText(/have no arm yet/)).toHaveCount(0);
  await expect(table.getByRole('row', { name: /^Creche Blue .* Not in use/ })).toBeVisible();
  await office.context().close();
});
