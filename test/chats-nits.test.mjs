// MSGR-11.71-DESKTOP (MSGR-13.2-DESKTOP review nits N1, N2, N5; N4 and N6 are in workspace-ui.test.mjs; N3 is declined with
// its reasons in docs/evidence/chats-nits-msgr-11.71-desktop.md). Through the production chats.ts / chats-boundary.ts and dispatchCapability() over state written by
// production writers (fixtures/chats/state.mjs), and the verbatim ui.js + chats.js (fixtures/chats/chats-ui.mjs, whose timers
// run only on tick() / advance() and whose page visibility is setHidden()). Pre-fix red run retained as
// fixtures/chats/retained/msgr-11-71-prefix-red.log (fixtures/chats/prefix-red-msgr-11-71.mjs <base>).
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chatsFixture } from './fixtures/chats/state.mjs';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { createChats } from '../dist/main/chats.js';
import { syncNamespace, linkedStateRecordId } from '../dist/main/sync.js';
import { requestsFixture } from './fixtures/requests/state.mjs';

/** The UI over the fixture: the bridge answers through the production dispatcher (payloads JSON-cloned as IPC does). */
const ui = (f, options) => loadChatsUi((channel, payload) => f.call(channel, JSON.parse(JSON.stringify(payload))), options);
const statuses = (view) => view.calls.filter((c) => c.channel === 'chats.status').length;
const pending = (view) => view.timers.map((t) => t.ms);

test('MSGR-11.71 N1: after an unlink, chats.list / chats.contact answer found: false without waiting for the next chats.status', async () => {
  const f = await chatsFixture();
  try {
    await f.seed();
    const s = await f.call('chats.status');
    assert.equal(s.linked, true); assert.ok(s.rows > 0 && s.contacts > 0);
    // Control: while linked, rows and contacts are served from the snapshot that status derived.
    assert.equal((await f.call('chats.list', { index: 0 })).found, true);
    assert.equal((await f.call('chats.contact', { index: 0 })).found, true);
    // The production link port reads not linked once an unlink or wipe reset the link (main.ts: link.context().state).
    f.link.linked = false;
    assert.deepEqual(await f.call('chats.list', { index: 0 }), { schemaVersion: 1, found: false, ref: '', title: '', kind: '', onTop: false, timeLabel: '',
      unreadCount: 0, mentioned: false, draftPreview: '', activity: 0, composing: false, composingPhrase: '', verified: false, allowsShots: false, locked: false, notify: 'all' }, 'no stale row after the unlink');
    assert.deepEqual(await f.call('chats.contact', { index: 0 }), { schemaVersion: 1, found: false, ref: '', name: '', verified: false, allowsShots: false }, 'no stale picker contact');
    // Relinked, the next status derives a fresh snapshot that lists again (the stale-snapshot guard refuses only a dead one).
    f.link.linked = true;
    assert.equal((await f.call('chats.status')).linked, true);
    assert.equal((await f.call('chats.list', { index: 0 })).found, true);
  } finally { await f.cleanup(); }
});

test('MSGR-11.71 N2: chats.status polls every second while visible, every five seconds while hidden, and is re-armed at one second on showing', async () => {
  const f = await chatsFixture();
  try {
    const view = await ui(f);
    await view.rendered(1); await view.armed(1);
    assert.deepEqual(pending(view), [1000], 'visible: the one-second cadence (control)');
    // Hidden: the timer armed while visible still fires once; every re-arm after it is the hidden cadence.
    view.setHidden(true);
    view.tick(); await view.rendered(2); await view.armed(2);
    assert.deepEqual(pending(view), [5000], 'hidden: re-armed at five seconds');
    const hidden = statuses(view);
    await view.advance(4999);
    assert.equal(statuses(view), hidden, 'no one-second polls while hidden (timer expiry)');
    // An explicit ask (toasts.js's catch-up) is still answered at once while hidden, and arms nothing.
    view.rows.dispatch('msgr:chats-refresh'); await view.rendered(3);
    assert.equal(statuses(view), hidden + 1, 'msgr:chats-refresh answers at once');
    assert.deepEqual(pending(view), [5000]);
    // Showing the page re-arms the pending hidden-cadence timer at one second, then the visible cadence holds.
    view.setHidden(false); await view.armed(3);
    assert.deepEqual(pending(view), [1000], 'visible again: never more than a second stale');
    view.tick(); await view.rendered(4); await view.armed(4);
    assert.deepEqual(pending(view), [1000], 'visible: the one-second cadence again');
  } finally { await f.cleanup(); }
});

