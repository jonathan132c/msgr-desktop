// MSGR-13.2-DESKTOP through the production UI: the registry entries, and the production renderer scripts (src/renderer/ui.js
// + src/renderer/chats.js, verbatim, fixtures/chats/chats-ui.mjs) over the production dispatcher, chats-boundary.ts and
// chats.ts on state written only by production writers (fixtures/chats/state.mjs). The UI assertions measure what the list
// and the picker SHOW (row order, each row's name/time/preview/badges, the selection, the open conversation header, the
// picker's options and active option) and drive the picker with key events only. The measured pixel layout (rows and
// badges inside the 320 px list at 1280/800/600 px) is test/layout/probe.mjs, gated by workspace-layout.test.mjs.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities } from '../dist/main/security.js';
import { T, hour, chatsFixture, snapshot } from './fixtures/chats/state.mjs';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
/** The UI over the fixture: the bridge answers through the production dispatcher (payloads JSON-cloned as IPC does). */
const ui = (f, options) => loadChatsUi((channel, payload) => f.call(channel, JSON.parse(JSON.stringify(payload))), options);

test('the registry gains exactly chats.status, chats.list, chats.contact and chats.start: typed, no aci, hash, number or key field', async () => {
  const keys = Object.keys(capabilities), at = keys.indexOf('chats.status');
  assert.deepEqual(keys.slice(at, at + 4), ['chats.status', 'chats.list', 'chats.contact', 'chats.start']);
  assert.deepEqual(keys.slice(at + 4), ['search.run', 'search.result', 'messages.open', 'messages.list', 'chats.layout', 'chats.setLayout',
    'chats.folders', 'chats.folder', 'chats.folderCreate', 'chats.folderRename', 'chats.folderReorder', 'chats.folderDelete', 'chats.folderMove', 'chats.folderUndo',
    'chats.requests', 'chats.request', 'chats.accept', 'messages.send', 'drafts.get', 'drafts.set',
    'attachments.begin', 'attachments.append', 'attachments.send', 'attachments.pick', 'attachments.pickVideo', 'attachments.video', 'attachments.save', 'attachments.retry', 'attachments.thumbnail', 'attachments.image', 'attachments.animation',
    'safety.status', 'safety.verify', 'safety.accept', 'messages.openUrl', 'messages.read',
    'typing.set', 'typing.status', 'messages.edit', 'onboarding.status', 'onboarding.username', 'onboarding.claim', 'onboarding.complete',
    'chats.pin', 'chats.delete', 'chats.disbandAllowed', 'chats.disband', 'preview.generate', 'preview.cancel', 'preview.card', 'messages.react', 'messages.pin', 'messages.pins', 'chats.timer', 'chats.setTimer', 'settings.setDefaultTimer', 'chats.report', 'messages.delete', 'username.status', 'username.check', 'username.change', 'username.copyLink', 'username.resetLink', 'chats.blockStatus', 'chats.block', 'chats.unblock', 'about.status', 'about.openLink', 'backups.status', 'appearance.status', 'appearance.set', 'voice.play', 'voice.pause', 'voice.setSpeed', 'voice.stop', 'voice.status',
    'voice.recordStatus', 'voice.recordList', 'voice.recordDevice', 'voice.recordChoose',
    'voice.recordStart', 'voice.recordStop', 'voice.recordCancel', 'voice.recordSend',
    'stories.status', 'stories.list', 'stories.setEnabled', 'stories.post', 'stories.postMedia', 'stories.ownMedia', 'stories.customLists', 'stories.customList', 'stories.listCandidates', 'stories.listCandidate', 'stories.createList', 'stories.groupAudiences', 'stories.groupAudience', 'privacy.status', 'privacy.set', 'notify.next', 'profiles.view',
    'profiles.editView', 'profiles.editSave', 'profiles.pickPicture',
    'groups.create', 'groups.info', 'groups.pickPicture', 'groups.edit',
    'groups.members', 'groups.setRole', 'groups.remove', 'groups.setPermission', 'groups.leave', 'groups.disband', 'groups.addCandidates', 'groups.addMembers',
    'calls.devices', 'calls.device', 'calls.allow', 'calls.choose', 'screenshots.status', 'screenshots.set'],
  'only MSGR-19.6-DESKTOP notify.next (last), MSGR-16.1-DESKTOP privacy.*, MSGR-23.4-DESKTOP stories.* (+ MSGR-23.20-DESKTOP stories.post), MSGR-14.24-DESKTOP voice.*, MSGR-16.5-DESKTOP appearance.*, MSGR-16.9-DESKTOP backups.status, MSGR-16.12-DESKTOP about.*, MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.* (last), MSGR-15.8-DESKTOP chats.report, MSGR-14.9-DESKTOP chats.timer / chats.setTimer / settings.setDefaultTimer, MSGR-14.8-DESKTOP messages.pin / messages.pins, MSGR-14.5-DESKTOP messages.react, MSGR-14.16-DESKTOP preview.*, MSGR-13.7-DESKTOP chats.pin / chats.delete, MSGR-12.13-DESKTOP onboarding, MSGR-13.3-DESKTOP search, the MSGR-13.8-DESKTOP layout pair, the MSGR-13.4-DESKTOP folder channels (+ MSGR-13.5-DESKTOP chats.folderUndo), the MSGR-13.6-DESKTOP request channels, the MSGR-14.1-DESKTOP composer channels, the MSGR-14.10-DESKTOP attachment channels, the MSGR-15.2-DESKTOP safety-number channels, MSGR-14.15-DESKTOP messages.openUrl, MSGR-14.2-DESKTOP messages.read, the MSGR-14.3-DESKTOP typing pair and MSGR-14.6-DESKTOP messages.edit follow them');
  assert.deepEqual(capabilities['chats.status'], { request: {}, response: { schemaVersion: 'number', linked: 'boolean', rows: 'number', requests: 'number',
    contacts: 'number', revision: 'number' } });
  assert.deepEqual(capabilities['chats.list'], { request: { index: 'number' }, response: { schemaVersion: 'number', found: 'boolean', ref: 'string', title: 'string',
    kind: 'string', onTop: 'boolean', timeLabel: 'string', unreadCount: 'number', mentioned: 'boolean', draftPreview: 'string', activity: 'number', composing: 'boolean',
    composingPhrase: 'string', verified: 'boolean', allowsShots: 'boolean', locked: 'boolean' } }, 'MSGR-33.11-DESKTOP: the REQUIRED locked flag; MSGR-22.3-DESKTOP: the REQUIRED group typing phrase (no "pin" in its name); MSGR-30.3-DESKTOP: the REQUIRED verified flag; MSGR-33.8-DESKTOP: the REQUIRED allowsShots flag');
  assert.deepEqual(capabilities['chats.contact'], { request: { index: 'number' }, response: { schemaVersion: 'number', found: 'boolean', ref: 'string', name: 'string',
    verified: 'boolean', allowsShots: 'boolean' } }, 'MSGR-30.3-DESKTOP: the REQUIRED verified flag of a picker contact; MSGR-33.8-DESKTOP: its allowsShots');
  assert.deepEqual(capabilities['chats.start'], { request: { ref: 'string' }, response: { schemaVersion: 'number', started: 'boolean', ref: 'string' } });
  for (const channel of ['chats.status', 'chats.list', 'chats.contact', 'chats.start']) {
    for (const field of [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)]) {
      assert.doesNotMatch(field, /aci|hash|number|phone|profile|uuid|guid|query|search|key/i, `${channel}.${field}`);
    }
  }
  assert.match(await read('src/preload/preload.cjs'), /'sync\.conversation', 'sync\.conversations', 'chats\.status', 'chats\.list', 'chats\.contact', 'chats\.start',\n/);
});

