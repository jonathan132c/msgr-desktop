// The gate's test runner (.claude/gate-plan.json; run after `npm run build`, tests import dist/).
//   node scripts/gate/node-test.mjs              every test/*.test.mjs (phase `test`: hosted CI, nightly)
//   node scripts/gate/node-test.mjs <files...>   exactly those files (the lane's narrow `test-changed` row)
// None of these boot Electron: `*-ui` tests drive DOM fixtures and the layout checks read committed reports.
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const files = args.length ? args
  : readdirSync('test').filter((n) => n.endsWith('.test.mjs')).sort().map((n) => `test/${n}`);
if (!files.length) { console.error('node-test: no test files selected'); process.exit(1); }
const run = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(run.status ?? 1);
