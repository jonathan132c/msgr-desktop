// TEST BUILD ONLY (MSGR-16.4-DESKTOP): the Settings > Username service and boundary composed as main.ts composes them, over a
// REAL encrypted device store (openDeviceStore with the controlled OS-secret-store fake) whose applied initial state is written
// by the production merge of the retained MSGR-7.4-IOS vector (settings.username 'phone.42', or omitted), the PRODUCTION
// clients (username-ports.ts) over the relay fake (fixtures/username/relay.mjs), and the production account-state reducer for
// emit's local apply (account-sync-reducers.ts applyAccountEvent; the sealed own-device send is the harness suite's, see
// username-sync.test.mjs). FAKES: the network edge, the clipboard, the timer port and the clock. Nothing sleeps.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyAccountEvent } from '../../../dist/main/account-sync-reducers.js';
import { openDeviceStore } from '../../../dist/main/device-store.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { decodeLinkedState } from '../../../dist/main/sync-codec.js';
import { linkedStateRecordId, mergeSnapshot, syncNamespace } from '../../../dist/main/sync.js';
import { createUsernames } from '../../../dist/main/username.js';
import { usernameBoundary } from '../../../dist/main/username-boundary.js';
import { httpsUsernameChange, httpsUsernameLink } from '../../../dist/main/username-ports.js';
import { fakeSecretStore } from '../fake-secret-store.mjs';
import { vector } from '../sync/phone.mjs';
import { fakeClipboard, fakeTimers, usernameRelay } from './relay.mjs';

export const T = 1800000900000, base = 'https://msgr.example', entry = 'file:///app/dist/renderer/index.html';
export const ownAci = '99999999-9999-4999-8999-999999999999';
/** This device's credentials: the password is a canary no answer, link or clipboard write may ever carry. */
export const auth = Object.freeze({ username: `${ownAci}.2`, password: 'DEVICE-PASSWORD-CANARY-7f3a' });

export async function applySnapshot(store, { username = true } = {}) {
  const doc = JSON.parse(vector.snapshot);
  if (!username) delete doc.settings.username;
  const state = decodeLinkedState(Buffer.from(JSON.stringify(doc), 'utf8'));
  assert.ok(state, 'the production codec accepts the snapshot');
  await store.put(syncNamespace, linkedStateRecordId, mergeSnapshot(null, state, { timestamp: vector.timestamp, snapshotId: '0f0e0d0c-0b0a-4908-8706-050403020100' }));
}

/** Composes the service over `dataDir` (a fresh scratch dir unless given), the snapshot applied on first open. `count`
 *  (MSGR-11.113-DESKTOP): the service reads the store through a pass-through that counts each get / recordToken by
 *  `<op> <namespace>/<id>` in `counts` (the store, its records and its token semantics unchanged). */
export async function usernameFixture(t, { dataDir = null, secretStore = null, relay = usernameRelay(), username = true, now = T, count = false } = {}) {
  const dir = dataDir ?? await mkdtemp(join(tmpdir(), 'msgr-username-'));
  if (!dataDir) t.after(() => rm(dir, { recursive: true, force: true }));
  const secret = secretStore ?? fakeSecretStore().store;
  const opened = await openDeviceStore(dir, secret);
  assert.equal(opened.ok, true, 'the store opens');
  const store = opened.store;
  if (!dataDir) await applySnapshot(store, { username });
  const clock = { now }, link = { linked: true }, emitted = [], clipboard = fakeClipboard(), timers = fakeTimers();
  const emit = async (event) => {
    emitted.push(event);
    await applyAccountEvent({ store, ownAci, history: null, activity: null }, event);
    return 'sent';
  };
  const counts = new Map(), bump = (key) => counts.set(key, (counts.get(key) ?? 0) + 1);
  const seen = !count ? store : Object.freeze({ get: (ns, id) => { bump(`get ${ns}/${id}`); return store.get(ns, id); }, put: (ns, id, v) => store.put(ns, id, v),
    recordToken: (ns, id) => { bump(`token ${ns}/${id}`); return store.recordToken(ns, id); } });
  const service = createUsernames({ store: () => seen, linked: () => link.linked, change: () => httpsUsernameChange((...a) => relay.send(...a), () => auth),
    links: () => httpsUsernameLink((...a) => relay.send(...a), () => auth), base: () => base, emit, clipboard, timer: timers.timer, now: () => clock.now });
  const handlers = usernameBoundary(() => service);
  const answers = [];
  const call = async (channel, payload = {}, senderUrl = entry) => {
    const answer = await dispatchCapability(handlers, { senderUrl, entrypoint: entry, channel, payload });
    answers.push(JSON.stringify(answer));
    return answer;
  };
  const close = async () => { await service.settled(); store.close(); };
  /** A relaunch: this store closed, the same directory reopened with a fresh service (the relay keeps its state). */
  const relaunch = async () => { await close(); return usernameFixture(t, { dataDir: dir, secretStore: secret, relay, now: clock.now }); };
  return { dir, store, service, handlers, call, answers, relay, clock, link, emitted, clipboard, timers, close, relaunch, counts };
}