test('AC1 production UI: the rows show pinned first then newest, with the Pinned label, unread and @ badges, the draft preview and Note to Self', async () => {
  const f = await chatsFixture();
  try {
    await f.seed();
    const view = await ui(f);
    const shown = await view.rendered(1);
    assert.equal(shown.compose, 'enabled', 'New message is enabled once linked');
    assert.equal(shown.requests, '1 message request', 'the message-request row counts requests; none is listed');
    assert.deepEqual(shown.rows.map(({ title, time, preview, mention, unread }) => ({ title, time, preview, mention, unread })), [
      { title: 'Mara Okafor', time: 'Tue', preview: '', mention: null, unread: '1' },
      { title: 'Note to Self', time: 'Pinned', preview: '', mention: null, unread: null },
      { title: 'Jonas Reyes', time: '07:15', preview: '', mention: '@', unread: '3' },
      { title: 'Priya Lal', time: '06:15', preview: 'Draft: I can cover Thursday if', mention: null, unread: null },
      { title: 'Unknown', time: '', preview: '', mention: null, unread: null }]);
    assert.deepEqual(shown.rows.map((r) => r.initials), ['MO', 'NS', 'JR', 'PL', 'U']);
    assert.equal(shown.rows[1].avatar, 'avatar', 'Note to Self keeps the neutral avatar, as the design');
    // iOS ChatRowPresenter's label: `<name>[, <time>][, <n> unread]` (no pinned, mention or draft part).
    assert.deepEqual(shown.rows.map((r) => r.label), ['Mara Okafor, Tue, 1 unread', 'Note to Self, Pinned', 'Jonas Reyes, 07:15, 3 unread',
      'Priya Lal, 06:15', 'Unknown']);
    // Each row is a [role="option"] carrying the data-* ui.js reads; opening one renders its header through ui.js.
    view.row('Jonas Reyes').click();
    assert.equal(view.by('conversation-name').textContent, 'Jonas Reyes'); assert.equal(view.by('conversation-avatar').textContent, 'JR');
    assert.equal(view.workspace.dataset.pane, 'conversation');
    // A poll with nothing new fetches no row.
    await view.armed(1); const listed = view.calls.filter((c) => c.channel === 'chats.list').length;
    view.tick(); await view.rendered(2);
    assert.equal(view.calls.filter((c) => c.channel === 'chats.list').length, listed);
  } finally { await f.cleanup(); }
});

