// MSGR-11.276-DESKTOP (tests named MSGR-11.276 N<k>): the four review nits of MSGR-23.7's story reply, over the PRODUCTION paths: the real
// searchBoundary over the shared message fixture (fixtures/messages/harness.mjs, fixtures/stories/reply-harness.mjs), the real createStoryViewer +
// createStoryReplies, the verbatim ui.js + chats.js + search.js (fixtures/search/search-ui.mjs) and story-viewer.js (fixtures/stories/stories-ui.mjs).
// FAKES only at the edges: a counting wrapper around the real stories / chat-list reads, the held reply / react service, the injected clock. Every
// wait is a released promise, a bridge signal or a counted event-loop turn, bounded and named; none is a sleep.
//   N1 messages.open asks storyLive once per DISTINCT story (the per-poll read itself DECLINED)   N2 stories.view reads members() once (the overview() fallback DECLINED)
//   N3 a story quote carries no role / aria-disabled / aria-label                                  N4 a reply settling keeps aria-busy while a reaction is in flight
// This is an accessibility-attribute and read-count proof only: it claims no measured layout (the visual box of the quote is unchanged).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dispatchCapability } from '../dist/main/security.js';
import { searchBoundary } from '../dist/main/search-boundary.js';
import { ownStory, createStoryReplies } from '../dist/main/story-reply.js';
import { createStoryViewer } from '../dist/main/stories-viewer.js';
import { storyViewerBoundary } from '../dist/main/stories-viewer-boundary.js';
import { alice, entrypoint, messagesFixture } from './fixtures/messages/harness.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';
import { loadStoriesUi } from './fixtures/stories/stories-ui.mjs';
import { mara, replyFixture, storyAt, stored, tomatoes } from './fixtures/stories/reply-harness.mjs';
import { storyState } from './fixtures/stories/state.mjs';
import { fakeVideoHost } from './fixtures/stories/video-host.mjs';

const hour = 3_600_000, minute = 60_000, STALL_MS = 20_000;
const finish = async (f) => { await f.settled('drained before cleanup').catch(() => {}); await f.cleanup(); };
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const turn = () => new Promise((resolve) => setImmediate(resolve));
/** Waits (bounded, named, no fixed sleep) until `ready()`. */
async function until(ready, name) {
  for (let n = 0; n < 2000; n++) { if (ready()) return; await turn(); }
  assert.fail(`never reached: ${name}`);
}

// ---- N1: search-boundary.ts messages.open -------------------------------------------------------------------------------------------

/** The production searchBoundary over a message fixture, with storyLive = main.ts's (ownStory over the stories service), whose stored() reads are COUNTED. */
function counted(f) {
  let reads = 0;
  const source = { stored: () => { reads++; return f.stories.stored(); } };
  const handlers = searchBoundary(() => f.h.search, () => f.h.chats, () => f.h.clock.now, () => f.receipts, () => null, () => f.quotes, () => f.h.ctx.aci, () => 0, undefined,
    (aci, timestamp) => ownStory(source, aci, f.h.clock.now, timestamp) !== null);
  const ask = (channel, payload) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
  return { async open(aci) {
    const chatRef = f.h.chats.members().find((m) => m.aci === aci).row.ref, before = reads, opened = await ask('messages.open', { chatRef, messageRef: '' }), used = reads - before;
    const rows = [];
    for (let index = 0; index < opened.count; index++) rows.push(await ask('messages.list', { index }));
    return { revision: opened.revision, reads: used, quotes: rows.filter((r) => r.quoteState === 'story').map((r) => [r.quoteSender, r.quoteText, r.quoteRef]) };
  } };
}

