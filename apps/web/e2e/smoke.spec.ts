import { expect, test } from '@playwright/test';

test('the components page uses the brand fonts and colours, all served from the app', async ({
  page,
}) => {
  // The app must work offline, so nothing may load from Google Fonts or any other host.
  const outsideRequests: string[] = [];
  page.on('request', (request) => {
    if (!request.url().startsWith('http://localhost')) outsideRequests.push(request.url());
  });

  await page.goto('/components');

  const heading = page.getByRole('heading', { level: 1, name: 'Components' });
  await expect(heading).toBeVisible();
  await expect(heading).toHaveCSS('color', 'rgb(28, 30, 33)'); // --primary-900
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(243, 242, 239)'); // --surface

  // document.fonts.check() returns true for fonts that were never declared, so look at
  // the font faces themselves: each family must have at least one face actually loaded.
  const loaded = await page.evaluate(async () => {
    await document.fonts.ready;
    const families = new Set<string>();
    document.fonts.forEach((face) => {
      if (face.status === 'loaded') families.add(face.family.replace(/["']/g, ''));
    });
    return [...families].sort();
  });
  expect(loaded).toEqual(
    expect.arrayContaining(['Source Serif 4', 'Source Code Pro', 'Source Sans 3']),
  );

  await expect(page.getByRole('cell', { name: '₦22,500.50' }).first()).toBeVisible();
  expect(outsideRequests).toEqual([]);
});