// MSGR-34.4-DESKTOP AC3: the production renderer shows the boundary's label verbatim (text in the time cell, no layout claim).
test('MSGR-34.4 AC3 the production chat list shows Mon and Dec 3', async () => {
  const f = await chatsFixture();
  try {
    f.clock.now = Date.UTC(2026, 11, 10, 15, 0);
    await f.chats.recordConversationActivity('conv-mara', { at: Date.UTC(2026, 11, 7, 14, 2), unreadCount: 0, mentioned: false });
    await f.chats.recordConversationActivity('conv-jonas', { at: Date.UTC(2026, 11, 3, 14, 2), unreadCount: 0, mentioned: false });
    const shown = await (await ui(f)).rendered(1);
    assert.equal(shown.rows.find((r) => r.title === 'Mara Okafor').time, 'Mon');
    assert.equal(shown.rows.find((r) => r.title === 'Jonas Reyes').time, 'Dec 3');
  } finally { await f.cleanup(); }
});

test('AC1 newest changes reorder the list but preserve the selected conversation (same row, still selected, header untouched)', async () => {
  const f = await chatsFixture();
  try {
    await f.seed();
    const view = await ui(f);
    await view.rendered(1);
    const jonas = view.row('Jonas Reyes');
    jonas.click();
    const header = view.by('conversation-name').textContent;
    // Newer activity for Priya, then for the untitled chat: both move above the selected row.
    await f.chats.recordConversationActivity('conv-priya', { at: T, unreadCount: 2, mentioned: false });
    await view.armed(1); view.tick();
    const moved = await view.rendered(2);
    assert.deepEqual(moved.rows.map((r) => r.title), ['Mara Okafor', 'Note to Self', 'Priya Lal', 'Jonas Reyes', 'Unknown']);
    assert.deepEqual(moved.rows.map((r) => r.selected), ['false', 'false', 'false', 'true', 'false']);
    assert.equal(view.row('Jonas Reyes'), jonas, 'the selected row element survives the rebuild');
    await f.chats.recordConversationActivity('conv-quiet', { at: T + 1, unreadCount: 0, mentioned: false });
    await view.armed(2); view.tick();
    const again = await view.rendered(3);
    assert.deepEqual(again.rows.map((r) => r.title), ['Mara Okafor', 'Note to Self', 'Unknown', 'Priya Lal', 'Jonas Reyes']);
    assert.deepEqual(again.rows.map((r) => r.selected), ['false', 'false', 'false', 'false', 'true']);
    assert.equal(view.by('conversation-name').textContent, header); assert.equal(view.workspace.dataset.pane, 'conversation');
    // ui.js still owns the selection: clicking another row moves it, the moved row is deselected.
    view.row('Priya Lal').click();
    assert.equal(jonas.getAttribute('aria-selected'), 'false'); assert.equal(view.by('conversation-name').textContent, 'Priya Lal');
  } finally { await f.cleanup(); }
});

