// MSGR-15.12-DESKTOP AC2: protected content follows MSGR-12.2's conservative policy, with no silent exception and no disabled privacy protection. Through the
// whole production chain (fixtures/calls/share-chain.mjs) with the PRODUCTION decision (call-share.ts shareDecision: the baseline report, this host's identity and the
// EMPTY certifiedRecords(), so it never allows): a DISPLAY share is withheld while a protected chat is shown and a running one is stopped when that becomes true; a
// window of another application is not a display capture; a Linux host is no different; only an injected fixture ever allows (never evidence, never main.ts). And through
// the production screenshot composition: while a display share runs every chat whose requirement applies answers its LOCKED form. A recording window proves
// setContentProtection(false) is never called by any share path. Nothing sleeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { certifiedRecords } from '../dist/main/protection-capability.js';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { certify } from './fixtures/window-protection/certified.mjs';
import { shareChain, turns } from './fixtures/calls/share-chain.mjs';

const display = (rows) => rows.find((r) => r.kind === 'display'), window = (rows) => rows.find((r) => r.kind === 'window');
const stopped = async (c, track) => { await turns(() => c.videoSender().track === null, 'the sender is emptied'); assert.deepEqual([track.stops, track.readyState], [1, 'ended']); };

test('MSGR-15.12 AC2 a DISPLAY share is withheld while the call window is shielded (the peer\'s chat requires screenshot blocking): not offered, and a ref chosen after the shield came on is refused', async () => {
  const c = await shareChain({ productionDecision: true, callShielded: true });
  await c.connect();
  const shown = await c.startShare('display');
  assert.equal(shown.list.state, 'ready');
  assert.deepEqual(shown.rows.map((r) => r.kind), ['window'], 'the display row is not even offered while it would be withheld');
  assert.equal(shown.answer, null);
  assert.equal(c.state.displayAsks, 0);
  // The requirement arrives between the listing and the choice.
  const quiet = await shareChain({ productionDecision: true });
  await quiet.connect();
  const list = await quiet.boundary['call.shareList']({});
  const row = await quiet.boundary['call.shareSource']({ index: 0 });
  assert.deepEqual([list.state, row.kind], ['ready', 'display']);
  quiet.state.callShielded = true;
  assert.deepEqual(await quiet.boundary['call.share']({ ref: row.ref }), { schemaVersion: 1, done: false, share: 'withheld' });
  assert.deepEqual([quiet.state.displayAsks, quiet.shares.capturingDisplay(), quiet.realm.displayTracks.length], [0, false, 0]);
  const onlyDisplays = await shareChain({ productionDecision: true, callShielded: true, listing: [{ id: 'screen:1:0', name: 'Entire screen' }] });
  await onlyDisplays.connect();
  assert.equal((await onlyDisplays.boundary['call.shareList']({})).state, 'withheld');
});

test('MSGR-15.12 AC2 the workspace window\'s screenshot shield withholds a display share the same way', async () => {
  const c = await shareChain({ productionDecision: true, protectedNow: true });
  await c.connect();
  const r = await c.startShare('display');
  assert.deepEqual(r.rows.map((r2) => r2.kind), ['window']);
});

test('MSGR-15.12 AC2 a RUNNING display share is stopped withheld the moment protected content is shown, re-asked on the next call.status poll; the window of another application keeps sharing', async () => {
  const c = await shareChain({ productionDecision: true });
  await c.connect();
  assert.equal((await c.startShare('display')).answer.share, 'on', 'nothing protected is shown: allowed even though the decision never allows');
  const track = c.displayTrack();
  assert.equal(c.status().share, 'on');
  c.state.protectedNow = true; // a protected chat is opened in the workspace window; no call revision moves
  const revision = c.call.view().revision;
  const poll = c.status();
  assert.deepEqual([poll.share, poll.shareLabel], ['withheld', ''], 'the poll applied the policy before it answered');
  assert.notEqual(c.call.view().revision, revision);
  await stopped(c, track);
  assert.deepEqual([c.shares.capturingDisplay(), await new Promise((resolve) => c.handlers.display({ frame: c.views.at(-1).webContents.mainFrame, videoRequested: true, audioRequested: false }, resolve))], [false, null]);
  assert.equal(c.status().share, 'withheld', 'stable on the next poll');
  const windowShare = await shareChain({ productionDecision: true });
  await windowShare.connect();
  assert.equal((await windowShare.startShare('window')).answer.share, 'on');
  windowShare.state.protectedNow = true;
  assert.equal(windowShare.status().share, 'on', 'a window of another app is not a display capture');
  assert.equal(windowShare.displayTrack().stops, 0);
});

test('MSGR-15.12 AC2 a host that cannot block screenshots (Linux) is withheld the same way, and the production decision never allows on any platform', async () => {
  const c = await shareChain({ productionDecision: true, platform: 'linux', protectedNow: true });
  await c.connect();
  const r = await c.startShare('display');
  assert.deepEqual(r.rows.map((r2) => r2.kind), ['window']);
  assert.equal(c.state.sourceRequests.length, 1);
  assert.deepEqual([...certifiedRecords()], [], 'certifiedRecords() is empty: nothing is certified');
});

