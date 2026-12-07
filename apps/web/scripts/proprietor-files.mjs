// The files the Proprietor's screens load: the app's entry and every Proprietor page, with
// everything they import statically. Read from Vite's build manifest. Used by
// check-bundle.mjs (the 200 KB budget) and phone-sw.mjs (what a phone keeps).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const dist = join(import.meta.dirname, '..', 'dist');

export const PROPRIETOR_PAGES = [
  'index.html',
  'src/pages/proprietor/OverviewPage.tsx',
  'src/pages/proprietor/DrillPages.tsx',
  'src/pages/proprietor/SearchPages.tsx',
  'src/pages/proprietor/ThresholdsScreen.tsx',
  'src/pages/ApprovalsPage.tsx',
];

export function readManifest() {
  return JSON.parse(readFileSync(join(dist, '.vite', 'manifest.json'), 'utf8'));
}

/** Every JavaScript and CSS file the pages need, as paths under dist. */
export function proprietorFiles(manifest = readManifest()) {
  const files = new Set();
  const visit = (key) => {
    const chunk = manifest[key];
    if (chunk === undefined) throw new Error(`${key} is not in the build manifest.`);
    if (files.has(chunk.file)) return;
    files.add(chunk.file);
    for (const css of chunk.css ?? []) files.add(css);
    for (const imported of chunk.imports ?? []) visit(imported);
  };
  PROPRIETOR_PAGES.forEach(visit);
  return files;
}