test('MSGR-11.276 N1: messages.open asks storyLive (stories.ts stored()) once per DISTINCT story, not once per reply row; rows and revision are unchanged; outgoing rows ask nothing', async () => {
  const f = await messagesFixture();
  try {
    const a = f.device(alice, 1), at = f.h.clock.now, own = f.h.ctx.aci, tsA = at - 23.5 * hour, tsB = at - 23.25 * hour;
    await f.pairWith(a);
    for (const [timestamp, body] of [[tsA, 'Pizza Friday'], [tsB, 'Board games']]) assert.equal(await f.stories.saveOwn(stored({ authorAci: own, timestamp, body }), f.h.store()), true);
    for (const [n, storyTs] of [[3000, tsA], [2000, tsA], [1000, tsA]]) {
      await f.deliver([await f.frame(a, { v: 1, kind: 'text', timestamp: at - n, body: `reply ${n}`, storyContext: { authorAci: own, timestamp: storyTs } })]);
    }
    const c = counted(f);
    const one = await c.open(alice);
    assert.deepEqual(one.quotes, [['Your story', 'Pizza Friday', ''], ['Your story', 'Pizza Friday', ''], ['Your story', 'Pizza Friday', '']], 'control: every row reads as before');
    assert.equal(one.reads, 1, 'three replies to ONE story: one stored() read (the base reads it once per row, 3)');
    await f.deliver([await f.frame(a, { v: 1, kind: 'text', timestamp: at - 500, body: 'reply to the other', storyContext: { authorAci: own, timestamp: tsB } })]);
    const two = await c.open(alice);
    assert.deepEqual([two.quotes.length, two.reads], [4, 2], 'replies to two distinct stories: two reads (the base reads 4)');
    const again = await c.open(alice);
    assert.deepEqual([again.revision, again.reads], [two.revision, 2], 'control: an unchanged window keeps its revision; the one read per distinct story per poll stays (declined)');
    // A clock-driven expiry (no write): the first story's words move with the revision, the second's do not.
    f.advance(30 * minute); await f.settled('story A expired');
    const expired = await c.open(alice);
    assert.notEqual(expired.revision, two.revision, 'control: the revision still moves when an own story expires');
    assert.deepEqual(expired.quotes.map((q) => q[1]), ['Story no longer available', 'Story no longer available', 'Story no longer available', 'Board games']);
    assert.equal(expired.reads, 2);
    const source = await read('src/main/search-boundary.ts');
    assert.match(source, /MSGR-11\.276-DESKTOP nit 1:[\s\S]*DECLINED/, 'the declined remainder is stated in source');
  } finally { await finish(f); }
});

test('MSGR-11.276 N1 control: a window of only OUTGOING story replies asks storyLive nothing', async () => {
  const r = await replyFixture();
  try {
    await r.seed({ authorAci: mara, timestamp: storyAt, body: `${tomatoes}\nnever shown` });
    const story = await r.view();
    await r.call('stories.reply', { storyRef: story.storyRef, text: 'Count me in' });
    await r.f.settled('reply');
    const opened = await counted(r.f).open(mara);
    assert.deepEqual([opened.quotes, opened.reads], [[['Story', tomatoes, '']], 0]);
  } finally { await finish(r.f); }
});

// ---- N2: stories-viewer.ts view() + story-reply.ts canReply ---------------------------------------------------------------------------

const ines = '00000000-0000-4000-8000-000000000005', tenants = '77777777-7777-4777-8777-777777777777', own = '00000000-0000-4000-8000-0000000000aa';
const NOW = 1_800_000_000_000, maraChat = 'c'.repeat(32), groupChat = 'd'.repeat(32);
const titles = { direct: new Map([[mara, 'Mara Okafor'], [ines, 'Ines Vidal']]), groups: new Map([[tenants, 'Tenants Union']]) };
const directChat = { row: { ref: maraChat, kind: 'direct', title: 'Mara Okafor' }, aci: mara, groupId: null };
const tenantsChat = { row: { ref: groupChat, kind: 'group', title: 'Tenants Union' }, aci: null, groupId: tenants };

/**
 * The production viewer + reply service over one story. `members` is ONE counted chat-list read shared by the viewer's port and the replies' chats();
 * `overview` is counted too. `viewerMembers: false` leaves the viewer's members port out; `throws` makes the chat-list read throw.
 */
