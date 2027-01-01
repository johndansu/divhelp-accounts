import { SCHOOLS } from '@divhelp/shared';

// The tab's icon takes turns with the two crests, in time with the mark in the menu (John,
// 1 Jan 2027). Left still on the first crest when the computer asks for less motion.

const ICONS = SCHOOLS.map((school) => `/icons/favicon-${school.logoKey}.png`);

/** Half of the crest cycle in shell.css (.school-mark): each crest shows this long. */
const EACH_MS = 5000;

export function alternateFavicon(): void {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (link === null || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let shown = 0;
  window.setInterval(() => {
    shown = (shown + 1) % ICONS.length;
    link.href = ICONS[shown] ?? link.href;
  }, EACH_MS);
}
