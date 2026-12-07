// Prompt 13: the Proprietor's screens load fast on a weak mobile connection, so the
// JavaScript they need stays under 200 KB compressed. Run after `vite build`; it reads
// Vite's manifest, follows the static imports from the app's entry and from every
// Proprietor page, gzips each file once and fails the build if the total is over budget.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { dist, proprietorFiles } from './proprietor-files.mjs';

const BUDGET = 200 * 1024;
const files = proprietorFiles();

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