async function viewed({ authorAci, groupId = null, list, contacts = [], viewerMembers = true, throws = false }) {
  const counts = { members: 0, overview: 0 };
  const members = () => { counts.members++; if (throws) throw new Error('controlled chat-list failure'); return list; };
  const lane = { ready: () => ({ ctx: { aci: own } }), blocked: () => false, unsupported: () => {} };
  const chats = { members, overview: () => { counts.overview++; return { contactAcis: contacts, contacts: contacts.map((aci) => ({ ref: `contact-${aci}` })) }; }, start: async () => null, recordConversationActivity: async () => {} };
  const replies = createStoryReplies({ lane: () => lane, emit: async () => {}, chats: () => chats, history: () => null, ownRequired: () => false });
  const state = storyState({ seed: [stored({ authorAci, groupId, timestamp: NOW - hour, body: 'quartz-story' })], now: NOW, titles });
  const viewer = createStoryViewer({ stories: () => state.stories, now: () => state.clock.now, ...(viewerMembers ? { members } : {}), replies: () => replies, video: fakeVideoHost().video,
    download: async () => { throw new Error('no media'); }, media: { view: async () => { throw new Error('no media'); } }, allowed: () => true, open: async () => {}, monotonic: () => 0 });
  const answer = viewer.view(state.stories.list()[0].ref, 0);
  return { counts, got: [answer.chatRef, answer.replyName, answer.canReply] };
}

test('MSGR-11.276 N2: one stories.view reads the chat list once (the base reads it three times) and never asks overview() for an author with a direct chat; the answers are unchanged', async () => {
  const direct = await viewed({ authorAci: mara, list: [directChat, tenantsChat] });
  assert.deepEqual(direct.counts, { members: 1, overview: 0 });
  assert.deepEqual(direct.got, [maraChat, 'Reply to Mara…', true]);
  // Controls (the base's answers): a GROUP story whose author has a direct chat, an author with only an offered contact, a failing read, and no members port.
  const group = await viewed({ authorAci: mara, groupId: tenants, list: [directChat, tenantsChat] });
  assert.deepEqual([group.counts.members, group.counts.overview, ...group.got], [1, 0, groupChat, 'Reply to Mara…', true]);
  const contact = await viewed({ authorAci: ines, list: [directChat, tenantsChat], contacts: [ines] });
  assert.deepEqual([contact.counts.members, contact.counts.overview, ...contact.got], [1, 1, '', 'Reply to Ines…', true], 'the contact fallback stays: overview() consulted once');
  const failing = await viewed({ authorAci: mara, list: [directChat], throws: true });
  assert.deepEqual(failing.got, ['', 'Reply to Mara…', false], 'a throwing chat list: no chat, the row name, no reply');
  const absent = await viewed({ authorAci: mara, list: [directChat], viewerMembers: false });
  assert.deepEqual([absent.counts.members, absent.counts.overview, ...absent.got], [1, 0, '', 'Reply to Mara…', true], 'no viewer port: canReply reads for itself');
  const replySource = await read('src/main/story-reply.ts');
  assert.match(replySource, /MSGR-11\.276-DESKTOP nit 2:[\s\S]*DECLINED: the overview\(\) contactAcis fallback/, 'the declined remainder is stated in source');
  assert.match(await read('src/main/stories-viewer.ts'), /MSGR-11\.276-DESKTOP nit 2/);
});

// ---- N3: search.js paintQuote ------------------------------------------------------------------------------------------------------------

const find = (node, cls) => (node.className === cls ? node : node.children.map((c) => find(c, cls)).find(Boolean));
const words = (q) => q.children.map((c) => c.textContent).join('');
const attrs = (q) => [q.dataset.state, q.getAttribute('role'), q.getAttribute('aria-disabled'), q.getAttribute('aria-label'), q.tabIndex];

