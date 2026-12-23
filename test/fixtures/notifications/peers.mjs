// TEST BUILD ONLY (MSGR-16.6-DESKTOP): the senders the notification suites share, over fixtures/messages/harness.mjs (real libsignal peers, the
// production receive path). `pair` installs a peer's session to this computer: the first peer takes the harness's published prekeys, a later one
// its own (a one-time prekey is consumed by a peer's first message).
import assert from 'node:assert/strict';
import { alice, bob, groupId } from '../messages/harness.mjs';
import { messageFrame, textDoc } from '../messages/peers.mjs';

export const ALICE = 'Alice Liddell', GROUP = 'Book club';
const paired = new WeakSet(), keyed = new WeakSet();
export async function pair(f, device) {
  if (paired.has(device)) return;
  paired.add(device);
  if (!paired.has(f)) { paired.add(f); await f.pairWith(device); return; }
  await device.installFromUpload(f.me(), await f.h.publishPrekeys(), f.h.ctx.registrationId);
}
/** Alice (device 1) sends `body` 1:1; waits for persistence, ack and the message path. Returns the document timestamp. */
export async function aliceSays(f, body, extra = {}) {
  f.h.clock.now += 1000;
  const a1 = f.device(alice, 1), T = f.h.clock.now;
  await pair(f, a1);
  await f.deliver([await f.frame(a1, textDoc(T, body, extra))]);
  return T;
}
/** `member` (Alice or Bob, an active member of the synced group) sends a group text; its sender key reaches this computer first. */
export async function saysInGroup(f, member, body) {
  f.h.clock.now += 1000;
  const d = f.device(member), T = f.h.clock.now;
  await pair(f, d);
  if (!keyed.has(d)) { keyed.add(d); await f.deliver([await f.frame(d, await d.distribution(groupId))]); }
  await f.deliver([messageFrame({ type: 'ciphertext', sourceAci: member, sourceDeviceId: 1, timestamp: T, groupId, content: await d.groupSeal(groupId, textDoc(T, body)) })]);
  return T;
}
export const bobSaysInGroup = (f, body) => saysInGroup(f, bob, body);
/** The content level, set through the production notifications.set. */
export const level = async (f, value) => assert.equal((await f.call('notifications.set', { level: value })).done, true, `fixture: level ${value}`);
/** The options every OS notification was shown with since the last call. */
export const shown = (f) => f.osNotifications.splice(0);
/** Every PUT this computer made to the relay. */
export const relayPuts = (f) => f.h.requests.filter((r) => r.method === 'PUT').length;
