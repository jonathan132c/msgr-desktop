// MSGR-17.11-DESKTOP: the nightly GitHub Actions workflow runs the unit-test suite only, as its gate.
// String-level reading of the committed .github/workflows/nightly.yml (no YAML dependency): triggers are
// schedule + workflow_dispatch only, ONE job, no UI / end-to-end / Electron-driving step, the Electron binary is
// never downloaded, and nothing defeats the unit step's nonzero exit. violations() is also run against mutated
// copies so the matcher itself is shown to go red. MSGR_NIGHTLY_WORKFLOW overrides the path (the pre-fix red
// producer, test/fixtures/ci/prefix-red-msgr-17-11-desktop.mjs, points it at the base tree's absent file).
// MSGR-11.183-DESKTOP (N1/N2): the job carries timeout-minutes: 30 and concurrency keeps cancel-in-progress: false;
// its pre-fix red producer is test/fixtures/ci/prefix-red-msgr-11-183-desktop.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const override = process.env.MSGR_NIGHTLY_WORKFLOW;
const workflowPath = override ? (isAbsolute(override) ? override : join(root, override)) : join(root, '.github/workflows/nightly.yml');

// Anything that would drive a UI, launch Electron or run the board's probes / layout / transcript bench.
const uiPattern = /probe|layout|bench:transcript|e2e|end-to-end|ui-test|playwright|xvfb|electron/i;

