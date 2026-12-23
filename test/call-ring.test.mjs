// MSGR-15.13-DESKTOP: an incoming call rings once. Every AC test drives the PRODUCTION path: call-ring.ts withRinging(createCall), the function
// src/main/call-compose.ts calls, over fixtures/calls/state.mjs (the clock, timers fired by hand, the recorded sealed call steps, fake media
// legs) and fixtures/calls/ring.mjs (a fake Notification class, fake windows). The module is loaded through a guard, so on the base every AC
// test fails as an assertion. Real OS rendering (buttons, lock screen, Do Not Disturb, the process really being gone) is attended:
// docs/manual-tests.md MSGR-15.13-DESKTOP (PENDING).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { callStates, offerTimeoutMs, staleOfferMs } from '../dist/main/call.js';
import { capabilities } from '../dist/main/security.js';
import { callFixture } from './fixtures/calls/state.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { callId, hangupDoc, member, offer, peerAci, ringRig, rowRef, secondCallId } from './fixtures/calls/ring.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const types = (rig) => rig.sent.map((s) => s.doc.type);
const ring = (rig, extra) => rig.call.received(peerAci, offer(extra), rig.clock.now);
const viewKeys = ['state', 'reason', 'peerRef', 'incoming', 'muted', 'ringback', 'revision', 'video', 'camera', 'remoteVideo', 'cameraRef', 'share', 'shareLabel']; // MSGR-15.12-DESKTOP widened CallView with the share word and its label (never a ring token)

test('MSGR-15.13 AC1a a ring while the workspace window is shown and focused is the card alone: no OS notification, the call is ringing and incoming', async () => {
  const rig = await ringRig({ window: 'focused' });
  ring(rig);
  assert.equal(rig.notes.made.length, 0, 'no notification while the card is in front');
  assert.deepEqual([rig.call.view().state, rig.call.view().incoming], ['ringing', true]);
  assert.deepEqual(Object.keys(rig.call.view()), viewKeys, 'CallView is unchanged: the ring token never leaves the main process');
});

for (const [id, mode] of [['AC1b', 'hidden'], ['AC1c', 'minimized'], ['AC1d', 'unfocused']]) {
  test(`MSGR-15.13 ${id} a ring with the window ${mode} makes exactly ONE notification, and no second one for a replay, a refocus or a second hide`, async () => {
    const rig = await ringRig({ window: mode });
    ring(rig);
    assert.equal(rig.notes.made.length, 1);
    const [n] = rig.notes.made;
    assert.deepEqual([n.options.title, n.options.body, n.shown], ['Mara Okafor', 'Incoming voice call', 1]);
    ring(rig); ring(rig);
    rig.windows.set('focused'); rig.windows.set(mode);
    await rig.settle();
    assert.equal(rig.notes.made.length, 1, 'one notification per ring');
    assert.equal(n.shown, 1);
    assert.equal(types(rig).length, 0, 'ringing sends nothing');
  });
}

test('MSGR-15.13 AC1m a video call says so, in the generic title-only form too', async () => {
  const rig = await ringRig({ window: 'hidden' });
  ring(rig, { video: true });
  assert.equal(rig.notes.made[0].options.body, 'Incoming video call');
  const locked = await ringRig({ window: 'hidden' });
  locked.sw.redacted = true;
  ring(locked, { video: true });
  assert.deepEqual([locked.notes.made[0].options.title, locked.notes.made[0].options.body], ['Incoming video call', '']);
});

test('MSGR-15.13 AC1e a running process with NO workspace window (closed to the dock, a tray with no window) rings once', async () => {
  const rig = await ringRig({ window: 'none' });
  ring(rig); ring(rig);
  assert.equal(rig.notes.made.length, 1);
});

