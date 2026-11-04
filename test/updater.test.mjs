// MSGR-16.17-DESKTOP: the production updater state machine (compiled dist/main/updater.js), driven with
// controlled network (fixture fetch port), time (fake timer port) and install state (a marker file). The six
// named cases are compared against their retained transcripts, which contracts/msgr-16-17-desktop.yaml pins.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createUpdater } from '../dist/main/updater.js';
import { currentVersion, feedUrl, platform, trusted, updateCases } from './fixtures/update/make-fixtures.mjs';
import { fakeTimer, fixtureFetch, runCase } from './fixtures/update/run-case.mjs';

const contract = await readFile(new URL('../contracts/msgr-16-17-desktop.yaml', import.meta.url), 'utf8');
const retained = (name) => new URL(`fixtures/update/retained/${name}.json`, import.meta.url);
const stage = () => { const ops = []; return { ops, port: { write: async (file) => { ops.push(`write:${file}`); return `/staged/${file}`; },
  discard: async () => { ops.push('discard'); } } }; };
const ports = (updateCase, extra = {}) => ({ currentVersion, platform, feedUrl, trustRoot: trusted.trustRoot,
  fetch: fixtureFetch(updateCase), stage: stage().port, install: async () => {}, timer: fakeTimer().port,
  firstCheckMs: 1000, intervalMs: 3600000, ...extra });
const byName = Object.fromEntries(updateCases().map((c) => [c.name, c]));

