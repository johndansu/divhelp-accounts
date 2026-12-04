import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderSyncManifest } from './manifest.js';

// pnpm --filter @divhelp/api sync:manifest: rewrites the PCs' table list after a schema change.
const target = resolve(__dirname, '../../../../packages/shared/src/sync-tables.ts');
writeFileSync(target, renderSyncManifest());
console.log(`Wrote ${target}`);
