// Dev server: compile with TypeScript 7's tsc, then rerun the API when the output changes.
// We do not use `nest start --watch`: @nestjs/cli bundles its own TypeScript 6 compiler.
import { spawn, spawnSync } from 'node:child_process';

const project = ['-p', 'tsconfig.build.json'];
// shell: true so Windows finds tsc.cmd in node_modules/.bin.
const shell = process.platform === 'win32';

const first = spawnSync('tsc', project, { stdio: 'inherit', shell });
if (first.status !== 0) process.exit(first.status ?? 1);

const children = [
  spawn('tsc', [...project, '--watch', '--preserveWatchOutput'], { stdio: 'inherit', shell }),
  // The API reads DATABASE_URL and the rest from the repo's .env.
  spawn(process.execPath, ['--env-file-if-exists=../../.env', '--watch', 'dist/main.js'], {
    stdio: 'inherit',
  }),
];

function stop() {
  for (const child of children) child.kill();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
