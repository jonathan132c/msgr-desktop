// MSGR-15.9-DESKTOP: unlink (the ONE MSGR-12.9 wipe, wipeSequence from dist/main/unlink.js) during a live call. The
// steps are composed as main.ts composes them: stopLink stops the call FIRST (microphone released, timers cancelled,
// nothing sent), then the store closes, so the call cipher finds no store and refuses: there is no plaintext path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { callPlaintext } from '../dist/main/call-codec.js';
import { offerTimeoutMs } from '../dist/main/call.js';
import { wipeSequence } from '../dist/main/unlink.js';
import { aliceAci, bobAci, reaches, sends, twoPeers } from './fixtures/call/harness.mjs';

async function inCall() {
  const h = await twoPeers();
  await h.alice.session.place(bobAci);
  await reaches(h.bob, 'ringing');
  await h.bob.session.accept();
  await reaches(h.alice, 'in-call');
  return h;
}

test('a wipe mid-call stops the call before the store closes, sends nothing, and leaves ended(unlinked) for good', async () => {
  const h = await inCall();
  try {
    const steps = [], before = sends(h.relay, aliceAci).length;
    const wipe = wipeSequence({
      stopLink: () => { steps.push('stopLink'); h.alice.session.stop(); },
      closeStore: async () => { steps.push(`closeStore:media=${h.alice.bridge.task().task}:mic=${h.alice.bridge.port.active()}`); h.alice.closeStore(); },
      wipeState: async () => { steps.push('wipeState'); }, resetWindows: () => { steps.push('resetWindows'); }, relink: async () => { steps.push('relink'); },
    });
    await wipe(null);
    assert.deepEqual(steps, ['stopLink', 'closeStore:media=stop:mic=false', 'wipeState', 'resetWindows', 'relink'],
      'the media stop is queued and the microphone permission closed before the store closes');
    assert.deepEqual(h.alice.session.status(), { state: 'ended', reason: 'unlinked', peer: bobAci });
    assert.equal(h.alice.timers.live(offerTimeoutMs).length, 0, 'no timer survives the wipe');
    await h.alice.renderer.tasks.find((t) => t.task === 'stop', 'alice media stopped');
    assert.ok(h.alice.renderer.tracks.every((t) => t.stopped), 'every microphone track stopped');
    await h.alice.settled();
    assert.equal(sends(h.relay, aliceAci).length, before, 'the wipe sends no hangup and no other signal');
    // For good: no new call, and the closed store refuses to seal anything.
    assert.equal((await h.alice.session.place(bobAci)).reason, 'unlinked');
    assert.equal((await h.alice.session.end()).reason, 'unlinked');
    assert.deepEqual(await h.alice.cipher.seal(bobAci, callPlaintext({ v: 1, kind: 'call', callId: 'x', type: 'hangup', video: false })), []);
    assert.equal(sends(h.relay, aliceAci).length, before);
  } finally { await h.cleanup(); }
});

test('an envelope arriving after the wipe opens to nothing (closed store) and the stopped call neither acts nor replies', async () => {
  const h = await inCall();
  try {
    h.bob.session.stop(); h.bob.closeStore();
    const before = sends(h.relay, bobAci).length, seen = h.bob.docs.items.length;
    await h.alice.session.end();
    await h.bob.docs.next(seen, 'the post-wipe envelope reached the sink');
    await h.bob.settled();
    assert.equal(h.bob.docs.items[seen], null, 'the closed store opened nothing: no plaintext fallback');
    assert.deepEqual(h.bob.session.status(), { state: 'ended', reason: 'unlinked', peer: aliceAci });
    assert.equal(sends(h.relay, bobAci).length, before, 'no reply of any kind');
  } finally { await h.cleanup(); }
});

test('main.ts stops the call in the first wipe step (with playback, before the link and the store), composes a fresh one on relink, and stops it on quit', async () => {
  const main = await readFile(new URL('../src/main/main.ts', import.meta.url), 'utf8');
  assert.match(main, /stopLink: \(\) => \{ voiceSuspended = true; protectVoice\(\); call\.session\.stop\(\); link\.stop\(\);/);
  assert.match(main, /relink: async \(\) => \{ prekeys = composePrekeys\(\); await composeLink\(\); call = composeCalls\(\);/);
  assert.match(main, /app\.on\('will-quit', \(\) => \{[^\n]*call\.session\.stop\(\);/);
  assert.match(main, /setPermissionRequestHandler\([^\n]*\n\s*callback\(callMediaPermission\(permission, details, entrypoint, call\.micWanted\(\)\) \|\| permissionDecision\(\)\)\)/);
  assert.match(main, /setPermissionCheckHandler\([^\n]*\n\s*callMediaCheck\(permission, details, entrypoint, call\.micWanted\(\)\) \|\| permissionDecision\(\)\)/);
});