test('MSGR-15.13 AC1f closing the window while a call rings hands the ring to ONE notification: no hangup, still ringing; one already shown makes no second', async () => {
  const inWindow = await ringRig({ window: 'focused' });
  ring(inWindow);
  assert.equal(inWindow.notes.made.length, 0);
  inWindow.windows.set('none');
  inWindow.call.windowClosed(); inWindow.call.windowClosed();
  assert.equal(inWindow.notes.made.length, 1, 'the in-window ring became exactly one notification');
  assert.deepEqual([types(inWindow), inWindow.call.view().state], [[], 'ringing']);
  const shown = await ringRig({ window: 'hidden' });
  ring(shown);
  shown.windows.set('none');
  shown.call.windowClosed();
  assert.deepEqual([shown.notes.made.length, types(shown), shown.call.view().state], [1, [], 'ringing']);
  const unsupported = await ringRig({ window: 'focused', supported: false });
  ring(unsupported);
  unsupported.windows.set('none');
  unsupported.call.windowClosed();
  assert.deepEqual([types(unsupported), unsupported.call.view().reason], [['hangup'], 'hangup'], 'a platform with no notification cannot take the ring over: the call is declined as before');
});

test('MSGR-15.13 AC1g the notification offers Answer and Decline where the platform has actions; elsewhere a click opens the card; both Electron action shapes work', async () => {
  const mac = await ringRig({ window: 'hidden', actions: true });
  ring(mac);
  const [n] = mac.notes.made;
  assert.deepEqual(n.options.actions, [{ type: 'button', text: 'Answer' }, { type: 'button', text: 'Decline' }]);
  assert.deepEqual([n.options.silent, n.options.urgency, n.options.timeoutType], [false, 'critical', 'never']);
  const linux = await ringRig({ window: 'hidden', actions: false });
  ring(linux);
  const [l] = linux.notes.made;
  assert.equal(Object.hasOwn(l.options, 'actions'), false, 'no actions on a platform without them');
  l.emit('click');
  assert.deepEqual(linux.windows.ops, ['show', 'focus'], 'a click surfaces the workspace window');
  assert.deepEqual([types(linux), linux.call.view().state], [[], 'ringing'], 'a click answers nothing');
  l.emit('close');
  assert.deepEqual([types(linux), linux.call.view().state, l.closed], [[], 'ringing', 0], 'a dismissal is not a decline');
  for (const shape of ['action', 'legacyAction']) {
    const rig = await ringRig({ window: 'hidden' });
    ring(rig);
    rig.notes.made[0][shape](0);
    await rig.settle();
    assert.equal(rig.call.view().state, 'connecting', `${shape}: Answer answers`);
  }
});

test('MSGR-15.13 AC1h Answer brings the existing window forward BEFORE the answer: restore / show / focus, or open when closed, never a second window; one answer, notification closed', async () => {
  for (const [mode, expected] of [['hidden', ['show', 'focus']], ['minimized', ['restore', 'show', 'focus']], ['unfocused', ['show', 'focus']], ['none', ['open']]]) {
    const rig = await ringRig({ window: mode });
    rig.state.sendOk = (doc) => { rig.windows.ops.push(`send:${doc.type}`); return true; };
    ring(rig);
    rig.notes.made[0].action(0);
    await rig.settle();
    assert.deepEqual(rig.windows.ops, [...expected, 'send:answer'], `${mode}: surfaced first, then ONE answer`);
    assert.equal(rig.call.view().state, 'connecting');
    assert.equal(rig.notes.made[0].closed, 1, 'the notification is closed once the call leaves ringing');
    rig.notes.made[0].action(0); rig.notes.made[0].legacyAction(0);
    await rig.settle();
    assert.deepEqual(types(rig), ['answer'], 'a second Answer sends nothing more');
    assert.equal(rig.legs.length, 1);
  }
});

