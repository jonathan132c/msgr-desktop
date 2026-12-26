// MSGR-16.14-DESKTOP AC1 / AC4: the publish workflow (.github/workflows/release.yml) is wired to the release gate with no route around it. String-level reading
// of the committed file (no YAML dependency, as test/nightly-workflow.test.mjs): the matrix equals the installer's targets on native runners, every job that
// publishes needs the per-artifact and whole-release checks, the files uploaded are exactly the files `npm run release:check` re-checked, and nothing can skip,
// ignore or mask a check. violations() is also run against mutated copies so the matcher itself is shown to go red. The workflow cannot be RUN here: its
// execution on GitHub-hosted runners (including runner availability) is an observation after merge (docs/manual-tests.md MSGR-16.14-DESKTOP).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { importScript, subjectPath } from './fixtures/release/subject.mjs';
import { osFloors } from './probe/evidence.mjs';

const { installerTargets } = await importScript('installer.mjs');
const workflowPath = subjectPath('.github/workflows/release.yml');
const text = readFileSync(workflowPath, 'utf8');

const runnerOf = { 'darwin-arm64': 'macos-14', 'darwin-x64': 'macos-13', 'win32-x64': 'windows-latest', 'win32-arm64': 'windows-11-arm', 'linux-x64': 'ubuntu-22.04' };
const extOf = { 'darwin-arm64': 'dmg', 'darwin-x64': 'dmg', 'win32-x64': 'exe', 'win32-arm64': 'exe', 'linux-x64': 'deb' };
const lines = (source) => source.split(/\r?\n/).filter((line) => !/^\s*(#|$)/.test(line)).map((line) => line.replace(/\s+#.*$/, ''));
/** The lines under a top-level key, up to the next top-level key. */
function block(source, key) {
  const all = lines(source), start = all.findIndex((line) => line === `${key}:` || line.startsWith(`${key}: `));
  if (start < 0) return null;
  const rest = all.slice(start + 1), end = rest.findIndex((line) => /^\S/.test(line));
  return [all[start], ...(end < 0 ? rest : rest.slice(0, end))];
}
/** Job id -> its lines (the header excluded), in file order. */
function jobsOf(source) {
  const body = block(source, 'jobs') ?? [], out = new Map();
  let current = null;
  for (const line of body.slice(1)) {
    const header = /^ {2}([\w-]+):\s*$/.exec(line);
    if (header) { current = header[1]; out.set(current, []); } else if (current) out.get(current).push(line);
  }
  return out;
}
const valuesOf = (jobLines, field) => jobLines.map((line) => new RegExp(`^\\s+(?:- )?${field}:\\s*(.*)$`).exec(line)).filter(Boolean).map((m) => m[1].trim());
/** The matrix include entries of a job: [{target, runner, ext, ...}]. */
function matrixOf(jobLines) {
  const entries = [];
  for (const line of jobLines) {
    const start = /^ {10}- (\w+):\s*(.*)$/.exec(line), more = /^ {12}(\w+):\s*(.*)$/.exec(line);
    if (start) entries.push({ [start[1]]: start[2] }); else if (more && entries.length) entries.at(-1)[more[1]] = more[2];
  }
  return entries;
}
/** Every step's lines (from its `      - ` item up to the next step or job), in file order. */
function stepsOf(source) {
  const out = [];
  let current = null;
  for (const line of lines(source)) {
    if (/^ {6}- /.test(line)) { current = [line]; out.push(current); } else if (/^ {0,5}\S/.test(line)) current = null; else if (current) current.push(line);
  }
  return out;
}
const gate = 'npm run release:check -- --aggregate --artifacts dist-artifacts';
const identifiers = ['MSGR_MAC_SIGN_IDENTITY', 'MSGR_MAC_NOTARY_PROFILE', 'MSGR_APP_ID', 'MSGR_WIN_CERT_SHA1', 'MSGR_WIN_TIMESTAMP_URL', 'MSGR_DEB_SIGN_KEYID', 'MSGR_DEB_MAINTAINER'];

export function violations(source) {
  const found = [], jobs = jobsOf(source), all = lines(source).join('\n');
  const on = block(source, 'on');
  if (!on) found.push('no on: block');
  else {
    if (!on.some((line) => /^ {2}workflow_dispatch:/.test(line))) found.push('no workflow_dispatch');
    if (!on.some((line) => /^ {2}push:/.test(line)) || !on.some((line) => line.trim() === "- 'v*.*.*'")) found.push('no version-tag push trigger');
    for (const trigger of ['pull_request', 'pull_request_target', 'schedule', 'workflow_run']) if (on.some((line) => new RegExp(`^ {2}${trigger}:`).test(line))) found.push(`trigger ${trigger}`);
  }
  const permissions = block(source, 'permissions');
  if (!permissions || permissions.length !== 2 || permissions[1].trim() !== 'contents: read') found.push('top-level permissions are not exactly contents: read');
  if (JSON.stringify([...jobs.keys()]) !== JSON.stringify(['package', 'release-check', 'release-gate', 'publish'])) found.push(`jobs are ${[...jobs.keys()].join(', ')}`);
  for (const [id, body] of jobs) {
    if (!body.some((line) => line === '    environment: release')) found.push(`${id} is not in the protected release environment`);
    const own = body.findIndex((line) => /^ {4}permissions:\s*$/.test(line));
    if (id === 'publish' ? own < 0 || body[own + 1] !== '      contents: write' : own >= 0) found.push(`${id} permissions`);
    if (body.some((line) => /^ {4}(if|continue-on-error):/.test(line))) found.push(`${id} job is conditional or ignores failure`);
  }
  // No step or job anywhere may skip, ignore or mask a check.
  if (lines(source).some((line) => /^\s+(?:- )?(continue-on-error|if):/.test(line))) found.push('a step or job may skip or ignore a check');
  if (/\|\|\s*true|always\(\)|failure\(\)|cancelled\(\)|success\(\)/.test(all)) found.push('a condition or masked exit');
  const runs = lines(source).map((line) => /^\s+(?:- )?run:\s*(.*)$/.exec(line)).filter(Boolean).map((m) => m[1].trim());
  for (const value of runs) {
    if (value === '|' || value === '>' || value === '') found.push('multi-line run');
    if (/\|\||;|&/.test(value)) found.push(`run line may hide an exit code: ${value}`);
    if (/\$\{\{(?!\s*matrix\.)/.test(value)) found.push(`run line interpolates a non-matrix expression: ${value}`);
    if (/^npm ci/.test(value) && value !== 'npm ci --ignore-scripts') found.push('install is not npm ci --ignore-scripts');
  }
  const uses = lines(source).map((line) => /^\s+- uses:\s*(.*)$/.exec(line)).filter(Boolean).map((m) => m[1].trim());
  // The four first-party actions, by major tag or (preferably) by a full 40-hex commit SHA; a branch or a short SHA is mutable or ambiguous.
  for (const used of uses) if (!/^actions\/(checkout|setup-node|upload-artifact|download-artifact)@(v4|[0-9a-f]{40})$/.test(used)) found.push(`action ${used}`);
  if (!/node-version: '22'/.test(all)) found.push('setup-node is not node 22');
  // The matrix: the installer's five targets on native runners, identical in the two matrix jobs.
  const packageMatrix = matrixOf(jobs.get('package') ?? []), checkMatrix = matrixOf(jobs.get('release-check') ?? []);
  const expected = Object.keys(installerTargets).map((target) => ({ target, runner: runnerOf[target], ext: extOf[target] }));
  for (const [id, matrix] of [['package', packageMatrix], ['release-check', checkMatrix]]) {
    if (JSON.stringify(matrix.map(({ target, runner, ext }) => ({ target, runner, ext }))) !== JSON.stringify(expected)) found.push(`${id} matrix is not the installer's targets on native runners`);
  }
  if (packageMatrix.some((entry) => !/^MSGR_(EVIDENCE|MANIFEST)_[A-Z0-9_]+_B64$/.test(entry.evidence_secret ?? '') || !/^MSGR_MANIFEST_[A-Z0-9_]+_B64$/.test(entry.manifest_secret ?? ''))) found.push('package matrix secrets');
  const pkg = jobs.get('package') ?? [], check = jobs.get('release-check') ?? [], gateJob = jobs.get('release-gate') ?? [], publish = jobs.get('publish') ?? [];
  const pkgRuns = valuesOf(pkg, 'run');
  const order = ['npm ci --ignore-scripts', 'node node_modules/electron/install.js', 'npm run installer -- ${{ matrix.target }}'].map((value) => pkgRuns.indexOf(value));
  if (order.some((i) => i < 0) || order.some((i, n) => n > 0 && i < order[n - 1])) found.push('package job does not install, fetch Electron, then run the installer for its own target');
  if (!pkg.includes('    runs-on: ${{ matrix.runner }}') || !check.includes('    runs-on: ${{ matrix.runner }}')) found.push('a matrix job does not run on its matrix runner');
  // release-check: the SAME target's artifact, evidence and manifest, downloaded from the package job, on its native runner.
  if (!check.includes('    needs: [package]')) found.push('release-check does not need package');
  const checkRun = valuesOf(check, 'run').find((value) => value.startsWith('npm run release:check'));
  const dir = 'dist-artifacts/${{ matrix.target }}';
  if (checkRun !== `npm run release:check -- --target \${{ matrix.target }} --artifact ${dir}/messenger-desktop-*-\${{ matrix.target }}.\${{ matrix.ext }} --evidence ${dir}/\${{ matrix.target }}-evidence.signed.json --manifest ${dir}/\${{ matrix.target }}-update-manifest.json`) {
    found.push('release-check does not check the same target\'s exact downloaded artifact, evidence and manifest');
  }
  if (!check.includes('          name: ${{ matrix.target }}') || !check.includes(`          path: ${dir}`)) found.push('release-check does not download its own target\'s artifact');
  if (!pkg.some((line) => line.trim() === 'name: ${{ matrix.target }}')) found.push('package does not upload its artifact under its target name');
  // The whole-release gate, and publish behind BOTH checks, re-checking exactly what it uploads.
  if (!gateJob.includes('    needs: [release-check]') || !valuesOf(gateJob, 'run').includes(gate)) found.push('release-gate does not need release-check and run the aggregate gate');
  if (!publish.includes('    needs: [release-check, release-gate]')) found.push('publish does not need release-check and release-gate');
  const publishRuns = valuesOf(publish, 'run'), checkAt = publishRuns.indexOf(gate), uploadAt = publishRuns.findIndex((value) => value.startsWith('gh release upload'));
  if (checkAt < 0 || uploadAt < 0 || checkAt > uploadAt) found.push('publish does not re-check the exact files before uploading them');
  if (publishRuns[uploadAt] !== 'gh release upload "$RELEASE_TAG" dist-artifacts/*/messenger-desktop-*') found.push('publish uploads something other than the re-checked artifacts');
  if (publishRuns.filter((value) => value.startsWith('gh ')).length !== 1) found.push('publish runs another gh command');
  if (!publish.some((line) => line.trim() === 'path: dist-artifacts') || !gateJob.some((line) => line.trim() === 'path: dist-artifacts')) found.push('the gate and publish do not use the same downloaded directory');
  if (lines(source).filter((line) => /gh release/.test(line)).length !== 1) found.push('release commands outside publish');
  // Identifiers and the policy come only from protected secrets; the policy is never a repository path.
  for (const name of identifiers) {
    const bound = lines(source).filter((line) => new RegExp(`^\\s+${name}:`).test(line));
    if (bound.length === 0 || bound.some((line) => line.trim() !== `${name}: \${{ secrets.${name} }}`)) found.push(`${name} is not taken from secrets`);
  }
  // Every release:check step binds every signing identifier: the check re-derives each target's identifier shapes (the aggregate for all five
  // targets), so a step without them is signing-identity-absent for every target and the gate could never pass, however complete the evidence.
  const checkSteps = stepsOf(source).filter((step) => step.some((line) => /^\s+(?:- )?run:\s*npm run release:check\b/.test(line)));
  if (checkSteps.length !== 3) found.push(`${checkSteps.length} release:check steps, not 3`);
  for (const step of checkSteps) {
    const missing = identifiers.filter((name) => !step.some((line) => line.trim() === `${name}: \${{ secrets.${name} }}`));
    if (missing.length) found.push(`a release:check step lacks ${missing.join(', ')}`);
  }
  // The tag the upload names is the tag both aggregate checks were given: scripts/release-check.mjs refuses (tag-mismatch) a tag that is not
  // v<package version> or does not resolve to the checked-out HEAD, so checked artifacts cannot be attached to another commit's or version's release.
  const tagExpr = '${{ inputs.tag || github.ref_name }}';
  const aggregateSteps = checkSteps.filter((step) => step.some((line) => line.trim() === `run: ${gate}`));
  if (aggregateSteps.length !== 2 || aggregateSteps.some((step) => !step.some((line) => line.trim() === `MSGR_RELEASE_TAG: ${tagExpr}`))) found.push('an aggregate release:check step does not bind MSGR_RELEASE_TAG to the release tag');
  const uploadStep = stepsOf(source).find((step) => step.some((line) => /^\s+(?:- )?run:\s*gh release upload\b/.test(line)));
  if (!uploadStep || !uploadStep.some((line) => line.trim() === `RELEASE_TAG: ${tagExpr}`)) found.push('the upload does not name the tag the gate checked');
  const tagEnv = lines(source).filter((line) => /^\s+(?:MSGR_)?RELEASE_TAG:/.test(line));
  if (tagEnv.length !== 3 || tagEnv.some((line) => line.split(': ').slice(1).join(': ') !== tagExpr)) found.push('a release tag binding differs from the one the upload names');
  // Resolving the tag needs the tags: both aggregate jobs check out the full history (fetch-depth: 0 fetches every tag).
  for (const id of ['release-gate', 'publish']) if (!(jobs.get(id) ?? []).some((line) => line.trim() === 'fetch-depth: 0')) found.push(`${id} does not fetch the tags it resolves`);
  // MSGR-11.295-DESKTOP nit 3: the publish job holds a write-scoped token, so its checkout must not persist it into .git/config for the later npm steps.
  const checkoutAt = publish.findIndex((line) => /^ {6}- uses: actions\/checkout@/.test(line)), checkoutEnd = publish.findIndex((line, i) => i > checkoutAt && /^ {6}- /.test(line));
  const checkoutStep = checkoutAt < 0 ? [] : publish.slice(checkoutAt, checkoutEnd < 0 ? undefined : checkoutEnd);
  if (!checkoutStep.some((line) => line.trim() === 'persist-credentials: false')) found.push('publish checkout persists its write-scoped token');
  const policyEnv = lines(source).filter((line) => /^\s+MSGR_RELEASE_POLICY:/.test(line));
  if (policyEnv.length !== 3 || policyEnv.some((line) => line.trim() !== 'MSGR_RELEASE_POLICY: ${{ runner.temp }}/release-policy.json')) found.push('MSGR_RELEASE_POLICY is not a runner-temp file');
  const policyWrites = runs.filter((value) => value.includes('release-policy.json'));
  if (policyWrites.length !== 3 || policyWrites.some((value) => value !== 'printf \'%s\' "$RELEASE_POLICY_B64" | base64 --decode > "$RUNNER_TEMP/release-policy.json"')) found.push('the policy file is not written from the secret');
  if (lines(source).some((line) => /^\s+RELEASE_POLICY_B64:/.test(line) && line.trim() !== 'RELEASE_POLICY_B64: ${{ secrets.MSGR_RELEASE_POLICY_B64 }}')) found.push('the policy secret is not MSGR_RELEASE_POLICY_B64');
  if (/MSGR_RELEASE_POLICY[^\n]*\bgithub\.workspace|release-policy\.json[^\n]*\bgithub\.workspace/.test(all)) found.push('a policy path inside the workspace');
  if (!/^ {10}MSGR_RELEASE_CONFIG: \$\{\{ runner\.temp \}\}\/release-config\.json$/m.test(all)) found.push('the release configuration is not a runner-temp file');
  return found;
}

test('MSGR-16.14 the release workflow is committed and violates none of the pinned rules', () => {
  assert.deepEqual(violations(text), []);
  assert.match(text, /^name: Release$/m);
});

test('MSGR-16.14 AC1 the package matrix is the installer\'s five targets on native runners and runs the installer for its own target', () => {
  const jobs = jobsOf(text), matrix = matrixOf(jobs.get('package'));
  assert.deepEqual(matrix.map((entry) => entry.target), Object.keys(installerTargets));
  assert.deepEqual(matrix.map((entry) => entry.target).sort(), osFloors.flatMap((floor) => floor.reports).map((report) => report.replace(/\.json$/, '')).sort(), 'the OS floors the probe reports');
  for (const entry of matrix) {
    assert.equal(entry.runner, runnerOf[entry.target], entry.target);
    assert.equal(entry.ext, extOf[entry.target]);
    assert.ok(entry.runner.split('-')[0] === { darwin: 'macos', win32: 'windows', linux: 'ubuntu' }[entry.target.split('-')[0]], `${entry.target} runs on its own OS`);
  }
  assert.deepEqual(matrixOf(jobs.get('release-check')).map(({ target, runner, ext }) => ({ target, runner, ext })), matrix.map(({ target, runner, ext }) => ({ target, runner, ext })), 'the check runs on the packaging runner');
  assert.ok(valuesOf(jobs.get('package'), 'run').includes('npm run installer -- ${{ matrix.target }}'));
  assert.ok(!/MSGR_RELEASE_CONFIG_B64: [^$]/.test(text) && !/-----BEGIN/.test(text), 'no key or configuration material in the file');
});

test('MSGR-16.14 AC4 publish needs both checks, re-checks the files it uploads, and nothing can skip, ignore or mask the gate', () => {
  const jobs = jobsOf(text), publish = jobs.get('publish');
  assert.ok(publish.includes('    needs: [release-check, release-gate]'));
  assert.deepEqual(valuesOf(publish, 'run').filter((v) => v.startsWith('npm run release:check')), [gate]);
  assert.ok(!/continue-on-error|\bif:|always\(\)|\|\|/.test(lines(text).join('\n').replace(/\$\{\{[^}]*\}\}/g, '')), 'no skip / ignore / mask route anywhere');
  for (const job of jobs.values()) assert.ok(!job.some((line) => /^ {4}(if|continue-on-error):/.test(line)));
});

test('MSGR-16.14 AC4 the matcher goes red on every way to skip, ignore, mask or redirect the gate', () => {
  const gateStep = '        run: npm run release:check -- --aggregate --artifacts dist-artifacts';
  assert.ok(text.includes(gateStep), 'the gate step the mutations edit');
  const mutations = {
    continueOnError: text.replace(gateStep, `${gateStep}\n        continue-on-error: true`),
    ifAlways: text.replace('    needs: [release-check, release-gate]\n', '    needs: [release-check, release-gate]\n    if: always()\n'),
    stepIf: text.replace('      - name: Release gate\n', '      - name: Release gate\n        if: always()\n'),
    droppedNeed: text.replace('    needs: [release-check, release-gate]', '    needs: [release-check]'),
    gateNeedsDropped: text.replace('    needs: [release-check]\n    runs-on: ubuntu-22.04', '    needs: [package]\n    runs-on: ubuntu-22.04'),
    orTrue: text.replace(gateStep, `${gateStep} || true`),
    semicolon: text.replace(gateStep, `${gateStep}; echo done`),
    background: text.replace(gateStep, `${gateStep} &`),
    multiLine: text.replace(gateStep, '        run: |\n          npm run release:check -- --aggregate --artifacts dist-artifacts'),
    uploadUnbound: text.replace('dist-artifacts/*/messenger-desktop-*', 'out/installer/*'),
    noRecheck: text.replace(/ {6}- name: Re-check the exact files to upload\n(?: {8}.*\n)+?(?= {6}- )/, ''),
    gateWithoutIdentifiers: text.replace(/(- name: Release gate\n(?: {8}.*\n)*? {10}MSGR_RELEASE_POLICY: .*\n)(?: {10}MSGR_(?:MAC|APP|WIN|DEB)_.*\n)+/, '$1'),
    recheckWithoutWinIdentity: text.replace(/(- name: Re-check the exact files to upload\n(?: {8}.*\n)*?) {10}MSGR_WIN_CERT_SHA1: .*\n/, '$1'),
    otherArtifact: text.replace('--artifact dist-artifacts/${{ matrix.target }}/messenger-desktop', '--artifact out/installer/messenger-desktop'),
    scriptedInstall: text.replace('run: npm ci --ignore-scripts', 'run: npm ci'),
    policyFromRepo: text.replace('MSGR_RELEASE_POLICY: ${{ runner.temp }}/release-policy.json', 'MSGR_RELEASE_POLICY: release-policy.json'),
    policyFromWorkspace: text.replaceAll('MSGR_RELEASE_POLICY: ${{ runner.temp }}/release-policy.json', 'MSGR_RELEASE_POLICY: ${{ github.workspace }}/release-policy.json'),
    skippedTarget: text.replace('          - target: win32-arm64\n            runner: windows-11-arm\n            ext: exe\n            evidence_secret: MSGR_EVIDENCE_WIN32_ARM64_B64\n            manifest_secret: MSGR_MANIFEST_WIN32_ARM64_B64\n', ''),
    foreignRunner: text.replace('runner: windows-11-arm', 'runner: ubuntu-22.04'),
    literalIdentity: text.replace('MSGR_WIN_CERT_SHA1: ${{ secrets.MSGR_WIN_CERT_SHA1 }}', 'MSGR_WIN_CERT_SHA1: 0123456789abcdef0123456789abcdef01234567'),
    topWrite: text.replace('permissions:\n  contents: read', 'permissions:\n  contents: write'),
    prTrigger: text.replace('  workflow_dispatch:\n', '  pull_request:\n  workflow_dispatch:\n'),
    unpinnedAction: text.replace('actions/download-artifact@v4', 'actions/download-artifact@main'),
    shortShaAction: text.replace('actions/download-artifact@v4', 'actions/download-artifact@0123abc'),
    recheckWithoutTag: text.replace(/(- name: Re-check the exact files to upload\n(?: {8}.*\n)*?) {10}MSGR_RELEASE_TAG: .*\n/, '$1'),
    gateWithoutTag: text.replace(/(- name: Release gate\n(?: {8}.*\n)*?) {10}MSGR_RELEASE_TAG: .*\n/, '$1'),
    gateOtherTag: text.replace(/(- name: Release gate\n(?: {8}.*\n)*? {10}MSGR_RELEASE_TAG: ).*\n/, '$1${{ github.ref_name }}\n'),
    uploadOtherTag: text.replace('RELEASE_TAG: ${{ inputs.tag || github.ref_name }}\n        run: gh release upload', 'RELEASE_TAG: ${{ inputs.tag }}\n        run: gh release upload'),
    publishWithoutTags: text.replace(/(\n {2}publish:\n(?:.*\n)*?) {10}fetch-depth: 0\n/, '$1'),
    publishPersistsCredentials: text.replace(/(\n {2}publish:\n(?:.*\n)*?) {10}persist-credentials: false\n/, '$1'),
    publishPersistsTrue: text.replace(/(\n {2}publish:\n(?:.*\n)*? {10})persist-credentials: false\n/, '$1persist-credentials: true\n'),
    extraUpload:text.replace('dist-artifacts/*/messenger-desktop-*\n', 'dist-artifacts/*/messenger-desktop-* out/installer/evil\n'),
  };
  for (const [name, mutated] of Object.entries(mutations)) {
    assert.notEqual(mutated, text, `${name} mutation applied`);
    assert.notDeepEqual(violations(mutated), [], `${name} mutation must be refused`);
  }
  assert.ok(Object.keys(mutations).length >= 20);
});

test('MSGR-16.14 a full 40-hex commit SHA pin of the same four actions is accepted (a trailing `# v4` comment included)', () => {
  const sha = '0123456789abcdef0123456789abcdef01234567';
  let pinned = text;
  for (const action of ['checkout', 'setup-node', 'upload-artifact', 'download-artifact']) pinned = pinned.replaceAll(`actions/${action}@v4`, `actions/${action}@${sha} # v4`);
  assert.notEqual(pinned, text);
  assert.deepEqual(violations(pinned), []);
  assert.notDeepEqual(violations(pinned.replace(`actions/checkout@${sha}`, 'evil/checkout@' + sha)), [], 'only the four first-party actions');
});

test('MSGR-16.14 both aggregate checks bind MSGR_RELEASE_TAG with the exact expression the upload step names, and both aggregate jobs fetch the tags', () => {
  const expr = '${{ inputs.tag || github.ref_name }}';
  const steps = stepsOf(text);
  const aggregate = steps.filter((step) => step.some((line) => line.trim() === `run: ${gate}`));
  assert.equal(aggregate.length, 2);
  for (const step of aggregate) assert.ok(step.some((line) => line.trim() === `MSGR_RELEASE_TAG: ${expr}`), step[0]);
  const upload = steps.find((step) => step.some((line) => line.trim().startsWith('run: gh release upload')));
  assert.ok(upload.some((line) => line.trim() === `RELEASE_TAG: ${expr}`));
  const jobs = jobsOf(text);
  for (const id of ['release-gate', 'publish']) assert.ok(jobs.get(id).some((line) => line.trim() === 'fetch-depth: 0'), id);
});

test('MSGR-16.14 the workflow holds no secret material and reads every signing identifier and the policy from protected secrets', () => {
  for (const name of identifiers) assert.equal(lines(text).filter((line) => new RegExp(`^\\s+${name}:`).test(line)).every((line) => line.trim() === `${name}: \${{ secrets.${name} }}`), true, name);
  assert.ok(!/BEGIN [A-Z ]*KEY|ghp_|AKIA/.test(text));
  assert.match(text, /RELEASE_POLICY_B64: \$\{\{ secrets\.MSGR_RELEASE_POLICY_B64 \}\}/);
  assert.match(text, /environment: release/);
});
