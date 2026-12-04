import { expect, test } from '@playwright/test';

test('home page uses the brand fonts and colours, all served from the app', async ({ page }) => {
  // The app must work offline, so nothing may load from Google Fonts or any other host.
  const outsideRequests: string[] = [];
  page.on('request', (request) => {
    if (!request.url().startsWith('http://localhost')) outsideRequests.push(request.url());
  });

  await page.goto('/');

  const heading = page.getByRole('heading', { level: 1, name: 'Divhelp Accounts' });
  await expect(heading).toBeVisible();
  await expect(heading).toHaveCSS('color', 'rgb(19, 33, 61)'); // --navy-900
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(245, 246, 248)'); // --surface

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
    expect.arrayContaining(['Bricolage Grotesque', 'IBM Plex Mono', 'IBM Plex Sans']),
  );

  await expect(page.getByText('₦1,250.50')).toBeVisible();
  expect(outsideRequests).toEqual([]);
});