test('MSGR-15.13 AC1i Answer is refused whole when the ring is stale, over, or no longer eligible; a denied microphone leaves Accept on the card', async () => {
  const stale = await ringRig({ window: 'hidden' });
  ring(stale);
  stale.notes.made[0].action(1);
  stale.call.received(peerAci, offer({ callId: secondCallId }), stale.clock.now);
  assert.equal(stale.notes.made.length, 2, 'a new ring, a new notification');
  assert.equal(await stale.call.acceptRing(-1), false);
  stale.notes.made[0].action(0);
  await stale.settle();
  assert.deepEqual([stale.call.view().state, types(stale).includes('answer')], ['ringing', false], 'the first ring\'s notification cannot answer the second call');
  stale.notes.made[1].action(0);
  await stale.settle();
  assert.equal(stale.call.view().state, 'connecting');

  const over = await ringRig({ window: 'hidden' });
  ring(over);
  over.call.received(peerAci, hangupDoc(), over.clock.now);
  over.notes.made[0].action(0);
  await over.settle();
  assert.deepEqual([types(over), over.legs.length, over.notes.made[0].closed], [[], 0, 1], 'after the peer hung up');

  const late = await ringRig({ window: 'hidden' });
  ring(late);
  late.advance(offerTimeoutMs);
  late.notes.made[0].action(0);
  await late.settle();
  assert.deepEqual([types(late), late.legs.length, late.call.view().reason], [[], 0, 'timeout'], 'after the 60 s timer');

  const gone = await ringRig({ window: 'hidden' });
  ring(gone);
  gone.state.peers = {};
  gone.notes.made[0].action(0);
  await gone.settle();
  assert.deepEqual([types(gone), gone.legs.length, gone.call.view().reason], [['hangup'], 0, 'failed-signal'], 'the chat was unlisted or blocked: no answer, no media leg');

  const denied = await ringRig({ window: 'hidden' });
  denied.state.next.push({ kind: 'denied' });
  ring(denied);
  denied.notes.made[0].action(0);
  await denied.settle();
  assert.deepEqual([denied.call.view().state, types(denied), denied.notes.made[0].closed, denied.notes.made.length], ['mic-denied', [], 1, 1], 'recoverable: the card offers Accept again');
});

test('MSGR-15.13 AC1j Decline sends ONE hangup (no reason), also after a double action or the card\'s Decline; the notification is closed', async () => {
  const rig = await ringRig({ window: 'hidden' });
  ring(rig);
  rig.notes.made[0].action(1); rig.notes.made[0].legacyAction(1); rig.notes.made[0].action(1);
  await rig.settle();
  assert.equal(rig.sent.length, 1);
  assert.deepEqual([rig.sent[0].aci, rig.sent[0].doc.type, Object.hasOwn(rig.sent[0].doc, 'reason')], [peerAci, 'hangup', false]);
  assert.deepEqual([rig.call.view().state, rig.call.view().reason, rig.notes.made[0].closed], ['ended', 'hangup', 1]);
  rig.call.end(); // the card's Decline / Close after it
  ring(rig); // a replay of the declined offer inside the 60 s window
  await rig.settle();
  assert.deepEqual([types(rig), rig.notes.made.length], [['hangup'], 1]);
  const card = await ringRig({ window: 'hidden' });
  ring(card);
  card.call.end();
  card.notes.made[0].action(1); card.notes.made[0].action(0);
  await card.settle();
  assert.deepEqual([types(card), card.notes.made[0].closed], [['hangup'], 1], 'the card\'s Decline closes the notification and an action after it is inert');
});

test('MSGR-15.13 AC1k timeout, decline, dismissal and the peer hanging up stay distinct: only a decline sends', async () => {
  const timeout = await ringRig({ window: 'hidden' });
  ring(timeout); timeout.advance(offerTimeoutMs);
  assert.deepEqual([types(timeout), timeout.call.view().reason, timeout.notes.made[0].closed], [[], 'timeout', 1]);
  const dismissed = await ringRig({ window: 'hidden' });
  ring(dismissed); dismissed.notes.made[0].emit('close');
  assert.deepEqual([types(dismissed), dismissed.call.view().state, dismissed.notes.made[0].closed], [[], 'ringing', 0]);
  dismissed.advance(offerTimeoutMs);
  assert.deepEqual([dismissed.call.view().reason, dismissed.notes.made[0].closed], ['timeout', 1], 'a dismissed ring still ends at its own timer');
  const peer = await ringRig({ window: 'hidden' });
  ring(peer); peer.call.received(peerAci, hangupDoc(), peer.clock.now);
  assert.deepEqual([types(peer), peer.call.view().reason, peer.notes.made[0].closed], [[], 'peer-hangup', 1]);
  const declined = await ringRig({ window: 'hidden' });
  ring(declined); declined.notes.made[0].action(1);
  assert.deepEqual([types(declined), declined.call.view().reason], [['hangup'], 'hangup']);
});