test('MSGR-15.12 AC2 only an injected allowing decision (a test fixture, never evidence) lets a display share start while protected content is shown', async () => {
  const c = await shareChain({ allow: true, protectedNow: true });
  await c.connect();
  assert.equal((await c.startShare('display')).answer.share, 'on');
  c.state.protectedNow = true;
  assert.equal(c.status().share, 'on', 'an allowing decision is not re-withheld');
});

test('MSGR-15.12 AC2 no silent exception: no share path ever calls setContentProtection(false), and the protection the call window asked for stays on across start, policy stop, stop and lock', async () => {
  const c = await shareChain({ productionDecision: true });
  await c.connect();
  c.state.callShielded = true; // the call window turns its own content protection on (screenshot shield, MSGR-15.11)
  c.status();
  assert.deepEqual(c.protection, [true]);
  await c.startShare('window');
  await c.boundary['call.shareStop']({});
  await c.startShare('window');
  c.lockScreen();
  c.unlockScreen();
  assert.equal(c.protection.includes(false), false, `no protection was ever turned off: ${JSON.stringify(c.protection)}`);
  for (const file of ['call-share.ts', 'call-share-electron.ts', 'call-video.ts', 'call-media-electron.ts', 'call-boundary.ts', 'call-compose.ts', 'screenshot-compose.ts']) {
    const text = (await readFile(new URL(`../src/main/${file}`, import.meta.url), 'utf8')).replace(/\/\*[^]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(text, /setContentProtection\(\s*false|\.apply\(\s*false/, file);
  }
  const protection = await readFile(new URL('../src/main/protection-capability.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(protection, /display-capture|screen-share|call-share/, 'no new capability word was added to the closed vocabulary');
});

test('MSGR-15.12 AC2 release stays blocked: the record says so, never passed, owner MSGR-16.14-DESKTOP; the manual record is PENDING and INCOMPLETE', async () => {
  const record = await readFile(new URL('../contracts/msgr-15-12-desktop.yaml', import.meta.url), 'utf8');
  assert.match(record, /^release:\n  status: blocked\n  owner: MSGR-16\.14-DESKTOP\n/m);
  assert.match(record, /^evidence:\n  status: incomplete\n/m);
  assert.doesNotMatch(record, /status: (passed|complete|certified)/);
  const manual = await readFile(new URL('../docs/manual-tests.md', import.meta.url), 'utf8');
  const start = manual.indexOf('## MSGR-15.12-DESKTOP');
  assert.ok(start >= 0, 'the manual record has its MSGR-15.12 entry');
  const entry = manual.slice(start, manual.indexOf('\n## ', start + 5));
  assert.match(entry, /PENDING/);
  assert.match(entry, /INCOMPLETE/);
  assert.match(entry, /MSGR-16\.14-DESKTOP/);
});

// ---- the screenshot composition: a running display share locks every chat whose requirement applies ----
const policy = (timestamp, on) => ({ v: 1, kind: 'screenshotPolicy', timestamp, blockScreenshotters: on });
test('MSGR-15.12 AC2 while a display share runs, a chat whose screenshot requirement applies answers its LOCKED form from every reader (a throw reads as capturing); it unlocks when the share stops', async () => {
  const f = await messagesFixture();
  const a1 = f.device(alice, 1);
  await f.pairWith(a1);
  const ref = await f.ref('Alice Liddell');
  f.setPlatform('darwin'); certify(f, 'darwin'); // this computer CAN block screenshots (MSGR-16.3: a controlled certified fixture, never evidence): the requirement SHIELDS the chat (never locks it) until a capture runs
  f.setWindow({ isDestroyed: () => false, setContentProtection() {} });
  f.h.clock.now += 1000;
  await f.deliver([await f.frame(a1, policy(f.h.clock.now, true), { timestamp: f.h.clock.now })]);
  assert.equal(f.screenshots.lock.shields(ref), true, 'the requirement applies to this chat');
  assert.deepEqual([f.screenshots.lockedRef(ref), f.screenshots.lock.lockedRef(ref)], [false, false], 'shielded, not locked');
  const member = f.h.chats.members().find((m) => m.row.ref === ref);
  assert.equal(f.screenshots.lockedMember(member), false);
  f.setCapturing(true);
  assert.deepEqual([f.screenshots.lockedRef(ref), f.screenshots.lockedMember(member)], [true, true], 'a display share runs: LOCKED');
  assert.equal(f.screenshots.shielded(), true, 'and the window\'s own protection is on');
  const stamp = f.screenshots.searchLocks.stamp();
  f.setCapturing(false);
  assert.deepEqual([f.screenshots.lockedRef(ref), f.screenshots.lockedMember(member)], [false, false], 'unlocked the moment the share stops');
  assert.notEqual(f.screenshots.searchLocks.stamp(), stamp, 'a snapshot built during the share re-checks once it ends');
  f.setCapturing('throw');
  assert.equal(f.screenshots.lockedRef(ref), true, 'an unreadable capture state fails closed');
  f.setCapturing(false);
  assert.equal(f.screenshots.lockedRef('f'.repeat(32)), false, 'an unlisted chat is never locked');
});
