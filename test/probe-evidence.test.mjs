// Gate side of the launch evidence (MSGR-12.1-DESKTOP): `npm run check` cannot boot Electron (installs use
// --ignore-scripts, so no runtime is downloaded), so it verifies the RETAINED per-OS reports `npm run probe`
// wrote instead. A report counts only if it passed every required check AND its source digest matches the code
// being gated: change any launch source without re-running the probe and this suite goes red.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { launchDigest, launchSources, osFloors, redact, reportName, reportsDir as reportsBase, repoRoot, requiredChecks, ticket } from './probe/evidence.mjs';
import { digestDir } from './evidence-dir.mjs';

const pkg = JSON.parse(await readFile(new URL('package.json', repoRoot), 'utf8'));
// Only the current launch digest's <digest16>/ directory counts: a report for any other sources is simply not read.
const digest = await launchDigest(), reportsDir = digestDir(reportsBase, digest);
const names = (await readdir(reportsDir).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, report: JSON.parse(await readFile(new URL(name, reportsDir), 'utf8')) })));

test('at least one retained launch report exists', () => {
  assert.ok(reports.length > 0, 'no report under test/probe/reports/ for the current launch sources: re-run `npm run probe` on an OS floor host after changing them');
});
for (const { name, report } of reports) {
  test(`${name}: a passing launch of the pinned Electron for this ticket on the named host`, () => {
    assert.equal(report.ticket, ticket); assert.equal(name, reportName(report.platform, report.arch));
    assert.equal(report.electron, pkg.devDependencies.electron); assert.equal(typeof report.osVersion, 'string');
    assert.equal(report.result, 'pass');
  });
  test(`${name}: every required hostile-renderer and request-filter check ran and passed`, () => {
    assert.deepEqual(report.checks.map((c) => c.name), [...requiredChecks]);
    assert.deepEqual(report.checks.filter((c) => c.pass !== true).map((c) => c.name), []);
  });
  test(`${name}: the main-process request filter itself refused every out-of-bundle load`, () => {
    const filtered = report.checks.filter((c) => c.name.startsWith('request filter cancels'));
    assert.equal(filtered.length, 3);
    for (const c of filtered) assert.equal(c.observed, 'ERR_BLOCKED_BY_CLIENT', c.name);
  });
  test(`${name}: the report proves the current launch sources (re-run \`npm run probe\` after changing them)`, () => {
    assert.equal(report.sourceDigest, digest);
  });
  test(`${name}: the report carries no host-absolute path`, async () => {
    const text = await readFile(new URL(name, reportsDir), 'utf8');
    assert.equal(redact(text), text); assert.doesNotMatch(text, /\/Users\/|\/home\/|[A-Za-z]:[\\/]+Users[\\/]/);
  });
  test(`${name}: preview appearance is derived from measured colors, cursor, shared-token height and retained screenshots`, async () => {
    const c = report.checks.find((c) => c.name === 'preview: loading Generate is visibly disabled at the shared control height, with Remove and Send usable');
    assert.ok(c, 'run npm run probe to measure the production preview controls');
    const { offer, loading, screenshots } = c.observed;
    assert.equal(offer.state, 'offer'); assert.equal(offer.visible, true); assert.equal(offer.disabled, false);
    assert.equal(offer.color, offer.text); assert.equal(offer.cursor, 'pointer'); assert.equal(offer.height, offer.control);
    assert.equal(loading.state, 'loading'); assert.equal(loading.visible, true); assert.equal(loading.disabled, true);
    assert.equal(loading.color, loading.muted); assert.notEqual(loading.color, offer.color); assert.equal(loading.cursor, 'default');
    assert.ok(loading.control > 0); assert.equal(loading.height, loading.control); assert.equal(loading.control, offer.control);
    assert.equal(loading.remove, true); assert.equal(loading.send, true); assert.equal(loading.focus, 'composer-preview-remove');
    assert.deepEqual(screenshots.map((s) => s.file), ['offer', 'loading'].map((phase) => `${report.platform}-${report.arch}-preview-${phase}.png`));
    for (const s of screenshots) {
      const bytes = await readFile(new URL(s.file, reportsDir));
      assert.equal(createHash('sha256').update(bytes).digest('hex'), s.sha256);
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.ok(bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0, 'a nonempty rendered screenshot');
    }
  });
}
// MSGR-16.17-DESKTOP: every named update case carries measured UI evidence, and the contract names that check.
test('every named update case has a required UI check that the contract records', async () => {
  const { updateCases } = await import('./fixtures/update/make-fixtures.mjs');
  const contract = await readFile(new URL('contracts/msgr-16-17-desktop.yaml', repoRoot), 'utf8');
  const listed = [...(contract.match(/^    uiCases:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- '([^:]+): ([^']+)'/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(listed.map(([name]) => name), updateCases().map((c) => c.name));
  for (const [name, check] of listed) assert.ok(requiredChecks.includes(check), `${name}: ${check} is not a required probe check`);
});
// MSGR-11.161-DESKTOP N1: a module messages.ts imports runs at launch, so an edit to it must stale the retained report.
test('MSGR-11.161 N1 the launch digest covers message-send-state.ts, which messages.ts imports at launch', async () => {
  const messages = await readFile(new URL('src/main/messages.ts', repoRoot), 'utf8');
  assert.match(messages, /from '\.\/message-send-state\.js'/, 'messages.ts imports the send-state module');
  assert.ok(launchSources.includes('src/main/message-send-state.ts'), 'src/main/message-send-state.ts is digested');
});
// MSGR-34.4-DESKTOP N1: chats-boundary.ts imports calendar-days.ts at launch, so an edit to it must stale the retained report.
test('MSGR-34.4 N1 the launch digest covers calendar-days.ts, which chats-boundary.ts imports at launch', async () => {
  const boundary = await readFile(new URL('src/main/chats-boundary.ts', repoRoot), 'utf8');
  assert.match(boundary, /from '\.\/calendar-days\.js'/, 'chats-boundary.ts imports the calendar module');
  assert.ok(launchSources.includes('src/main/calendar-days.ts'), 'src/main/calendar-days.ts is digested');
});
// Per-OS floors: a floor without a retained report is INCOMPLETE evidence, reported as a todo, never as passed.
for (const { floor, reports: wanted } of osFloors) {
  const present = wanted.filter((name) => names.includes(name));
  const todo = present.length === 0 ? `no retained launch report for ${floor} (${wanted.join(' or ')}): evidence incomplete` : false;
  test(`OS floor ${floor} has retained launch evidence`, { todo }, () => { assert.ok(present.length > 0); });
}
