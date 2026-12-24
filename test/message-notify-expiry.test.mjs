// MSGR-16.6-DESKTOP AC1 expiry (review round 1, important): a disappearing timer longer than Node's setTimeout limit (2^31-1 ms; the
// 4-week preset is 2419200 s, about 2.42e9 ms) must not close its notification at once. Over the policy module itself with a timer port
// that behaves as Node's setTimeout does: it RECORDS every armed delay and fires a delay above 2^31-1 after 1 ms (Node's clamp).
// Pre-fix red run retained as fixtures/notifications/retained/msgr-16-6-prefix-red.log (fixtures/notifications/prefix-red-msgr-16-6.mjs <base>).
import test from 'node:test';
import assert from 'node:assert/strict';
// Loaded tolerantly, so the retained pre-fix run (a base with no message notifier) fails each test on its own missing behavior.
const notifyModule = await import('../dist/main/message-notify.js').catch(() => ({}));

const maxTimerMs = 2147483647, fourWeeksMs = 2419200 * 1000;

/** One listed direct chat whose live message expires `expiresIn` ms after the clock's start; Node-like timers on a controlled clock. */
function scenario(expiresIn = fourWeeksMs) {
  const clock = { now: 1_000_000 }, delays = [], timers = [], closeReasons = [], posted = [];
  const expiresAt = clock.now + expiresIn;
  const member = { id: 'conv-a', aci: 'aci-a', groupId: null, timerSeconds: 2419200, row: { ref: 'ref-a', title: 'Alice', kind: 'direct' } };
  let locked = false;
  const n = notifyModule.createMessageNotifier({ members: () => [member], pending: () => [], history: () => ({ quotable: () => ({ text: 'hi', expiresAt }), holds: () => true }),
    attachmentKind: () => null, names: () => new Map(), level: () => 'nameAndMessage', chatNotify: () => 'all', focused: () => false, locked: () => locked, redacted: () => false,
    platform: () => notifyModule.platformActions('linux'), supported: () => true,
    notify: (o) => { posted.push(o); return { close: () => undefined, on: () => undefined }; },
    send: async () => undefined, markRead: async () => undefined, surface: () => undefined,
    timer: (fn, ms) => { delays.push(ms); const t = { at: clock.now + (ms > maxTimerMs ? 1 : ms), fn, cancelled: false }; timers.push(t); return () => { t.cancelled = true; }; },
    now: () => clock.now, closed: (ref, reason) => { closeReasons.push(reason); } });
  /** Moves the clock and fires every due timer (including ones a fired timer re-arms that are due too). */
  const advance = (ms) => {
    clock.now += ms;
    for (let due = timers.filter((t) => !t.cancelled && t.at <= clock.now); due.length > 0; due = timers.filter((t) => !t.cancelled && t.at <= clock.now)) {
      for (const t of due) { t.cancelled = true; t.fn(); }
    }
  };
  return { n, clock, delays, closeReasons, posted, advance, expiresAt, lock: () => { locked = true; n.lockChanged(true); } };
}

test('MSGR-16.6 AC1 expiry overflow: a 4-week timer never arms a delay above 2^31-1 ms', () => {
  const s = scenario();
  s.n.received('conv-a', 'aci-a', 5000);
  assert.equal(s.posted.length, 1, 'control: shown');
  assert.ok(s.delays.length >= 1, 'an expiry timer is armed');
  assert.deepEqual(s.delays.filter((ms) => ms > maxTimerMs), [], 'every armed delay fits setTimeout');
});

test('MSGR-16.6 AC1 expiry overflow: the 4-week notification is still live after 2^31 ms and closes `expired` exactly once at its expiry', () => {
  const s = scenario();
  s.n.received('conv-a', 'aci-a', 5000);
  s.advance(1);
  assert.deepEqual(s.closeReasons, [], 'not closed by a clamped 1 ms timer');
  s.advance(2 ** 31);
  assert.deepEqual(s.closeReasons, [], 'still live after 2^31 ms');
  s.advance(s.expiresAt - s.clock.now - 1);
  assert.deepEqual(s.closeReasons, [], 'not yet, 1 ms before');
  s.advance(1);
  assert.deepEqual(s.closeReasons, ['expired'], 'exactly one expired close, at its expiry');
  s.advance(fourWeeksMs);
  assert.deepEqual(s.closeReasons, ['expired'], 'nothing re-armed after it closed');
});

test('MSGR-16.6 AC1 expiry overflow: the lock\'s generic replacement of a 4-week chat re-arms within the limit and stays live', () => {
  const s = scenario();
  s.n.received('conv-a', 'aci-a', 5000);
  const before = s.delays.length;
  s.lock();
  assert.deepEqual([s.posted.length, s.closeReasons], [2, ['locked']], 'the named one closed, ONE replacement posted');
  assert.ok(s.delays.length > before, 'the replacement arms its own expiry');
  assert.deepEqual(s.delays.slice(before).filter((ms) => ms > maxTimerMs), [], 'its delay fits setTimeout too');
  s.advance(2 ** 31);
  assert.deepEqual(s.closeReasons, ['locked'], 'the replacement is still live');
  s.advance(s.expiresAt - s.clock.now);
  assert.deepEqual(s.closeReasons, ['locked', 'expired']);
});

test('MSGR-16.6 AC1 expiry overflow: a short timer still arms ONE timer of exactly its delay (control)', () => {
  const s = scenario(3_600_000);
  s.n.received('conv-a', 'aci-a', 5000);
  assert.deepEqual(s.delays, [3_600_000]);
  s.advance(3_600_000);
  assert.deepEqual(s.closeReasons, ['expired']);
});
