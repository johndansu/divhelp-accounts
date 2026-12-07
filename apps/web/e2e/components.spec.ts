import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { animationsDone, fitsWidth, shot, SIZES, tabThrough, targetsAreBigEnough } from './ui.js';

// Prompt 17 (design review) on the /components page, as build step 06's "Done when" asks:
// axe-core (which includes the contrast of every rendered text pair), 44 × 44 px targets,
// visible focus on every control, at 1366 × 768 and 390 × 844.

for (const size of ['office', 'phone'] as const) {
  test.describe(`/components at ${SIZES[size].width} × ${SIZES[size].height}`, () => {
    test.use({ viewport: SIZES[size] });

    test('passes axe-core, fits the width, and every target is big enough', async ({ page }) => {
      await page.goto('/components');
      await expect(page.getByRole('heading', { name: 'Components', level: 1 })).toBeVisible();
      await animationsDone(page);
      const results = await new AxeBuilder({ page }).analyze();
      expect(
        results.violations.map(
          (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
        ),
      ).toEqual([]);
      await fitsWidth(page);
      await targetsAreBigEnough(page);
      await shot(page, `components-${SIZES[size].width}`);
    });

    test('the confirmation dialog says what will happen and needs a reason', async ({ page }) => {
      await page.goto('/components');
      await page.getByRole('button', { name: 'Open a destructive confirmation' }).click();
      const dialog = page.getByRole('dialog', { name: 'Cancel receipt A-000123?' });
      await expect(dialog).toContainText('the receipt number is never used again');
      await expect(dialog.getByLabel('Reason')).toBeFocused();
      await dialog.getByRole('button', { name: 'Cancel payment' }).click();
      await expect(dialog.getByText('Enter reason.')).toBeVisible();
      await animationsDone(page);
      const results = await new AxeBuilder({ page }).include('dialog[open]').analyze();
      expect(results.violations.map((v) => v.id)).toEqual([]);
      await targetsAreBigEnough(page);
      await shot(page, `components-dialog-${SIZES[size].width}`);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    });
  });
}

test('every control on /components shows the focus outline, by keyboard alone', async ({
  page,
}) => {
  await page.goto('/components');
  await expect(page.getByRole('heading', { name: 'Components', level: 1 })).toBeVisible();
  const stops = await tabThrough(page, 120);
  // The first control, a field, a table, a message and the very last control on the page.
  for (const stop of [
    'a:Back to the app',
    'input:Amount',
    'div:Dense table, for office PCs',
    'button:Close',
    'button:Try again',
  ]) {
    expect(stops, `Tab never reached ${stop}`).toContain(stop);
  }
});

test('reduced motion turns transitions off', async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto('/components');
  const duration = await page
    .getByRole('button', { name: 'Print bill' })
    .first()
    .evaluate((element) => getComputedStyle(element).transitionDuration);
  expect(duration).toBe('0s');
  await context.close();
});