const lines = (text) => text.split(/\r?\n/).filter((line) => !/^\s*(#|$)/.test(line)).map((line) => line.replace(/\s+#.*$/, ''));

// The lines under a top-level key, up to the next top-level key.
function block(text, key) {
  const all = lines(text);
  const start = all.findIndex((line) => line === `${key}:` || line.startsWith(`${key}: `));
  if (start < 0) return null;
  const rest = all.slice(start + 1);
  const end = rest.findIndex((line) => /^\S/.test(line));
  return [all[start], ...(end < 0 ? rest : rest.slice(0, end))];
}

export function violations(text) {
  const found = [];
  const on = block(text, 'on');
  if (!on) found.push('no on: block');
  else {
    if (!on.some((line) => /^ {2}schedule:\s*$/.test(line)) || !on.some((line) => /^\s+- cron: '[^']+'$/.test(line))) found.push('no schedule cron');
    if (!on.some((line) => /^ {2}workflow_dispatch:/.test(line))) found.push('no workflow_dispatch');
    for (const trigger of ['push', 'pull_request', 'pull_request_target', 'workflow_run']) {
      if (on.some((line) => new RegExp(`^ {2}${trigger}:`).test(line))) found.push(`trigger ${trigger}`);
    }
  }
  const permissions = block(text, 'permissions');
  if (!permissions || permissions.length !== 2 || permissions[1].trim() !== 'contents: read') found.push('permissions not exactly contents: read');
  const jobs = block(text, 'jobs');
  if (!jobs) return [...found, 'no jobs: block'];
  const jobIds = jobs.filter((line) => /^ {2}[\w-]+:\s*$/.test(line)).map((line) => line.trim().slice(0, -1));
  if (jobIds.length !== 1) found.push(`expected one job, found ${jobIds.length}`);
  for (const id of jobIds) if (uiPattern.test(id)) found.push(`UI job ${id}`);
  const values = (field) => jobs.map((line) => line.match(new RegExp(`^\\s+(?:- )?${field}:\\s*(.*)$`))).filter(Boolean).map((m) => m[1].trim());
  for (const value of [...values('name'), ...values('run'), ...values('uses')]) if (uiPattern.test(value)) found.push(`UI step ${value}`);
  const runs = values('run');
  if (runs.some((value) => value === '|' || value === '>')) found.push('multi-line run');
  if (!runs.includes('npm ci --ignore-scripts')) found.push('install is not npm ci --ignore-scripts');
  if (runs.filter((value) => value === 'npm run check').length !== 1) found.push('unit gate npm run check missing');
  if (runs.length !== 2) found.push(`expected two run steps (install, unit gate), found ${runs.length}`);
  for (const value of runs) if (/\|\||;|&/.test(value)) found.push(`run line may hide an exit code: ${value}`);
  if (jobs.some((line) => /^\s+(?:- )?(continue-on-error|if):/.test(line))) found.push('a step or job may skip or ignore the gate');
  const uses = values('uses');
  if (uses.join(' ') !== 'actions/checkout@v4 actions/setup-node@v4') found.push(`actions ${uses.join(' ')}`);
  if (!jobs.some((line) => line.trim() === "node-version: '22'") || !jobs.some((line) => line.trim() === 'cache: npm')) found.push('setup-node is not node 22 with npm cache');
  // MSGR-11.183 N1: a hung runner ends at 30 minutes, not GitHub's 360-minute default.
  if (jobs.filter((line) => /^ {4}timeout-minutes: 30$/.test(line)).length !== 1) found.push('unit-tests job has no timeout-minutes: 30');
  // MSGR-11.183 N2: a manual dispatch queues behind the running scheduled nightly instead of cancelling it.
  const concurrency = block(text, 'concurrency');
  if (!concurrency || !concurrency.some((line) => /^ {2}cancel-in-progress: false$/.test(line))) found.push('concurrency does not keep the running nightly (cancel-in-progress: false)');
  return found;
}

test('MSGR-17.11 the nightly workflow file is committed', () => {
  assert.ok(existsSync(workflowPath), `missing ${workflowPath.split(root).join('<repo>/')}`);
});

test('MSGR-17.11 the nightly runs on schedule / workflow_dispatch only, one unit-test job gating the run, no UI step', () => {
  const text = readFileSync(workflowPath, 'utf8');
  assert.deepEqual(violations(text), []);
  assert.match(text, /^jobs:\n {2}unit-tests:\n {4}runs-on: ubuntu-latest$/m);
  assert.doesNotMatch(text, /electron\/install\.js/, 'the Electron binary is never downloaded on the runner');
});

test('MSGR-11.183 N1/N2 timeout-minutes bounds the unit-tests job and a manual dispatch no longer cancels the running scheduled nightly', () => {
  const text = readFileSync(workflowPath, 'utf8');
  assert.deepEqual(violations(text), []);
  assert.match(text, /^ {4}timeout-minutes: 30$/m, 'N1: the unit-tests job is bounded');
  assert.match(text, /^ {2}cancel-in-progress: false$/m, 'N2: a dispatch queues instead of cancelling');
});

test('MSGR-17.11 the matcher goes red on a UI step, a second job, a PR trigger or a defeated gate', () => {
  const text = readFileSync(workflowPath, 'utf8');
  const step = '      - name: Unit tests\n        run: npm run check';
  assert.ok(text.includes(step), 'the unit-gate step the mutations edit');
  const mutations = {
    probe: text.replace(step, `${step}\n      - name: Launch probe\n        run: npm run probe`),
    layout: text.replace(step, `${step}\n      - run: npm run layout`),
    electron: text.replace(step, `${step}\n      - run: node node_modules/electron/install.js`),
    job: `${text}\n  ui-tests:\n    runs-on: macos-latest\n    steps:\n      - run: npm run check\n`,
    push: text.replace('  workflow_dispatch: {}', '  workflow_dispatch: {}\n  push:\n    branches: [main]'),
    orTrue: text.replace('run: npm run check', 'run: npm run check || true'),
    continueOnError: text.replace(step, `${step}\n        continue-on-error: true`),
    noGate: text.replace(step, ''),
    noDispatch: text.replace('  workflow_dispatch: {}\n', ''),
    scripts: text.replace('run: npm ci --ignore-scripts', 'run: npm ci'),
    noTimeout: text.replace(/^ {4}timeout-minutes: 30\n/m, ''),
    cancelTrue: text.replace('cancel-in-progress: false', 'cancel-in-progress: true'),
  };
  for (const [name, mutated] of Object.entries(mutations)) {
    assert.notEqual(mutated, text, `${name} mutation applied`);
    assert.notDeepEqual(violations(mutated), [], `${name} mutation must be refused`);
  }
});
