// TEST BUILD ONLY (MSGR-15.15-DESKTOP): the PRODUCTION call history over controlled edges. Production parts: call.ts createCall (the machine
// call-compose.ts builds), call-history.ts createCallHistory, search.ts createMessageSearch (the system row) and the real ENCRYPTED device store
// (openDeviceStore over the controlled OS secret store). Fakes sit only at the edges: the clock and timers fired by hand, the sealed call steps
// and the media leg (fixtures/calls/state.mjs), and the chat list (chats.ts members / activity / recordConversationActivity, recorded). A relaunch
// is a store close + reopen over the same directory with fresh services. dist/main/call-history.js is imported through a guard, so on a base
// without it every test fails as an assertion, never as a load error. Wire-level delivery (the sealed libsignal envelope) is messages.ts's, whose
// production call.received entry these tests drive directly, exactly as fixtures/calls/ring.mjs does.
import assert from 'node:assert/strict';
import { chatRef } from '../../../dist/main/chats.js';
import { openDeviceStore } from '../../../dist/main/device-store.js';
import { createMessageSearch } from '../../../dist/main/search.js';
import { callPorts, createCall, peerAci, sdp } from './state.mjs';

export const callId = '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e', secondCallId = '4a3c9d2e-5f6b-4c7d-8e8f-9a0b1c2d3e4f', thirdCallId = '5b4dae3f-6a7c-4d8e-9f9a-0b1c2d3e4f50';
export const bobAci = '22222222-2222-4222-8222-222222222222', unlistedAci = '99999999-9999-4999-8999-999999999999';
export const aliceConv = 'conv-alice', bobConv = 'conv-bob';
export const aliceRef = chatRef(aliceConv), bobRef = chatRef(bobConv);
export { chatRef, peerAci, sdp };
export const loadHistory = async () => import('../../../dist/main/call-history.js').catch(() => null);

const member = (id, ref, aci, title, timerSeconds = 0) => ({ row: { ref, title, kind: 'direct', pinned: false }, aci, groupId: null, id, timerSeconds });

/** One launch over `dataDir`: the store, the services and the switches. */
export async function historyRig({ dataDir, secretStore, timers = {}, uuid = callId, withBob = true } = {}) {
  const mod = await loadHistory();
  assert.ok(mod && typeof mod.createCallHistory === 'function', 'dist/main/call-history.js exports createCallHistory (MSGR-15.15-DESKTOP)');
  const opened = await openDeviceStore(dataDir, secretStore);
  assert.equal(opened.ok, true, 'the store opens');
  const f = callPorts({ peers: { [aliceRef]: peerAci, ...(withBob ? { [bobRef]: bobAci } : {}) } });
  f.ports.uuid = () => uuid;
  const sw = { open: true, failPut: null, puts: [], members: [member(aliceConv, aliceRef, peerAci, 'Alice Liddell', timers.alice ?? 0),
    ...(withBob ? [member(bobConv, bobRef, bobAci, 'Bob Stone', timers.bob ?? 0)] : [])] };
  const store = { get: (ns, id) => opened.store.get(ns, id), recordToken: (ns, id) => opened.store.recordToken?.(ns, id),
    put: async (ns, id, value, batch) => {
      if (sw.failPut?.(ns, id)) { sw.failPut = null; throw new Error('injected write failure'); }
      sw.puts.push([ns, id]);
      return opened.store.put(ns, id, value, batch);
    } };
  const search = createMessageSearch({ store: () => (sw.open ? opened.store : null), linked: () => f.state.linked, now: () => f.clock.now });
  const activity = new Map(), activityLog = [];
  const chats = { members: () => sw.members, activity: (id) => activity.get(id) ?? null, settled: async () => undefined,
    async recordConversationActivity(id, a) { activityLog.push([id, a]); const cur = activity.get(id); if (!cur || a.at >= cur.at) activity.set(id, a); },
    async removeLocal(id) { sw.members = sw.members.filter((m) => m.id !== id); } };
  const history = mod.createCallHistory({ store: () => (sw.open ? store : null), linked: () => f.state.linked, now: () => f.clock.now, chats: () => chats, search: () => search });
  const call = createCall({ ...f.ports, history: (event) => history.record(event), seen: (id) => history.known(id) });
  const offer = (extra = {}) => ({ callId, type: 'offer', video: false, sdp: sdp({ byte: 'CD' }), ...extra });
  const rig = { mod, opened, store, search, history, chats, activity, activityLog, call, f, sw, offer,
    /** A peer's offer delivered through the production received(); `age` is how old its envelope is. */
    ring: (extra = {}, from = peerAci, age = 0) => call.received(from, offer(extra), f.clock.now - age),
    hangup: (id = callId) => call.received(peerAci, { callId: id, type: 'hangup', video: false }, f.clock.now),
    settle: async () => { await history.settled(); await search.settled?.(); },
    /** The system rows of Alice's chat (a `notice` slot each). */
    notices: (ref = aliceRef) => (search.transcript(ref, null)?.messages ?? []).filter((m) => m.notice !== null),
    rows: () => history.view().rows,
    close: async () => { await history.settled(); history.release(); search.release(); opened.store.close(); } };
  return rig;
}