test('AC1 row states match iOS ChatRowPresenter: "Pinned" only for the pinned Note to Self, the exact unread count, the iOS label', async () => {
  const f = await chatsFixture();
  try {
    await f.seed();
    // Large counts are shown exactly (iOS String(unreadCount), no "99+"); a pinned direct chat keeps its own time.
    await f.chats.recordConversationActivity('conv-mara', { at: T - 10 * 60_000, unreadCount: 120, mentioned: false });
    await f.chats.recordConversationActivity('conv-jonas', { at: T - hour, unreadCount: 1000, mentioned: true });
    // Note to Self pinned with activity still reads "Pinned" (iOS returns it before looking at the time).
    await f.chats.recordConversationActivity('conv-self', { at: T - 5 * 60_000, unreadCount: 0, mentioned: false });
    const view = await ui(f);
    const shown = await view.rendered(1);
    const by = (t) => shown.rows.find((r) => r.title === t);
    assert.deepEqual([by('Mara Okafor').time, by('Mara Okafor').unread, by('Mara Okafor').label], ['08:05', '120', 'Mara Okafor, 08:05, 120 unread']);
    assert.deepEqual([by('Note to Self').time, by('Note to Self').label], ['Pinned', 'Note to Self, Pinned']);
    assert.deepEqual([by('Jonas Reyes').unread, by('Jonas Reyes').mention, by('Jonas Reyes').label], ['1000', '@', 'Jonas Reyes, 07:15, 1000 unread']);
    // An unpinned Note to Self (or a pinned chat of any other kind) never reads "Pinned".
    await f.apply({ ...snapshot, conversations: snapshot.conversations.map((c) => (c.id === 'conv-self' ? { ...c, pinned: false } : c)) });
    await view.armed(1); view.tick();
    const unpinned = await view.rendered(2);
    assert.deepEqual(unpinned.rows.filter((r) => r.time === 'Pinned'), []);
    assert.equal(unpinned.rows.find((r) => r.title === 'Note to Self').label, 'Note to Self, 08:10');
  } finally { await f.cleanup(); }
});

