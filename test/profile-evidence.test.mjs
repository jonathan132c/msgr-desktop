import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { casesIn, digest, retained, suites } from './fixtures/profile/evidence.mjs';
import { digestDir, readEvidence } from './evidence-dir.mjs';

// The produced set lives in the <digest16>/ directory of the CURRENT sources; README.md and prefix-red.log stay in retained/.
const current = digestDir(retained, await digest());

const required = {
  peer: ['authorized peer text learns', 'primary phone and another linked device refresh', 'duplicate direct chats preserve'],
  cipher: ['iOS vectors pin', 'wrong version, truncation'],
  surfaces: ['profile, username, phone label', 'the New message picker', 'hide clears backing pixels'],
  privacy: ['only bodyless origin-authenticated GET and credential-free signed GET leave main; logs, diagnostics',
    'the current active roster', 'separate process: an Exif/GPS JPEG'],
  regressions: ['launch, completed newer snapshot', 'a new received key wins', 'stop aborts outstanding signed GET',
    'stop drains a late decoder result', 'a visible workspace withdraws portraits', 'a held authorized member reply'],
};

test('retained profile proofs bind the passing TAP cases to their producer sources', async () => {
  const manifest = JSON.parse(await readEvidence(current, 'cases.json', 'npm run profile:evidence'));
  assert.equal(manifest.schema, 'msgr-profile-cases/1');
  assert.equal(manifest.sourceDigest, await digest());
  assert.ok(Number(manifest.node.split('.')[0]) >= 22);
  for (const [group, paths] of Object.entries(suites)) {
    const result = manifest.groups[group], tap = await readFile(new URL(`${group}.tap`, current), 'utf8');
    assert.deepEqual(result.command, ['node', '--test', '--test-reporter=tap', ...paths]);
    assert.equal(result.exitCode, 0);
    assert.equal(result.tapDigest, createHash('sha256').update(tap).digest('hex'));
    assert.deepEqual(result.cases, casesIn(tap));
    assert.doesNotMatch(tap, /^not ok |\/Users\/|private message canary|synthetic-private-signature/m);
    assert.match(tap, /^# fail 0$/m);
    for (const name of required[group]) assert.ok(result.cases.some((item) => item.startsWith(name)), name);
  }
});

test('attended profile observations remain explicitly incomplete', async () => {
  const notes = await readFile(new URL('README.md', retained), 'utf8');
  for (const observation of ['physical screen lock', 'live phone and relay', 'signed installers']) {
    assert.match(notes, new RegExp(`${observation}[^\n]*incomplete`, 'i'));
  }
});

test('baseline log contains the two completed behavioral failures', async () => {
  const red = await readFile(new URL('prefix-red.log', retained), 'utf8');
  assert.deepEqual([...red.matchAll(/^not ok \d+ - (.+)$/gm)].map((entry) => entry[1]), [
    'authorized keyed text requests the sender profile', 'received profile updates the same list and open header',
  ]);
  assert.match(red, /profile GET at completed receive checkpoint/);
  assert.match(red, /resolved name at completed UI checkpoint/);
  assert.doesNotMatch(red, /Timed out waiting|Cannot find module|\/Users\//i);
});

test('retained Electron output measures avatar geometry and decoded pixels after IPC', async () => {
  const report = JSON.parse(await readEvidence(current, 'ui-darwin-arm64.json', 'npm run profile:ui-evidence'));
  assert.equal(report.schema, 'msgr-profile-ui/1');
  assert.equal(report.sourceDigest, await digest());
  assert.equal(report.electron, '45.0.0');
  assert.equal(report.status, 'observed-controlled');
  for (const name of ['list', 'header', 'details', 'member']) {
    const { width, height, pixel } = report.geometry[name], edge = name === 'member' ? 36 : 44;
    assert.deepEqual([width, height], [edge, edge]);
    assert.deepEqual(pixel, report.geometry.list.pixel);
    assert.equal(pixel[3], 255);
  }
  assert.ok(report.geometry.list.rowHeight >= 64);
  assert.ok(report.checks.some((check) => check.pass && check.name.includes('utility process')));
  assert.ok(report.checks.every((check) => check.pass));
  for (const label of ['direct', 'members', 'protected']) {
    const png = await readFile(new URL(`ui-darwin-arm64-${label}.png`, current));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  }
});
