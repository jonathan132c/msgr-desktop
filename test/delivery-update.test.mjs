// MSGR-16.13-DESKTOP AC1/AC3: a protocol-incompatible client stops messaging and shows an actionable update prompt that
// launches the signature-verified update flow. Every case runs the PRODUCTION handshake and prompt path end to end
// (fixtures/delivery/compat-cases.mjs): the delivery session's 426 handling and its required update port bound to the REAL
// MSGR-16.17 updater (Ed25519-signed fixture feed, production staging), the production capability dispatcher over the real
// delivery and update boundaries, and the production Messages script. Fakes sit only at the network/time/installer edge.
// The named cases are retained under fixtures/delivery/retained/ (digest-pinned in contracts/msgr-16-13-desktop.yaml).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { compatCases, fixtureUpdater, runCompatCase, vectors } from './fixtures/delivery/compat-cases.mjs';
import { deliveryHarness, recipient, batch } from './fixtures/delivery/harness.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { updateCases } from './fixtures/update/make-fixtures.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const byName = Object.fromEntries(compatCases.map((c) => [c.name, c]));
const incompatibleCopy = 'This version of the app can no longer send or receive messages. Update it to continue.';
const trustedNotes = updateCases().find((c) => c.name === 'trusted').expected.notes;
const advisoryUrls = [vectors.responses.incompatible.body.compat.updateUrl, byName['attempted-downgrade'].answer.body.compat.updateUrl];