test('AC1 a state a row no longer carries is hidden, never carried over (badge, mention, draft)', async () => {
  const f = await chatsFixture();
  try {
    await f.seed();
    const view = await ui(f);
    await view.rendered(1);
    await f.chats.recordConversationActivity('conv-jonas', { at: T - 3_600_000, unreadCount: 0, mentioned: false });
    await f.h.mailbox.saveDraft('conv-priya', '', T);
    await view.armed(1); view.tick();
    const shown = await view.rendered(2);
    const by = (t) => shown.rows.find((r) => r.title === t);
    assert.deepEqual([by('Jonas Reyes').unread, by('Jonas Reyes').mention, by('Priya Lal').preview], [null, null, '']);
  } finally { await f.cleanup(); }
});

test('AC2 New message opens a keyboard-operable picker: arrows move, typing filters locally, Enter starts a NEW conversation and selects it', async () => {
  const f = await chatsFixture();
  try {
    const view = await ui(f);
    await view.rendered(1);
    const requests = f.h.requests.length;
    view.compose.click();
    const ready = await view.pickerStep(1);
    assert.deepEqual(ready, { state: 'ready', open: true, options: ['dad.04', 'Jonas Reyes', 'lena.06', 'Mara Okafor', 'Priya Lal'], active: 0, empty: false,
      note: null, expanded: 'true' });
    assert.equal(view.focused(), view.by('picker-filter'), 'focus moves into the picker');
    view.key(view.by('picker-filter'), 'ArrowDown'); view.key(view.by('picker-filter'), 'ArrowDown');
    assert.equal(view.showPicker().active, 2);
    view.key(view.by('picker-filter'), 'ArrowUp'); assert.equal(view.showPicker().active, 1);
    view.key(view.by('picker-filter'), 'End'); assert.equal(view.showPicker().active, 4);
    view.key(view.by('picker-filter'), 'ArrowDown'); assert.equal(view.showPicker().active, 4, 'the active option stops at the last one');
    const before = view.calls.length;
    view.type('LE');
    assert.deepEqual(view.showPicker().options, ['lena.06']); assert.equal(view.showPicker().active, 0);
    view.type('zz'); assert.deepEqual([view.showPicker().options, view.showPicker().empty], [[], true]);
    view.key(view.by('picker-filter'), 'Enter'); assert.equal(view.showPicker().open, true, 'Enter with no match starts nothing');
    view.type('le');
    assert.equal(view.calls.length, before, 'filtering is local: no bridge call, so no search query can leave');
    view.key(view.by('picker-filter'), 'Enter');
    const started = await view.pickerStep(2);
    assert.equal(started.state, 'started'); assert.equal(started.open, false); assert.equal(started.expanded, 'false');
    const lena = view.row('lena.06');
    assert.ok(lena, 'the new conversation is listed');
    assert.equal(lena.getAttribute('aria-selected'), 'true'); assert.equal(view.by('conversation-name').textContent, 'lena.06');
    assert.equal(view.showRows().rows.filter((r) => r.title === 'lena.06').length, 1);
    const starts = view.calls.filter((c) => c.channel === 'chats.start').map((c) => JSON.parse(c.payload));
    assert.deepEqual(starts.map((p) => Object.keys(p)), [['ref']], 'one start, by the contact\'s opaque ref (never a list position)');
    assert.match(starts[0].ref, /^[0-9a-f]{32}$/);
    assert.equal(f.h.requests.length, requests, 'no network request at all');
  } finally { await f.cleanup(); }
});

test('AC2 starting a contact that already has a thread selects that thread (no duplicate); Escape closes and returns focus', async () => {
  const f = await chatsFixture();
  try {
    const view = await ui(f);
    const first = await view.rendered(1);
    view.compose.click(); await view.pickerStep(1);
    view.key(view.by('picker-filter'), 'Escape');
    assert.deepEqual([view.showPicker().open, view.focused(), view.showPicker().expanded], [false, view.compose, 'false']);
    view.compose.click(); await view.pickerStep(3);
    view.type('mara'); view.key(view.by('picker-filter'), 'Enter');
    assert.equal((await view.pickerStep(4)).state, 'started');
    const rows = view.showRows().rows;
    assert.equal(rows.length, first.rows.length, 'no duplicate thread');
    assert.equal(view.row('Mara Okafor').getAttribute('aria-selected'), 'true'); assert.equal(view.by('conversation-name').textContent, 'Mara Okafor');
    // A pointer click on an option starts too.
    view.compose.click(); await view.pickerStep(5);
    view.by('picker-list').children[0].click();
    assert.equal((await view.pickerStep(6)).state, 'started');
    assert.equal(view.by('conversation-name').textContent, 'dad.04');
  } finally { await f.cleanup(); }
});