test('MSGR-15.13 AC2a nothing in src claims a push wake or a ring while the app is closed', async () => {
  const files = (await readdir(new URL('../src/', import.meta.url), { recursive: true })).filter((f) => /\.(ts|js|cjs|html|css)$/.test(f));
  assert.ok(files.length > 100, 'the scan saw the source tree');
  for (const file of files) {
    const text = await read(`src/${file}`);
    assert.doesNotMatch(text, /pushNotifications|registerForAPNSNotifications|\/v1\/accounts\/(apn|gcm)/, file);
    assert.doesNotMatch(text, /rings? (while|when) the app (is )?(closed|quit|not running)/i, file);
  }
  const rig = await ringRig();
  assert.equal(typeof rig.ring.callRingCopy.voice, 'string', 'the module that rings is the one scanned');
});

test('MSGR-15.13 AC2b an offer delivered at launch that is older than the stale bound (or dated in the future) is a missed call: no ring, no notification, no busy', async () => {
  for (const delta of [-(staleOfferMs + 1), staleOfferMs + 1]) {
    const rig = await ringRig({ window: 'hidden' });
    rig.call.received(peerAci, offer(), rig.clock.now + delta);
    await rig.settle();
    assert.deepEqual([rig.notes.made.length, types(rig), rig.call.view().state], [0, [], 'idle'], `sentAt ${delta} ms from now`);
  }
});

test('MSGR-15.13 AC2c before-quit latches the ringer off: the shown notification is closed and no later ring makes one; the wiring is in call-compose.ts', async () => {
  const rig = await ringRig({ window: 'hidden' });
  ring(rig);
  rig.call.stop();
  assert.equal(rig.notes.made[0].closed, 1);
  rig.call.end();
  rig.call.received(peerAci, offer({ callId: secondCallId }), rig.clock.now);
  assert.equal(rig.notes.made.length, 1, 'no notification after quit');
  rig.notes.made[0].action(0);
  await rig.settle();
  assert.deepEqual(types(rig), ['hangup'], 'only the quit\'s own end(); a late Answer does nothing');
  const compose = await read('src/main/call-compose.ts'), main = await read('src/main/main.ts');
  assert.match(compose, /app\.on\('before-quit', \(\) => call\.stop\(\)\);/);
  assert.match(main, /app\.on\('before-quit', \(\) => \{ voiceSuspended = true; protectVoice\(\); call\.end\(\); updater\.stop\(\); void usernamesSettings\.flushCopy\(\); \}\);/, 'main.ts\'s own line is unchanged');
});