test('MSGR-16.13 AC1 too-old: the exact 426 stops messaging, the verified updater offers 1.1.0 with its signed notes, and Install hands exactly that staged artifact to the installer', async () => {
  const t = await runCompatCase(byName['too-old']);
  assert.deepEqual(t.delivery, { state: 'incompatible', pending: 2, parked: 0 }, 'stopped, nothing dropped');
  assert.deepEqual(t.requests, [`PUT /v1/messages/${recipient}`], 'no request after the terminal answer, none on reconnect');
  assert.equal(t.acks, 0, 'no acknowledgement once incompatible');
  assert.equal(t.updateStarts, 1); assert.deepEqual(t.updateRequests, ['feed', 'artifact'], 'the signed feed, then the artifact it pins');
  assert.equal(t.updaterTimer, 'never scheduled', 'the check was started by the incompatibility, not a timer');
  assert.deepEqual(t.offer, { state: 'ready', reason: '', offeredVersion: '1.1.0' });
  assert.deepEqual(t.ui[0].prompt, { hidden: false, text: 'An update is ready. Install it to continue messaging.', version: 'Version 1.1.0', notes: trustedNotes, installHidden: false });
  assert.equal(t.ui[0].text, incompatibleCopy);
  assert.deepEqual(t.installedArtifacts, ['msgr-desktop-1.1.0-test-x64.bin'], 'Install handed the verified staged artifact, once');
  assert.equal(t.ui[1].prompt.text, 'The installer has been opened. Messaging resumes after the update.');
  assert.equal(t.consoleOutput, 0, 'nothing logged');
});
test('MSGR-16.13 AC1 attempted downgrade: a refusal advertising only protocol 0 still stops for good; every upgrade keeps x-msgr-protocol: 1 and nothing is retried', async () => {
  const t = await runCompatCase(byName['attempted-downgrade']);
  assert.equal(t.delivery.state, 'incompatible');
  assert.deepEqual(t.requests, [`PUT /v1/messages/${recipient}`], 'no retry, with or without another version');
  assert.deepEqual(t.upgrades.map((u) => u['x-msgr-protocol']), ['1', '1'], 'never protocol 0, never the header dropped (legacy)');
  assert.equal(t.updateStarts, 1);
});
test('MSGR-16.13 AC1 incompatible peer: a 426 that is not exactly the server envelope is NOT an incompatibility: no prompt, no update request, the queue is kept for retry', async () => {
  const t = await runCompatCase(byName['incompatible-peer-off-schema']);
  assert.deepEqual(t.delivery, { state: 'online', pending: 2, parked: 0 });
  assert.equal(t.updateStarts, 0); assert.deepEqual(t.updateRequests, []);
  assert.deepEqual(t.ui.map((s) => s.prompt.hidden), [true]); assert.deepEqual(t.uiChannels, ['delivery.status']);
});
test('MSGR-16.13 AC1 compatible: delivery continues, the envelope is acknowledged, and nothing about updates is read or shown', async () => {
  const t = await runCompatCase(byName.compatible);
  assert.deepEqual(t.delivery, { state: 'online', pending: 0, parked: 0 });
  assert.equal(t.acks, 1); assert.equal(t.updateStarts, 0); assert.deepEqual(t.updateRequests, []);
  assert.deepEqual(t.uiChannels, ['delivery.status']); assert.equal(t.ui[0].prompt.hidden, true);
});
test('MSGR-16.13 AC1 failure boundaries: a failed download and a failed signature check are distinct, and neither shows a version, notes or Install', async () => {
  const download = await runCompatCase(byName['too-old'], { updateCase: 'failed-download' });
  assert.deepEqual(download.offer, { state: 'failed', reason: 'download', offeredVersion: '' });
  assert.deepEqual(download.ui[0].prompt, { hidden: false, text: 'The update did not complete. The current version is unchanged. The download failed.', version: '', notes: '', installHidden: true });
  const tampered = await runCompatCase(byName['too-old'], { updateCase: 'tampered' });
  assert.deepEqual(tampered.offer, { state: 'failed', reason: 'verification', offeredVersion: '' });
  assert.deepEqual(tampered.ui[0].prompt, { hidden: false, text: 'The update did not complete. The current version is unchanged. The update failed signature verification.', version: '', notes: '', installHidden: true });
  const forged = await runCompatCase(byName['too-old'], { updateCase: 'wrong-signer' });
  assert.equal(forged.offer.reason, 'verification'); assert.deepEqual(forged.updateRequests, ['feed'], 'refused before any artifact download');
  for (const t of [download, tampered, forged]) {
    assert.deepEqual(t.installedArtifacts, [], 'nothing reaches the installer');
    assert.doesNotMatch(JSON.stringify(t.ui), /FORGED|Version 1\.1\.0/, 'no unverified version or notes reach the prompt');
  }
});
test('MSGR-16.13 AC1 the installed version is never silently downgraded: an older signed offer is refused as rollback before any download', async () => {
  const t = await runCompatCase(byName['too-old'], { updateCase: 'rollback' });
  assert.deepEqual(t.offer, { state: 'failed', reason: 'rollback', offeredVersion: '' });
  assert.deepEqual(t.updateRequests, ['feed']); assert.deepEqual(t.installedArtifacts, []);
  assert.equal(t.ui[0].prompt.text, 'The update did not complete. The current version is unchanged. The offered version is older than the installed version.');
});
test('MSGR-16.13 AC1 unconfigured build: no release trust root -> the incompatibility makes no update request and the prompt says so honestly', async () => {
  const t = await runCompatCase(byName['too-old'], { configured: false });
  assert.equal(t.updateStarts, 1); assert.deepEqual(t.updateRequests, [], 'no network without a trust root');
  assert.deepEqual(t.ui[0].prompt, { hidden: false, version: '', notes: '', installHidden: true,
    text: 'Automatic updates are not configured for this build. Install the latest version of Messenger Desktop to continue messaging.' });
});
test('MSGR-16.13 AC1 the incompatibility starts the check at once, with the scheduled first check still pending (time advanced zero)', async () => {
  const u = await fixtureUpdater();
  const checks = [];
  const h = await deliveryHarness({ answer: () => vectors.responses.incompatible, update: () => { checks.push(u.updater.check()); } });
  try {
    u.updater.start();
    assert.deepEqual([...u.timer.pending.values()].map((t) => t.ms), [1000], 'the launch schedule: first check after 1 s');
    await h.session.enqueue({ id: 'q1', destinationAci: recipient, timestamp: 1, messages: batch(1) });
    h.service.start(); (await h.sockets.next(0, 'socket')).accept();
    await h.updates.next(0, 'update started'); await h.session.settled();
    assert.equal((await checks[0]).state, 'ready');
    assert.deepEqual(u.fetches, ['feed', 'artifact'], 'checked without the timer firing');
    assert.deepEqual([...u.timer.pending.values()].map((t) => t.ms), [1000], 'the scheduled check is still pending, unfired');
  } finally { u.updater.stop(); await h.cleanup(); await u.cleanup(); }
});
test('MSGR-16.13 AC2: the server\'s unauthenticated update destination never reaches the updater, the prompt or the transcript', async () => {
  for (const c of compatCases) {
    const text = await read(`test/fixtures/delivery/retained/${c.name}.json`);
    for (const url of advisoryUrls) assert.ok(!text.includes(url), `${c.name}: ${url}`);
    assert.ok(JSON.parse(text).updateRequests.every((r) => r === 'feed' || r === 'artifact'), `${c.name}: only the signed feed and its artifact`);
  }
});
test('MSGR-16.13 AC3: every named case\'s retained transcript is what the production path produces now, and the contract pins its digest', async () => {
  const record = parseYamlSubset(await read('contracts/msgr-16-13-desktop.yaml'));
  const pinned = Object.fromEntries(record.retainedEvidence.cases.map((c) => [c.file, c.sha256]));
  assert.deepEqual(Object.keys(pinned), compatCases.map((c) => `test/fixtures/delivery/retained/${c.name}.json`));
  for (const c of compatCases) {
    const file = `test/fixtures/delivery/retained/${c.name}.json`;
    const retained = await read(file);
    assert.equal(JSON.stringify(await runCompatCase(c), null, 2) + '\n', retained, `${c.name}: re-run \`npm run compat:evidence\``);
    assert.equal(pinned[file], sha256(retained), `${c.name}: contract digest`);
  }
});
