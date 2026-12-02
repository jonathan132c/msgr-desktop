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

// The quality gate's `update-branch` job (claude-quality-gate.yml) brings a behind pull request up to date before the
// suite runs: it merges the base into the branch, approves the pull_request run GitHub parks for that push (a
// workflow_dispatch run's checks never reach the PR's status rollup) and cancels itself; every refusal runs the suite as before. Pinned here, in the workflow test already in `npm run lint`,
// because a new test file would have to be listed in package.json, a digested launch source. This pins what would fail
// silently: the job is first, `build` waits for it unconditionally, it holds exactly three write scopes, never checks
// out pull request code, acts only on a same-repository pull_request run's first attempt, passes values through env
// and binds the update to the head it inspected.
const gateText = readFileSync(join(root, '.github/workflows/claude-quality-gate.yml'), 'utf8');
// Every reason the gate would not update a behind pull request safely; empty when it would. Line-based on purpose:
// it reads the committed text the way gate_contract.py does, so a reshaped job cannot pass by parsing differently.
const SCOPES = ['      actions: write', '      contents: write', '      pull-requests: write']
const GUARDS = ['[ "$EVENT" = pull_request ] || keep', '[ "$HEAD_REPO" = "$GH_REPO" ] || keep',
  '[ "$ATTEMPT" = 1 ] || keep', 'expected_head_sha="$HEAD_SHA"']

function topLevel(text, key) {
  const out = []
  let inside = false
  for (const line of text.split('\n')) {
    if (/^[A-Za-z_][\w-]*:/.test(line)) { inside = line.split(':')[0] === key; continue }
    if (inside) out.push(line)
  }
  return out
}

function jobNames(text) {
  return topLevel(text, 'jobs').filter((l) => /^ {2}[A-Za-z_][\w-]*:\s*$/.test(l)).map((l) => l.trim().replace(/:$/, ''))
}

function jobBlock(text, job) {
  const out = []
  let inside = false
  for (const line of topLevel(text, 'jobs')) {
    if (/^ {2}[A-Za-z_][\w-]*:/.test(line)) { inside = line.trim().replace(/:$/, '') === job; continue }
    if (inside) out.push(line)
  }
  return out
}

function permissions(block) {
  const out = []
  let inside = false
  for (const line of block) {
    if (/^ {4}[A-Za-z_][\w-]*:/.test(line)) { inside = line.trim() === 'permissions:'; continue }
    if (inside) out.push(line)
  }
  return out.sort()
}

function updateBranchProblems(text) {
  if (!jobNames(text).includes('update-branch')) return ['the gate has no update-branch job']
  const problems = []
  if (jobNames(text)[0] !== 'update-branch') problems.push('update-branch is not the first job')
  const job = jobBlock(text, 'update-branch')
  if (JSON.stringify(permissions(job)) !== JSON.stringify(SCOPES)) problems.push('update-branch permissions differ')
  if (job.some((l) => /^ {4}if:/.test(l))) problems.push('update-branch is conditional')
  const body = job.join('\n')
  if (body.includes('actions/checkout')) problems.push('update-branch checks out pull request code')
  for (const guard of GUARDS) if (!body.includes(guard)) problems.push(`update-branch lacks ${guard}`)
  if ((body.split('        run: |')[1] ?? '').includes('${{')) problems.push('update-branch interpolates an expression into its script')
  const build = jobBlock(text, 'build')
  if (!build.includes('    needs: [update-branch]')) problems.push('build does not wait for update-branch')
  if (build.some((l) => /^ {4}if:/.test(l))) problems.push('build is conditional')
  if (!body.includes('actions/runs/$id/approve')) problems.push('update-branch does not approve the parked pull_request run')
  // A workflow_dispatch run's checks never reach the pull request's status rollup, so the lane would see no CI.
  if (body.includes('gh workflow run')) problems.push('update-branch dispatches a run the pull request cannot see')
  return problems
}

test('the quality gate updates a behind pull request before its suite, and each guarded property goes red when lost', () => {
  assert.deepEqual(updateBranchProblems(gateText), []);
  const mutated = (old, replacement) => {
    assert.ok(gateText.includes(old), `fixture text missing: ${old}`);
    return updateBranchProblems(gateText.replace(old, replacement));
  };
  assert.ok(mutated('  update-branch:\n', '  update-branch-gone:\n').includes('the gate has no update-branch job'));
  assert.ok(mutated('jobs:\n  update-branch:\n', 'jobs:\n  first:\n    runs-on: ubuntu-latest\n  update-branch:\n').includes('update-branch is not the first job'));
  assert.ok(mutated('  update-branch:\n    # BEHIND', '  update-branch:\n    if: false\n    # BEHIND').includes('update-branch is conditional'));
  assert.ok(mutated('    needs: [update-branch]\n', '').includes('build does not wait for update-branch'));
  assert.ok(mutated('    needs: [update-branch]\n', '    needs: [update-branch]\n    if: false\n').includes('build is conditional'));
  assert.ok(mutated('    steps:\n      - name: Update a behind', '    steps:\n      - uses: actions/checkout@v4\n      - name: Update a behind').includes('update-branch checks out pull request code'));
  assert.ok(mutated('      actions: write\n', '      actions: write\n      packages: write\n').includes('update-branch permissions differ'));
  assert.ok(mutated('[ "$EVENT" = pull_request ] || keep', 'true').includes('update-branch lacks [ "$EVENT" = pull_request ] || keep'));
  assert.ok(mutated(`[ "$HEAD_REPO" = "$GH_REPO" ] || keep`, 'true').includes(`update-branch lacks [ "$HEAD_REPO" = "$GH_REPO" ] || keep`));
  assert.ok(mutated(`[ "$ATTEMPT" = 1 ] || keep`, 'true').includes(`update-branch lacks [ "$ATTEMPT" = 1 ] || keep`));
  assert.ok(mutated(`expected_head_sha="$HEAD_SHA"`, 'true').includes(`update-branch lacks expected_head_sha="$HEAD_SHA"`));
  assert.ok(mutated('keep() { echo', 'echo "${{ github.head_ref }}"\n          keep() { echo').includes('update-branch interpolates an expression into its script'));
  const dispatching = mutated('gh api -X POST "repos/$GH_REPO/actions/runs/$id/approve"', 'gh workflow run "$WORKFLOW_FILE" --ref "$HEAD_REF"');
  assert.ok(dispatching.includes('update-branch does not approve the parked pull_request run'));
  assert.ok(dispatching.includes('update-branch dispatches a run the pull request cannot see'));
});