test('MSGR-15.13 AC2d the docs say it rings only while the app runs, with no push wake, and claim nothing more', async () => {
  const claude = await read('CLAUDE.md'), manual = await read('docs/manual-tests.md');
  assert.match(claude, /ring only while the (app|process) runs/);
  assert.match(claude, /no push wake/i);
  assert.match(manual, /## MSGR-15\.13-DESKTOP/);
  const section = manual.slice(manual.indexOf('## MSGR-15.13-DESKTOP'));
  assert.match(section, /PENDING/);
  assert.match(section, /ring only while the app runs/);
  for (const text of [claude, manual]) assert.doesNotMatch(text, /rings? (while|when) the app (is )?(closed|quit|not running)/i);
});

test('MSGR-15.13 AC2e a replayed offer is one notification; a second call is busy with no notification of its own and the first still answers; the options hold no identity or SDP', async () => {
  const rig = await ringRig({ window: 'hidden' });
  ring(rig); ring(rig); ring(rig);
  assert.equal(rig.notes.made.length, 1);
  const other = '22222222-2222-4222-8222-222222222222';
  rig.call.received(other, offer({ callId: secondCallId }), rig.clock.now);
  rig.call.received(other, offer({ callId: secondCallId }), rig.clock.now);
  await rig.settle();
  assert.deepEqual(rig.sent.map((s) => [s.aci, s.doc.type, s.doc.callId]), [[other, 'busy', secondCallId]], 'ONE busy to the second caller, however often it repeats');
  assert.equal(rig.notes.made.length, 1, 'a busy call never rings');
  const wire = JSON.stringify(rig.notes.made.map((n) => n.options));
  for (const secret of [peerAci, rowRef, callId, secondCallId, 'quartz-sdp-canary', 'candidate', 'fingerprint']) assert.ok(!wire.includes(secret), `no ${secret} in the options`);
  rig.notes.made[0].action(0);
  await rig.settle();
  assert.equal(rig.call.view().state, 'connecting', 'the original ring still answers');
  assert.ok(types(rig).includes('answer'));
});

test('MSGR-15.13 AC2f an expired ring closes its notification, so no caller name lingers, and a late Answer sends nothing', async () => {
  const rig = await ringRig({ window: 'hidden' });
  ring(rig);
  assert.equal(rig.notes.made[0].closed, 0);
  rig.advance(offerTimeoutMs);
  assert.equal(rig.notes.made[0].closed, 1);
  rig.notes.made[0].action(0); rig.notes.made[0].action(1);
  await rig.settle();
  assert.deepEqual([types(rig), rig.legs.length], [[], 0]);
});

test('MSGR-15.13 AC2g a locked or protected chat, a locked screen, or any doubt shows only the generic copy; an unlisted chat shows nothing; no extra field; nothing logs', async () => {
  const logged = [];
  const originals = {};
  for (const name of ['log', 'info', 'warn', 'error', 'debug']) { originals[name] = console[name]; console[name] = (...args) => { logged.push(args); }; }
  try {
    const cases = [['redacted', (s) => { s.redacted = true; }], ['screen locked', (s) => { s.locked = true; }], ['redacted throws', (s) => { s.redactedThrows = true; }],
      ['members throw', (s) => { s.membersThrows = true; }]];
    for (const [name, setup] of cases) {
      const rig = await ringRig({ window: 'hidden' });
      setup(rig.sw);
      ring(rig);
      const [n] = rig.notes.made;
      assert.ok(n, `${name}: a generic notification`);
      assert.deepEqual([n.options.title, n.options.body], ['Incoming voice call', ''], name);
      assert.ok(!JSON.stringify(n.options).includes('Mara'), `${name}: no name`);
      for (const key of Object.keys(n.options)) assert.ok(['title', 'body', 'silent', 'urgency', 'timeoutType', 'actions'].includes(key), `${name}: no ${key}`);
    }
    const unlisted = await ringRig({ window: 'hidden', members: [member('Someone Else', 'd'.repeat(32))] });
    ring(unlisted);
    assert.equal(unlisted.notes.made.length, 0, 'a chat that is not listed shows nothing');
    const open = await ringRig({ window: 'hidden' });
    ring(open);
    assert.equal(open.sw.spy.length, 1, 'the redaction rule was asked for the listed chat');
    open.notes.made[0].action(1);
  } finally { Object.assign(console, originals); }
  assert.deepEqual(logged, [], 'nothing logs');
});

test('MSGR-15.13 AC2h the contract record owns nothing and its claims are the code\'s', async () => {
  const text = await read('contracts/msgr-15-13-desktop.yaml').catch(() => '');
  assert.ok(text.length > 0, 'contracts/msgr-15-13-desktop.yaml exists');
  const record = parseYamlSubset(text), rig = await ringRig();
  assert.equal(record.key, 'MSGR-15.13-DESKTOP');
  assert.doesNotMatch(text, /^\s*(capabilities|exposes):/m, 'no capability, no channel');
  const copy = rig.ring.callRingCopy;
  for (const word of [copy.voice, copy.video, copy.answer, copy.decline]) assert.ok(record.behavior.copy.includes(word), word);
  const callJs = await read('src/renderer/call.js');
  assert.ok(callJs.includes(`'${copy.voice}'`) && callJs.includes(`'${copy.video}'`), 'the copy is the card\'s, verbatim');
  assert.match(record.behavior.decline, /hangup document once/);
  assert.match(record.behavior.pushWake, /^none/);
  assert.match(record.localState.stored, /^nothing/);
  assert.match(record.behavior.answer, /acceptRing/);
});

test('MSGR-15.13 AC1l the production wiring: call-compose builds the call through withRinging; main.ts routes the closed window to windowClosed and passes the lock rules', async () => {
  const compose = await read('src/main/call-compose.ts'), main = await read('src/main/main.ts');
  assert.match(compose, /withRinging\(createCall,/);
  assert.match(compose, /surface: \(\) => surfaceWindow\(ports\.window\(\), ports\.open\)/);
  assert.match(compose, /actions: process\.platform === 'darwin' \|\| process\.platform === 'win32'/);
  assert.match(main, /redacted: \(m\) => screenshots\.redactedMember\(m\), display: screenshots\.display, screenLocked: \(\) => protection\.reasons\(\)\.locked, open: \(\) => void openWindow\(\)/);
  assert.match(main, /mainWindow = null; if \(call\.windows\.word\(\) === 'none'\) call\.windowClosed\(\);/, 'MSGR-15.11-DESKTOP: only a call with no window of its own');
  assert.ok(main.split('\n').length <= 700, 'main.ts stays within the size gate');
});

test('MSGR-15.13 R1 the card\'s Accept answers once and its Decline sends one hangup (the state machine alone, no ring)', async () => {
  const f = callFixture();
  f.call.received(peerAci, offer(), f.clock.now);
  assert.equal(await f.call.accept(), true);
  assert.deepEqual(f.sent.map((s) => s.doc.type), ['answer']);
  const g = callFixture();
  g.call.received(peerAci, offer(), g.clock.now);
  g.call.end(); g.call.end();
  assert.deepEqual(g.sent.map((s) => s.doc.type), ['hangup']);
});

test('MSGR-15.13 R2 CallView, the state words and the call.* channels are unchanged: no new capability, no token', () => {
  const f = callFixture();
  assert.deepEqual(Object.keys(f.call.view()), viewKeys);
  assert.deepEqual([...callStates], ['unlinked', 'idle', 'fetching-relay', 'relay-unavailable', 'requesting-mic', 'mic-denied', 'mic-off', 'calling', 'ringing', 'connecting', 'in-call', 'signaling-reconnecting', 'ended']);
  const names = Object.keys(capabilities).filter((c) => c.startsWith('call.')).sort();
  // MSGR-15.11-DESKTOP added call.window (the call window's show / Back to chat); the ring itself still adds no channel.
  // MSGR-15.12-DESKTOP added the four share channels (call.share, call.shareList, call.shareSource, call.shareStop); the ring itself still adds none.
  assert.deepEqual(names, ['call.accept', 'call.camera', 'call.end', 'call.mute', 'call.peer', 'call.place', 'call.share', 'call.shareList', 'call.shareSource', 'call.shareStop', 'call.status', 'call.switchCamera', 'call.videoArea', 'call.window']);
});

test('MSGR-15.13 R8 closing the window during a connected call still hangs up exactly once', async () => {
  const rig = await ringRig({ window: 'focused' }).catch(() => null);
  const f = rig ?? callFixture();
  f.call.received(peerAci, offer(), f.clock.now);
  await f.call.accept();
  const close = () => (rig ? f.call.windowClosed() : f.call.end());
  close(); close();
  assert.deepEqual(f.sent.map((s) => s.doc.type), ['answer', 'hangup']);
});
