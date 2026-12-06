// Prompt 13: the Proprietor's screens load fast on a weak mobile connection, so the
// JavaScript they need stays under 200 KB compressed. Run after `vite build`; it reads
// Vite's manifest, follows the static imports from the app's entry and from every
// Proprietor page, gzips each file once and fails the build if the total is over budget.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const BUDGET = 200 * 1024;
const dist = join(import.meta.dirname, '..', 'dist');
const manifest = JSON.parse(readFileSync(join(dist, '.vite', 'manifest.json'), 'utf8'));

const PROPRIETOR_PAGES = [
  'index.html',
  'src/pages/proprietor/OverviewPage.tsx',
  'src/pages/proprietor/DrillPages.tsx',
  'src/pages/proprietor/SearchPages.tsx',
  'src/pages/proprietor/ThresholdsScreen.tsx',
  'src/pages/ApprovalsPage.tsx',
];

const files = new Set();
const visit = (key) => {
  const chunk = manifest[key];
  if (chunk === undefined) throw new Error(`${key} is not in the build manifest.`);
  if (files.has(chunk.file)) return;
  files.add(chunk.file);
  for (const imported of chunk.imports ?? []) visit(imported);
};
PROPRIETOR_PAGES.forEach(visit);

let total = 0;
const rows = [...files]
  .filter((file) => file.endsWith('.js'))
  .map((file) => {
    const size = gzipSync(readFileSync(join(dist, file)), { level: 9 }).length;
    total += size;
    return { file, size };
  })
  .sort((a, b) => b.size - a.size);

for (const { file, size } of rows)
  console.log(`${(size / 1024).toFixed(1).padStart(7)} KB  ${file}`);
const verdict = total <= BUDGET ? 'within' : 'OVER';
console.log(
  `${(total / 1024).toFixed(1).padStart(7)} KB  Proprietor's screens, ${verdict} the 200 KB budget`,
);
if (total > BUDGET) process.exit(1);