test('MSGR-11.276 N3: a story quote has no role, aria-disabled or aria-label (tabIndex -1), on first paint and after the in-place expiry repaint; available / unavailable quotes keep role=button', async () => {
  const f = await messagesFixture();
  try {
    const a = f.device(alice, 1), at = f.h.clock.now, own = f.h.ctx.aci, storyTs = at - 23.5 * hour, T = at - 10 * minute;
    await f.pairWith(a);
    assert.equal(await f.stories.saveOwn(stored({ authorAci: own, timestamp: storyTs, body: 'Pizza Friday\nbring plates' }), f.h.store()), true);
    await f.deliver([await f.frame(a, { v: 1, kind: 'text', timestamp: T, body: 'the original question' })]);
    await f.deliver([await f.frame(a, { v: 1, kind: 'text', timestamp: T + 1, body: 'an answer', quote: { timestamp: T, authorAci: alice, text: 'ignored copy' } })]);
    await f.deliver([await f.frame(a, { v: 1, kind: 'text', timestamp: T + 2, body: 'a lost quote', quote: { timestamp: T - 99, authorAci: alice, text: 'never held' } })]);
    await f.deliver([await f.frame(a, { v: 1, kind: 'text', timestamp: T + 3, body: 'Count me in', storyContext: { authorAci: own, timestamp: storyTs } })]);
    const view = await loadSearchUi(f, { composer: true, quotes: true });
    await view.rendered(1);
    const transcript = view.by('transcript');
    const loads = view.signals.transcript.length;
    view.row('Alice Liddell').click(); await view.until(() => view.signals.transcript.length > loads, 'Alice opened', STALL_MS);
    const quoteOf = (text) => find(transcript.children.find((n) => (n.className === 'msg-own' ? n : n.children[0]).children
      .find((p) => p.className !== 'msg-author' && p.className !== 'msg-quote' && p.className !== 'msg-preview')?.textContent === text), 'msg-quote');
    assert.deepEqual([attrs(quoteOf('an answer')), words(quoteOf('an answer'))], [['available', 'button', null, 'Replying to Alice Liddell: the original question. Show the original message', 0], 'Alice Liddellthe original question']);
    assert.deepEqual(attrs(quoteOf('a lost quote')), ['unavailable', 'button', 'true', 'Original message not available', -1]);
    const quote = () => quoteOf('Count me in'), first = quote();
    assert.deepEqual([...attrs(first), words(first)], ['story', null, null, null, -1, 'Your story · Pizza Friday']);
    const calls = view.calls.length;
    first.dispatch('click', { isTrusted: true }); first.dispatch('keydown', { key: 'Enter', isTrusted: true });
    assert.equal(view.calls.length, calls, 'a story quote asks the main process for nothing');
    // The story expires on the injected clock; the open chat's next poll repaints it in place (no chat switch).
    f.advance(30 * minute); await f.settled('story expired');
    for (let i = 0; i < 20 && words(quote()) !== 'Story no longer available'; i++) { await view.until(() => view.timers.length > 0, 'a poll timer armed', STALL_MS); view.tick(); await view.idle(); }
    assert.deepEqual([...attrs(quote()), words(quote())], ['story', null, null, null, -1, 'Story no longer available']);
    assert.deepEqual(attrs(quoteOf('an answer')).slice(0, 3), ['available', 'button', null], 'control: the other quotes keep their attributes through the repaint');
  } finally { await finish(f); }
});

// ---- N4: story-viewer.js sendReply ---------------------------------------------------------------------------------------------------------

