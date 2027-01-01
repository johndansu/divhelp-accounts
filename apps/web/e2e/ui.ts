import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Browser, type Page } from '@playwright/test';
import { registerPc, type Person } from './office-pc.js';

/** docs/05 §5 and prompt 06: every target at least 44 × 44 px. */
export const TARGET = 44;

export const SIZES = {
  office: { width: 1366, height: 768 },
  phone: { width: 390, height: 844 },
  // A 1366 × 768 screen with Windows text size at 150% (John, 4 Dec 2026: older users).
  largeText: { width: 911, height: 512 },
} as const;

export const PIN = '482913';

/** A browser on a registered office PC (or any device, without a token). */
export async function openDevice(
  browser: Browser,
  options: { token?: string; size?: keyof typeof SIZES } = {},
): Promise<Page> {
  const context = await browser.newContext({ viewport: SIZES[options.size ?? 'office'] });
  if (options.token) await registerPc(context, options.token);
  const page = await context.newPage();
  await page.goto('/');
  return page;
}

/** S1, through the screen, as a person would. */
export async function signInWithScreen(page: Page, person: Person): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Email').fill(person.email);
  await page.getByLabel('Password').fill(person.password);
  await page.getByLabel('Password').press('Enter');
}

/** S3, the first time an accountant signs in on a PC. */
export async function setPinWithScreen(page: Page, pin = PIN): Promise<void> {
  // The PIN screen waits for this PC's database to open. The first time a test server serves
  // it (SQLite in the browser), that alone took over 5 s on John's PC (10 Dec 2026).
  await expect(page.getByRole('heading', { name: 'Set a PIN for this PC' })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByLabel('PIN', { exact: true }).fill(pin);
  await page.getByLabel('Confirm PIN').fill(pin);
  await page.getByLabel('Confirm PIN').press('Enter');
}

/** Signed in on an office PC as an accountant, PIN set, shell showing. */
export async function accountantAtPc(
  browser: Browser,
  token: string,
  person: Person,
  size?: keyof typeof SIZES,
) {
  const page = await openDevice(browser, { token, size });
  await signInWithScreen(page, person);
  await setPinWithScreen(page);
  // The top bar's search box shows only in the shell, at every size. Saving the PIN hashes it
  // and writes to this PC's database; on John's PC that sat on "Saving PIN…" past 5 s (12 Dec 2026).
  await expect(page.getByRole('combobox', { name: /Search students/ })).toBeVisible({
    timeout: 30_000,
  });
  return page;
}

/**
 * Waits for fades and slides to finish. A message fading in is part see-through, so a contrast
 * check run mid-fade fails on colours that pass once it is shown (seen on CI, 7 Dec 2026).
 * The school mark takes turns for as long as the page is open, so it is left out: it never
 * finishes, and its pictures carry no text to check.
 */
export async function animationsDone(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => null)),
    ),
  );
}

/** No sideways scrolling at this size: everything fits the width. */
export async function fitsWidth(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, 'the page scrolls sideways').toBeLessThanOrEqual(0);
}

/** Every visible control is at least 44 × 44 px, except links inside sentences (WCAG 2.5.8). */
export async function targetsAreBigEnough(page: Page): Promise<void> {
  const small = await page.evaluate((target) => {
    const found: string[] = [];
    const controls = document.querySelectorAll<HTMLElement>(
      'a[href], button, select, input:not([type=radio]):not([type=checkbox]), label.choice, summary',
    );
    for (const element of controls) {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (box.width === 0 || box.height === 0 || style.visibility === 'hidden') continue;
      if (element.closest('[inert], dialog:not([open])')) continue;
      if (element.classList.contains('skip-link')) continue;
      if (element.tagName === 'A' && element.closest('p')) continue;
      if (box.width < target - 0.5 || box.height < target - 0.5) {
        found.push(
          `${element.tagName.toLowerCase()} "${element.textContent?.trim().slice(0, 40)}" ${Math.round(box.width)}×${Math.round(box.height)}`,
        );
      }
    }
    return found;
  }, TARGET);
  expect(small, 'controls smaller than 44 × 44 px').toEqual([]);
}

/**
 * Tabs through the whole page from the top. Every stop must show the focus outline from
 * docs/05 §5. Returns the names of the stops, for checking that everything is reachable.
 */
export async function tabThrough(page: Page, max = 80): Promise<string[]> {
  // Fonts change the layout; let them settle before the first Tab.
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
    // A reload would send focus back to the top and end the walk early: this mark notices.
    (window as unknown as { divhelpTabWalk?: boolean }).divhelpTabWalk = true;
  });
  const stops: string[] = [];
  let first: string | null = null;
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      if (!(window as unknown as { divhelpTabWalk?: boolean }).divhelpTabWalk) {
        throw new Error('The page reloaded during the Tab walk.');
      }
      const element = document.activeElement as HTMLElement | null;
      if (element === null || element === document.body) return null;
      const style = getComputedStyle(element);
      const name =
        element.getAttribute('aria-label') ??
        ((element as HTMLInputElement).labels?.[0]?.textContent ?? element.textContent ?? '')
          .trim()
          .replace(/\s+/g, ' ');
      const path = `${element.tagName.toLowerCase()}:${name}`;
      return {
        path,
        outlined: style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) >= 2,
      };
    });
    if (stop === null) continue;
    expect(stop.outlined, `no visible focus on ${stop.path}`).toBe(true);
    if (stop.path === first) break;
    first ??= stop.path;
    stops.push(stop.path);
  }
  return stops;
}

/** Saves a screenshot for the design review when REVIEW_SHOTS names a folder. */
export async function shot(page: Page, name: string): Promise<void> {
  const folder = process.env.REVIEW_SHOTS;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  await page.screenshot({ path: join(folder, `${name}.png`), fullPage: true });
}

/** Rows from the PC's own copy, through the dev hook main.tsx exposes. Whole numbers as text. */
export function localRows<T = Record<string, string | number | null>>(
  page: Page,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return page.evaluate(
    async ({ sql, params }) => {
      const hook = (
        window as unknown as {
          __divhelp: {
            openLocalData(): Promise<{ db: { all(s: string, p: unknown[]): Promise<unknown[]> } }>;
          };
        }
      ).__divhelp;
      const local = await hook.openLocalData();
      const rows = (await local.db.all(sql, params)) as Record<string, unknown>[];
      return rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([key, value]) => [
            key,
            typeof value === 'bigint' ? value.toString() : value,
          ]),
        ),
      );
    },
    { sql, params },
  ) as Promise<T[]>;
}

export interface Printed {
  /** Each sheet's name, as its aria-label gives it, in print order. */
  readonly sheets: string[];
  readonly text: string;
}

/**
 * The printer records what reached it, sheet by sheet, instead of opening a dialog. With
 * `keep`, the papers stay ready to print until the test lets them go (see printedPages).
 */
export async function stubPrinter(page: Page, keep = false) {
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

/** The next print job: printing waits for the sheets to be read and the fonts to load. */
export async function nextPrint(page: Page, before: number): Promise<Printed> {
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