test('MSGR-11.71 N5: with no offerable contact the picker says so and never shows "No matching contact", typed or not', async () => {
  const f = await chatsFixture({ applied: false });
  try {
    const view = await ui(f);
    const shown = await view.rendered(1);
    assert.equal(shown.compose, 'enabled', 'linked: New message opens');
    view.compose.click();
    const ready = await view.pickerStep(1);
    assert.deepEqual([ready.state, ready.options, ready.empty, ready.note], ['ready', [], false, 'No contacts on this device yet.']);
    view.type('le');
    assert.deepEqual([view.showPicker().empty, view.showPicker().note], [false, 'No contacts on this device yet.'], 'typing does not claim a failed match');
  } finally { await f.cleanup(); }
});

test('MSGR-11.71 N5 controls: a typed filter that matches nothing still says "No matching contact"; a failed load keeps the unavailable note', async () => {
  const f = await chatsFixture();
  try {
    let failContacts = false;
    const view = await loadChatsUi(async (channel, payload) => {
      if (channel === 'chats.contact' && failContacts) throw new Error('ipc down');
      return f.call(channel, JSON.parse(JSON.stringify(payload)));
    });
    await view.rendered(1);
    view.compose.click();
    const ready = await view.pickerStep(1);
    assert.deepEqual([ready.state, ready.empty, ready.note], ['ready', false, null], 'contacts listed, nothing typed: no empty state, no note');
    view.type('zzz');
    assert.deepEqual([view.showPicker().options, view.showPicker().empty, view.showPicker().note], [[], true, null], 'a real empty match');
    view.key(view.by('picker-filter'), 'Escape'); await view.pickerStep(2);
    failContacts = true; view.compose.click();
    const down = await view.pickerStep(3);
    assert.deepEqual([down.state, down.empty, down.note], ['unavailable', false, 'Contacts are unavailable right now. Close and try again.']);
  } finally { await f.cleanup(); }
});

// MSGR-11.204-DESKTOP nit 4 (MSGR-15.18-DESKTOP review): the production chats.ts over the requests fixture's store (requests
// written by the production initial-sync path), the applied snapshot's contacts watched by a counting Proxy on every read.
test('MSGR-11.204 nit 4: pending() titles requests from ONE aci -> username map and requests() counts without titling', async () => {
  const r = await requestsFixture();
  try {
    let finds = 0, walks = 0, named = 0;
    const real = r.h.store();
    const store = Object.create(real, { get: { value(namespace, id) {
      const value = real.get(namespace, id);
      if (namespace !== syncNamespace || id !== linkedStateRecordId || !value) return value;
      return { ...value, contacts: new Proxy(value.contacts, { get(target, key, receiver) {
        if (key === 'find') finds++;
        if (key === Symbol.iterator || key === 'map') walks++;
        return Reflect.get(target, key, receiver);
      } }) };
    } } });
    const chats = createChats({ store: () => store, linked: () => true, drafts: () => [], now: () => r.h.clock.now,
      profileName: (aci) => { named++; return aci.startsWith('5555') ? 'Profile Dora' : undefined; } });
    const titles = chats.pending().map((item) => item.title);
    // The pre-fix titles, unchanged: profile name, else the contact's username, else the synced title.
    assert.deepEqual(titles, ['cara.07', 'Hiking crew', 'Profile Dora']);
    assert.equal(finds, 0, 'no contacts.find per request row');
    const before = walks;
    named = 0;
    assert.equal(chats.requests(), titles.length, 'requests() counts what pending() lists');
    assert.equal(named, 0, 'counting resolves no profile names');
    assert.ok(walks - before <= 1, 'counting walks the contacts at most once (the snapshot validation)');
  } finally { await r.cleanup(); }
});