const seed = [stored({ authorAci: mara, timestamp: NOW - 2 * hour, body: 'First tomatoes of the year.' })];
/** The shipped viewer over one story with a reply service whose reply / react answers are held on test-owned promises. */
async function holding() {
  const gates = { reply: null, react: null }, sent = [];
  const hold = (kind) => new Promise((resolve) => { gates[kind] = () => resolve('queued'); });
  const replies = { canReply: () => true, reply: async (story, text) => { sent.push(['reply', text]); return hold('reply'); }, react: async (story, emoji) => { sent.push(['react', emoji]); return hold('react'); } };
  const workspaceIds = ['conversation-avatar', 'conversation-name', 'conversation-verified', 'conversation-timer-line', 'conversation-timer', 'conversation-call',
    'conversation-pinned', 'conversation-pinned-text', 'conversation-pinned-count', 'composer-field', 'details-title'];
  const ui = await loadStoriesUi({ seed, titles, now: NOW, workspaceIds, viewer: ({ stories: service, clock }) => ({ ...storyViewerBoundary(((one) => () => one)(createStoryViewer({
    stories: () => service, now: () => clock.now, members: () => [directChat], download: async () => { throw new Error('no media'); }, media: { view: async () => { throw new Error('no media'); } },
    allowed: () => true, open: async () => {}, monotonic: () => 0, replies: () => replies, video: fakeVideoHost().video }))),
  'attachments.thumbnail': async () => ({ schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '' }) }) });
  ui.by('story-stage').style = {};
  ui.by('story-stage').getBoundingClientRect = () => ({ left: 100, top: 0, width: 400, height: 700, right: 500, bottom: 700 });
  await ui.link();
  ui.click(ui.by('rail-stories')); await ui.idle('Stories opened');
  return { ui, gates, sent, field: ui.by('story-reply'), buttons: ui.by('story-reply-bar').children.slice(1), bar: ui.by('story-reply-bar'), live: ui.by('story-live') };
}
/** Enter without waiting for the bridge to go idle (a held call never lets it). */
const enterNow = async (field) => {
  const event = { type: 'keydown', target: field, key: 'Enter', isComposing: false, isTrusted: true, defaultPrevented: false, preventDefault() {} };
  for (const fn of field.listeners.keydown ?? []) fn(event);
  await turn();
};
const sentCount = (ui, channel) => ui.calls.filter((c) => c.channel === channel).length;

test('MSGR-11.276 N4: a reply settling while a reaction is in flight keeps aria-busy on the reply bar until the reaction settles; single-flight is unchanged', async () => {
  const { ui, gates, sent, field, buttons, bar, live } = await holding();
  await ui.key('r'); field.value = 'Count me in';
  await enterNow(field);
  ui.click(buttons[0]); await turn();
  await until(() => sent.length === 2, 'the reply and the reaction reached the service');
  assert.deepEqual([bar.getAttribute('aria-busy'), sentCount(ui, 'stories.reply'), sentCount(ui, 'stories.react')], ['true', 1, 1]);
  gates.reply(); await until(() => live.textContent === 'Reply sent', 'the reply settled');
  assert.equal(bar.getAttribute('aria-busy'), 'true', 'the reaction is still in flight: the bar stays busy (the base cleared it)');
  gates.react(); await until(() => live.textContent === 'Reacted ❤️', 'the reaction settled');
  assert.equal(bar.getAttribute('aria-busy'), null, 'both settled: not busy');
  assert.deepEqual([sentCount(ui, 'stories.reply'), sentCount(ui, 'stories.react')], [1, 1]);
  assert.match(await read('src/renderer/story-viewer.js'), /MSGR-11\.276-DESKTOP nit 4/);
});

test('MSGR-11.276 N4 control: a reaction settling first keeps the bar busy until the reply settles, and a reply alone clears it', async () => {
  const { ui, gates, field, buttons, bar, live } = await holding();
  await ui.key('r'); field.value = 'Count me in';
  await enterNow(field);
  ui.click(buttons[0]); await until(() => gates.react !== null, 'the reaction reached the service');
  gates.react(); await until(() => live.textContent === 'Reacted ❤️', 'the reaction settled');
  assert.equal(bar.getAttribute('aria-busy'), 'true', 'the reply is still in flight');
  gates.reply(); await until(() => live.textContent === 'Reply sent', 'the reply settled');
  assert.equal(bar.getAttribute('aria-busy'), null);
  field.value = 'Again'; await enterNow(field); await until(() => bar.getAttribute('aria-busy') === 'true', 'a lone reply in flight');
  gates.reply(); await until(() => bar.getAttribute('aria-busy') === null, 'a lone reply cleared the bar');
});