for (const updateCase of updateCases()) {
  test(`case ${updateCase.name}: terminal state, distinct reason, install preserved, nothing logged`, async () => {
    const t = await runCase(updateCase);
    assert.deepEqual(t.snapshot, updateCase.expected);
    assert.equal(t.installCalls, 0, 'a check never installs');
    assert.equal(t.installPreserved, true, 'the current install is byte-identical');
    assert.equal(t.consoleOutput, 0, 'the updater logs nothing');
    assert.deepEqual(t.requests, updateCase.fetchesArtifact ? ['feed', 'artifact'] : ['feed']);
    if (updateCase.expected.state === 'ready') assert.equal(t.staged.length, 1);
    else assert.deepEqual(t.staged, [], 'a failed update leaves no staged artifact');
  });
  test(`case ${updateCase.name}: the retained transcript matches the production updater and its contract digest`, async () => {
    const text = await readFile(retained(updateCase.name), 'utf8');
    assert.deepEqual(JSON.parse(text), await runCase(updateCase), 're-run `node test/fixtures/update/write-retained.mjs`');
    assert.match(contract, new RegExp(`${updateCase.name}\\.json\\n\\s+sha256: ${createHash('sha256').update(text).digest('hex')}\\n`));
  });
}
test('trusted: the staged artifact is the verified one', async () => {
  const t = await runCase(byName.trusted);
  assert.equal(t.staged[0].file, byName.trusted.artifactFile);
  assert.equal(t.staged[0].sha256, JSON.parse(Buffer.from(JSON.parse(byName.trusted.feed).manifest, 'base64')).artifact.sha256);
});
test('a truncated download is a download failure, not a verification failure', async () => {
  const c = { ...byName.trusted, artifact: byName.trusted.artifact.subarray(0, 100) };
  const s = stage();
  const snap = await createUpdater(ports(c, { stage: s.port })).check();
  assert.deepEqual(snap, { state: 'failed', reason: 'download', offeredVersion: '', notes: '' });
  assert.equal(s.ops.some((op) => op.startsWith('write:')), false);
});
test('an unreachable feed is a download failure', async () => {
  const snap = await createUpdater(ports(byName.trusted, { fetch: async () => { throw new Error('offline'); } })).check();
  assert.deepEqual(snap, { state: 'failed', reason: 'download', offeredVersion: '', notes: '' });
});
test('an offer for the installed version is "current" and downloads nothing', async () => {
  const requests = [];
  const c = updateCases().find((x) => x.name === 'rollback');
  const updater = createUpdater(ports(c, { currentVersion: '0.9.0', fetch: fixtureFetch(c, requests) }));
  assert.equal((await updater.check()).state, 'current'); assert.deepEqual(requests, ['feed']);
});
test('a manifest for another platform is refused as unverified', async () => {
  const snap = await createUpdater(ports(byName.trusted, { platform: 'other-arm64' })).check();
  assert.deepEqual(snap, { state: 'failed', reason: 'verification', offeredVersion: '', notes: '' });
});
test('without a release trust root or feed the updater is unconfigured and never touches the network', async () => {
  for (const missing of [{ trustRoot: null }, { feedUrl: null }]) {
    const requests = []; const timer = fakeTimer();
    const updater = createUpdater(ports(byName.trusted, { ...missing, fetch: fixtureFetch(byName.trusted, requests), timer: timer.port }));
    updater.start();
    assert.equal(timer.pending.size, 0); assert.equal(updater.scheduled(), false);
    assert.equal((await updater.check()).state, 'unconfigured'); assert.deepEqual(requests, []);
  }
});
test('install hands only the verified staged artifact to the install port, after an explicit request', async () => {
  const installs = [];
  const updater = createUpdater(ports(byName.trusted, { install: async (path) => { installs.push(path); } }));
  assert.equal((await updater.install()).state, 'idle', 'nothing to install before a verified offer');
  await updater.check();
  assert.deepEqual(installs, [], 'checking never installs');
  assert.equal((await updater.install()).state, 'installing');
  assert.deepEqual(installs, [`/staged/${byName.trusted.artifactFile}`]);
});
test('a failed install hand-off discards the staged artifact and reports install failure', async () => {
  const s = stage();
  const updater = createUpdater(ports(byName.trusted, { stage: s.port, install: async () => { throw new Error('no handler'); } }));
  await updater.check();
  assert.deepEqual(await updater.install(), { state: 'failed', reason: 'install', offeredVersion: '', notes: '' });
  assert.equal(s.ops.at(-1), 'discard');
});
test('install is refused for an unverified offer', async () => {
  const installs = [];
  const updater = createUpdater(ports(byName.tampered, { install: async (p) => { installs.push(p); } }));
  await updater.check();
  assert.equal((await updater.install()).state, 'failed'); assert.deepEqual(installs, []);
});
test('timer expiry: start() schedules one check that fires only when its timer expires, then reschedules', async () => {
  const requests = []; const timer = fakeTimer();
  const updater = createUpdater(ports(byName.trusted, { fetch: fixtureFetch(byName.trusted, requests), timer: timer.port }));
  updater.start();
  assert.deepEqual([...timer.pending.values()].map((e) => e.ms), [1000]); assert.deepEqual(requests, []);
  const fired = await timer.fire(); // resolves when the scheduled check itself settles
  assert.equal(fired.state, 'ready'); assert.deepEqual(requests, ['feed', 'artifact']);
  assert.deepEqual([...timer.pending.values()].map((e) => e.ms), [3600000], 'next check scheduled at the interval');
  updater.stop();
});
test('explicit stop before expiry cancels the pending check, which never fires', async () => {
  const requests = []; const timer = fakeTimer();
  const updater = createUpdater(ports(byName.trusted, { fetch: fixtureFetch(byName.trusted, requests), timer: timer.port }));
  updater.start(); updater.stop();
  assert.equal(timer.pending.size, 0); assert.equal(timer.cleared.length, 1); assert.equal(updater.scheduled(), false);
  assert.deepEqual(requests, []);
  assert.equal(updater.snapshot().state, 'idle');
});
test('stop during an in-flight check does not reschedule', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const timer = fakeTimer(); const inner = fixtureFetch(byName.trusted);
  const updater = createUpdater(ports(byName.trusted, { timer: timer.port, fetch: async (u, l) => { await gate; return inner(u, l); } }));
  updater.start();
  const fired = timer.fire(); updater.stop(); release();
  assert.equal((await fired).state, 'ready'); assert.equal(timer.pending.size, 0);
});
test('concurrent checks share one in-flight run', async () => {
  const requests = [];
  const updater = createUpdater(ports(byName.trusted, { fetch: fixtureFetch(byName.trusted, requests) }));
  const [a, b] = await Promise.all([updater.check(), updater.check()]);
  assert.deepEqual(a, b); assert.deepEqual(requests, ['feed', 'artifact']);
});
test('a re-check of the already-staged offer keeps it ready and never downloads the artifact again', async () => {
  const requests = []; const s = stage(); const seen = [];
  const updater = createUpdater(ports(byName.trusted, { stage: s.port, fetch: fixtureFetch(byName.trusted, requests) }));
  const ready = await updater.check();
  assert.equal(ready.state, 'ready');
  const recheck = updater.check(); seen.push(updater.snapshot()); // the offer stays visible while the re-check runs
  assert.deepEqual(await recheck, ready); assert.deepEqual(seen, [ready]);
  assert.deepEqual(requests, ['feed', 'artifact', 'feed'], 'the artifact is fetched exactly once');
  assert.deepEqual(s.ops, [`write:${byName.trusted.artifactFile}`], 'the staged artifact is never discarded');
});
test('a failed re-check (feed download or verification) preserves the verified, staged offer', async () => {
  for (const second of [async () => { throw new Error('offline'); }, async () => Uint8Array.from(byName['wrong-signer'].feed)]) {
    const s = stage(); let calls = 0; const inner = fixtureFetch(byName.trusted); const installs = [];
    const updater = createUpdater(ports(byName.trusted, { stage: s.port, install: async (p) => { installs.push(p); },
      fetch: async (u, l) => (++calls === 3 ? second(u, l) : inner(u, l)) }));
    const ready = await updater.check();
    assert.deepEqual(await updater.check(), ready); assert.deepEqual(updater.snapshot(), ready);
    assert.equal(ready.offeredVersion, byName.trusted.expected.offeredVersion); assert.equal(ready.notes, byName.trusted.expected.notes);
    assert.equal(s.ops.includes('discard'), false, 'stage.discard is never called');
    assert.equal((await updater.install()).state, 'installing'); assert.deepEqual(installs, [`/staged/${byName.trusted.artifactFile}`]);
  }
});
// MSGR-11.55-DESKTOP: a replayed older (rollback) or equal (current) signed manifest on a RE-check is refused like any
// other re-check failure: the verified, staged newer offer stays ready and installable, and staging is never discarded.
// The first-check rollback/current behavior is pinned above (retained rollback case, "current and downloads nothing").
for (const [label, installed] of [['an older (rollback) manifest', currentVersion], ['a manifest equal to the installed version', '0.9.0']]) {
  test(`a re-check replaying ${label} keeps the verified, staged newer offer`, async () => {
    const s = stage(); let calls = 0; const installs = []; const requests = [];
    const first = fixtureFetch(byName.trusted, requests), replay = fixtureFetch(byName.rollback, requests);
    const updater = createUpdater(ports(byName.trusted, { currentVersion: installed, stage: s.port, install: async (p) => { installs.push(p); },
      fetch: async (u, l) => (++calls <= 2 ? first(u, l) : replay(u, l)) }));
    const ready = await updater.check();
    assert.equal(ready.state, 'ready'); assert.equal(ready.offeredVersion, byName.trusted.expected.offeredVersion);
    assert.deepEqual(await updater.check(), ready); assert.deepEqual(updater.snapshot(), ready);
    assert.deepEqual(requests, ['feed', 'artifact', 'feed'], 'the replayed manifest downloads nothing');
    assert.equal(s.ops.includes('discard'), false, 'stage.discard is never called');
    assert.equal((await updater.install()).state, 'installing'); assert.deepEqual(installs, [`/staged/${byName.trusted.artifactFile}`]);
  });
}
test('the updater modules hold no key-bearing import and no logging', async () => {
  for (const file of ['updater.js', 'update-ports.js', 'update-boundary.js', 'release-config.js']) {
    const source = await readFile(new URL(`../dist/main/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /native-boundary|console\./, file);
  }
});
