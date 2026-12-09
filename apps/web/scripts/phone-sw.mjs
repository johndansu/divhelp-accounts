// Two offline lists (John, 7 Dec 2026). Office PCs register sw.js, made by vite-plugin-pwa,
// which keeps every file so the PC opens, saves and prints with no internet. Every other
// browser (the Proprietor's phone, an Admin's laptop) registers sw-phone.js, made here after
// `vite build`: only the app's frame, the brand fonts, the crests and icons, and the files the
// Proprietor's screens load. It leaves out the PC's database engine and the PDF fonts.
// The build fails if either list is wrong.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { generateSW } from 'workbox-build';
import { dist, proprietorFiles } from './proprietor-files.mjs';

const OFFICE_ONLY = /sqlite|IBMPlex|\.wasm$/;
const screens = proprietorFiles();

const keep = (url) => {
  if (OFFICE_ONLY.test(url)) return false;
  if (!url.startsWith('assets/')) return true; // index.html, icons, crests
  return screens.has(url) || url.endsWith('.woff2');
};

const { count, size, warnings } = await generateSW({
  swDest: join(dist, 'sw-phone.js'),
  globDirectory: dist,
  globPatterns: ['**/*.{js,css,html,woff2,png}'],
  globIgnores: ['sw.js', 'sw-phone.js', 'workbox-*.js', 'registerSW.js'],
  manifestTransforms: [
    async (entries) => ({ manifest: entries.filter((entry) => keep(entry.url)), warnings: [] }),
  ],
  // The same behaviour as sw.js: a new version takes over at once, old caches are removed,
  // and every page address opens the app.
  skipWaiting: true,
  clientsClaim: true,
  cleanupOutdatedCaches: true,
  navigateFallback: 'index.html',
  mode: 'production',
  sourcemap: false,
});
for (const warning of warnings) console.warn(warning);

const listed = (file) =>
  [...readFileSync(join(dist, file), 'utf8').matchAll(/url:"([^"]+)"/g)].map((match) => match[1]);
const phone = listed('sw-phone.js');
const office = listed('sw.js');
const kb = (urls) =>
  Math.round(urls.reduce((total, url) => total + statSync(join(dist, url)).size, 0) / 1024);

const problems = [
  ...phone.filter((url) => OFFICE_ONLY.test(url)).map((url) => `the phone list has ${url}`),
  ...['index.html', ...screens]
    .filter((url) => !phone.includes(url))
    .map((url) => `the phone list is missing ${url}`),
  ...(office.some((url) => url.endsWith('.wasm'))
    ? []
    : ['the office list is missing the database engine (.wasm)']),
  // Receipts and payslips are saved as PDFs with no internet (docs/10).
  ...(office.filter((url) => /IBMPlexSans-.*\.ttf$/.test(url)).length === 2
    ? []
    : ['the office list is missing the PDF fonts (.ttf)']),
];
console.log(
  `Offline lists: office PCs ${office.length} files, ${kb(office)} KB; ` +
    `other browsers ${count} files, ${Math.round(size / 1024)} KB`,
);
if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