test('AC2 a pointer user can close the picker: the Close button, or New message again; both return focus to New message', async () => {
  const f = await chatsFixture();
  try {
    const view = await ui(f);
    await view.rendered(1);
    view.compose.click(); await view.pickerStep(1);
    view.type('le');
    view.by('picker-close').click();
    assert.deepEqual([view.showPicker().state, view.showPicker().open, view.showPicker().expanded, view.focused()], ['closed', false, 'false', view.compose]);
    view.compose.click(); const reopened = await view.pickerStep(3);
    assert.deepEqual([reopened.open, reopened.options.length], [true, 5], 'reopens with the filter cleared');
    view.compose.click();
    assert.deepEqual([view.showPicker().state, view.showPicker().open, view.showPicker().expanded, view.focused()], ['closed', false, 'false', view.compose]);
    assert.equal(view.calls.filter((c) => c.channel === 'chats.start').length, 0, 'closing starts nothing');
  } finally { await f.cleanup(); }
});

test('AC2 the picker says why it is empty or did not start: loading, unavailable (not "no contact"), refused', async () => {
  const f = await chatsFixture();
  try {
    let hold = null, failContacts = false, refuse = false;
    const view = await loadChatsUi(async (channel, payload) => {
      if (channel === 'chats.contact' && hold) await hold.promise;
      if (channel === 'chats.contact' && failContacts) throw new Error('ipc down');
      if (channel === 'chats.start' && refuse) return { schemaVersion: 1, started: false, ref: '' };
      return f.call(channel, JSON.parse(JSON.stringify(payload)));
    });
    await view.rendered(1);
    // Loading: the note says so, and typing meanwhile never claims "No matching contact".
    let release; hold = { promise: new Promise((resolve) => { release = resolve; }) };
    view.compose.click();
    await view.until(() => view.calls.some((c) => c.channel === 'chats.contact'), 'contacts requested');
    view.type('le');
    assert.deepEqual([view.showPicker().note, view.showPicker().empty, view.showPicker().options], ['Loading contacts…', false, []]);
    hold = null; release();
    const ready = await view.pickerStep(1);
    assert.deepEqual([ready.state, ready.note, ready.options], ['ready', null, ['lena.06']], 'the typed filter applies once loaded');
    // A refused start keeps the picker open and says so.
    refuse = true; view.key(view.by('picker-filter'), 'Enter');
    const refused = await view.pickerStep(2);
    assert.deepEqual([refused.state, refused.open, refused.note], ['refused', true, "Couldn't start a chat with lena.06. Close and try again."]);
    view.key(view.by('picker-filter'), 'Escape'); await view.pickerStep(3);
    // An IPC failure is not "no contacts".
    refuse = false; failContacts = true;
    view.compose.click();
    const down = await view.pickerStep(4);
    assert.deepEqual([down.state, down.options, down.empty, down.note], ['unavailable', [], false, 'Contacts are unavailable right now. Close and try again.']);
  } finally { await f.cleanup(); }
});

