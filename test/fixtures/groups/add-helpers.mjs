// TEST BUILD ONLY (MSGR-15.6-DESKTOP): the scenario helpers the Add members suites share over fixtures/groups/state.mjs (the production
// services, the real encrypted store, the production message path, only msgr-server's group routes faked): a new accepted contact the
// relay knows an account for, a rewrite of the stored Book club, the production capability calls and a recording view of the message
// lane the groupKey hand-off rides.
import { readApplied } from '../../../dist/main/sync.js';
import { unpad } from '../../../dist/main/sync-codec.js';
import { alice, bookClub } from './state.mjs';

export const GROUP = 'Book club', dora = '55555555-5555-4555-8555-555555555555';
export const word = (state, notice = '') => ({ schemaVersion: 1, state, notice });

/** A new accepted direct contact (a contact and a chat titled Dora Vance) the relay knows an account for; `at` = her last activity. */
export async function addDora(x, at = null) {
  x.relay.accounts.push(dora);
  const store = x.f.h.store(), a = readApplied(store);
  await store.put('profile', 'linked-state', { ...a, contacts: [...a.contacts, { aci: dora, numberHashes: [], username: 'dora.11' }],
    conversations: [...a.conversations, { id: 'conv-dora', kind: 'direct', recipientAci: dora, title: 'Dora Vance', blocked: false, pinned: false, requestState: 'accepted', timerSeconds: 0 }] });
  if (at !== null) await x.f.h.chats.recordConversationActivity('conv-dora', { at, unreadCount: 0, mentioned: false });
}
/** `titles.length` more accepted direct contacts (a contact and a chat each) the relay knows accounts for; answers their acis in order. */
export async function addPeople(x, titles) {
  const acis = titles.map((_, i) => `66666666-6666-4666-8666-${String(i + 1).padStart(12, '0')}`);
  x.relay.accounts.push(...acis);
  const store = x.f.h.store(), a = readApplied(store);
  await store.put('profile', 'linked-state', { ...a, contacts: [...a.contacts, ...acis.map((aci, i) => ({ aci, numberHashes: [], username: `p${i}.11` }))],
    conversations: [...a.conversations, ...acis.map((aci, i) => ({ id: `conv-p${i}`, kind: 'direct', recipientAci: aci, title: titles[i], blocked: false, pinned: false,
      requestState: 'accepted', timerSeconds: 0 }))] });
  return acis;
}
/** Counts the linked-state reads the member service (groups-add.ts included) makes through its own store port. */
export function countLinkedReads(x) {
  const counter = { n: 0 }, views = new WeakMap();
  x.dialog.storeView = (s) => {
    if (!views.has(s)) views.set(s, Object.freeze(Object.create(s, { get: { value: (ns, id) => { if (ns === 'profile' && id === 'linked-state') counter.n++; return s.get(ns, id); } } })));
    return views.get(s);
  };
  return counter;
}
/** MSGR-11.247-DESKTOP: counts the numeric index reads of the linked state's `conversations` array the member service makes (a Proxy behind its store port). */
export function countConversationReads(x) {
  const counter = { n: 0 };
  x.dialog.storeView = (s) => Object.freeze(Object.create(s, { get: { value: (ns, id) => {
    const v = s.get(ns, id);
    if (ns !== 'profile' || id !== 'linked-state' || !v) return v;
    return { ...v, conversations: new Proxy(v.conversations, { get: (target, key, receiver) => { if (typeof key === 'string' && /^\d+$/.test(key)) counter.n++; return Reflect.get(target, key, receiver); } }) };
  } } }));
  return counter;
}
/** Rewrites the stored Book club (members / permissions) in the applied state. */
export async function setStored(x, change) {
  const store = x.f.h.store(), a = readApplied(store);
  await store.put('profile', 'linked-state', { ...a, groups: a.groups.map((g) => (g.groupId === bookClub ? { ...g, ...change(g) } : g)) });
}
export const candidates = (x, ref) => x.call('groups.addCandidates', { ref });
export const pick = (answer, tab, name) => answer.rows.find((r) => r.tab === tab && r.name === name);
export const add = (x, ref, ...rows) => x.call('groups.addMembers', { ref, refs: rows.map((r) => r.ref).join(' ') });
/** Records every groupKey hand-off the lane is asked for; Alice's go through the real lane, the others are taken at once. */
export function laneLog(x) {
  const real = x.f.messages.pinLane(), items = [];
  x.dialog.lane = { ready: () => real.ready(), stamp: () => real.stamp(),
    queue: (r, item, first) => { items.push({ peerAci: item.peerAci, doc: JSON.parse(unpad(Buffer.from(item.doc, 'base64')).toString('utf8')) }); return item.peerAci === alice ? real.queue(r, item, first) : Promise.resolve('queued'); } };
  return items;
}
export const keysFor = async (x, aci, id = 1) => (await x.f.reads(x.f.device(aci, id))).map((d) => JSON.parse(d.text)).filter((d) => d.kind === 'groupKey');
export const chatOf = (x) => x.f.h.chats.members().find((m) => m.groupId === bookClub);
export const noticeRows = (x) => x.f.h.search.transcript(chatOf(x).row.ref, null).messages.filter((m) => m.notice !== null);
/** A local-time instant `daysAgo` days before the fixture clock's day, at `hour` (the recency lines are local-day words). */
export const local = (daysAgo, hour = 12) => { const d = new Date(1800000900000); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo, hour).getTime(); };