test('unlinked, New message stays disabled and the picker cannot open; a failed bridge leaves the list as it was', async () => {
  const f = await chatsFixture();
  try {
    f.link.linked = false;
    const view = await ui(f);
    const shown = await view.rendered(1);
    assert.deepEqual([shown.state, shown.compose, shown.rows, shown.requests], ['unlinked', 'disabled', [], null]);
    view.compose.click(); assert.equal(view.showPicker().open, false);
    let up = true;
    const flaky = await loadChatsUi(async (channel, payload) => { if (!up) throw new Error('ipc down'); return f.call(channel, payload); });
    f.link.linked = true;
    await flaky.armed(1); flaky.tick();
    const listed = await flaky.rendered(2);
    assert.equal(listed.rows.length, 5);
    flaky.compose.click(); await flaky.pickerStep(1);
    flaky.type('ma');
    up = false; await flaky.armed(2); flaky.tick();
    const down = await flaky.rendered(3);
    assert.equal(down.rows.length, 5, 'a failed poll keeps the rows');
    assert.equal(down.compose, 'enabled', 'one failed poll is not an unlink: New message stays enabled');
    assert.deepEqual([flaky.showPicker().open, flaky.showPicker().options, flaky.by('picker-filter').value], [true, ['Mara Okafor'], 'ma'],
      'the open picker and its typed filter survive a failed poll');
    // An answered unlink still closes it.
    up = true; f.link.linked = false; await flaky.armed(3); flaky.tick();
    const unlinked = await flaky.rendered(4);
    assert.deepEqual([unlinked.compose, flaky.showPicker().open], ['disabled', false]);
  } finally { await f.cleanup(); }
});

test('the markup holds the picker, the request row and chats.js; the script adds no global, network or HTML sink and calls only chats.*', async () => {
  const html = await read('src/renderer/index.html');
  assert.match(html, /<script src="\.\/chats\.js" defer><\/script><script src="\.\/ui\.js" defer><\/script>/);
  assert.match(html, /<button id="new-message" class="button-accent button-icon" type="button" aria-label="New message" aria-haspopup="dialog" aria-expanded="false" aria-controls="picker" disabled>/);
  assert.match(html, /<div id="picker" class="picker" role="dialog" aria-labelledby="picker-title" hidden>/);
  assert.match(html, /<input id="picker-filter" class="picker-filter" type="text" autocomplete="off" spellcheck="false" aria-label="Find a contact on this device" aria-controls="picker-list">/);
  assert.match(html, /<div id="picker-list" class="picker-list" role="listbox" aria-label="Contacts"><\/div>/);
  assert.match(html, /<button id="picker-close" class="button-icon picker-close" type="button" aria-label="Close New message">/, 'a pointer close control');
  assert.match(html, /<p id="picker-note" class="picker-empty" role="status" aria-live="polite" hidden><\/p>/);
  // MSGR-13.6-DESKTOP: the summary row became the button that opens the requests list (requests.js; requests-ui.test.mjs).
  assert.match(html, /<button id="chat-requests" class="chat-requests" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="requests" hidden><\/button>/);
  assert.match(html, /connect-src 'none'/);
  const source = await read('src/renderer/chats.js');
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket|localStorage|style\./);
  // Every bridge call names its channel literally: invoke('...') directly or through the one batch('...', n) helper.
  assert.deepEqual([...new Set([...source.matchAll(/(?:invoke|batch)\('([^']+)'/g)].map((m) => m[1]))].sort(), ['chats.contact', 'chats.list', 'chats.start', 'chats.status']);
  assert.equal([...source.matchAll(/invoke\(/g)].length, 4, 'no other invoke call site (batch forwards only its literal channel)');
  assert.match(source, /^'use strict';\n/); assert.match(source, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
  const css = await read('src/renderer/workspace.css');
  assert.match(css, /body\[data-view="workspace"\] #sync-list, [^{]*\{ display: none; \}/, 'the 12.7 plain list is not shown twice in the workspace');
  assert.match(css, /\.chat-row-badge \{[^}]*background: var\(--color-accent-fade\);[^}]*color: var\(--color-on-accent\);/);
  assert.match(css, /\.picker-option \{[^}]*min-height: var\(--size-control\);/, 'picker targets are 44 px');
});
