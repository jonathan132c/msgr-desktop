// MSGR-23.7-DESKTOP (tests named MSGR-23.7 ACn): both sides of a story reply / reaction as the transcript DRAWS them: the verbatim ui.js + chats.js +
// search.js + transcript.js in one vm context (fixtures/search/search-ui.mjs), answered through the production dispatcher by the REAL message path
// (fixtures/messages/harness.mjs and fixtures/stories/reply-harness.mjs): the quote block's state `story`, its one line, and that it is never
// navigable. The words are the main process's (test/story-reply.test.mjs pins them at the boundary); this suite pins that the renderer paints them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';
import { mara, replyFixture, storyAt, stored, tomatoes } from './fixtures/stories/reply-harness.mjs';

const hour = 3_600_000, minute = 60_000, heart = '❤️', STALL_MS = 20_000;
const finish = async (f) => { await f.settled('drained before cleanup').catch(() => {}); await f.cleanup(); };
const find = (node, cls) => (node.className === cls ? node : node.children.map((c) => find(c, cls)).find(Boolean));
const words = (q) => q.children.map((c) => c.textContent).join('');

async function open(f, title) {
  const view = await loadSearchUi(f, { composer: true, quotes: true });
  await view.rendered(1);
  const transcript = view.by('transcript');
  const show = async (name) => { const loads = view.signals.transcript.length; view.row(name).click(); await view.until(() => view.signals.transcript.length > loads, `${name} opened`, STALL_MS); };
  await show(title);
  const rowOf = (text) => transcript.children.find((n) => (n.className === 'msg-own' ? n : n.children[0]).children
    .find((p) => p.className !== 'msg-author' && p.className !== 'msg-quote' && p.className !== 'msg-preview')?.textContent === text);
  return { view, transcript, show, rowOf };
}

test('MSGR-23.7 AC4: a received reply draws "Your story · <excerpt>", then "Story no longer available" once the story expired; the block is never navigable', async () => {
  const f = await messagesFixture();
  try {
    const a = f.device(alice, 1), at = f.h.clock.now, own = f.h.ctx.aci, storyTs = at - 23.5 * hour;
    await f.pairWith(a);
    assert.equal(await f.stories.saveOwn(stored({ authorAci: own, timestamp: storyTs, body: 'Pizza Friday\nbring plates' }), f.h.store()), true);
    await f.deliver([await f.frame(a, { v: 1, kind: 'text', timestamp: at, body: 'Count me in', storyContext: { authorAci: own, timestamp: storyTs } })]);
    const c = await open(f, 'Alice Liddell');
    const quote = () => find(c.rowOf('Count me in'), 'msg-quote');
    // MSGR-11.276 nit 3: a story quote is plain text, so it carries no role, aria-disabled or aria-label (its visible line is the accessible text).
    assert.deepEqual([quote().dataset.state, words(quote()), quote().tabIndex, quote().getAttribute('role'), quote().getAttribute('aria-disabled'), quote().dataset.quoteRef, quote().getAttribute('aria-label')],
      ['story', 'Your story · Pizza Friday', -1, null, null, '', null]);
    const calls = c.view.calls.length;
    quote().dispatch('click', { isTrusted: true }); quote().dispatch('keydown', { key: 'Enter', isTrusted: true });
    assert.equal(c.view.calls.length, calls, 'a story quote asks the main process for nothing: it is not navigable');
    // The story expires on the injected clock; the next open re-reads it.
    f.advance(30 * minute); await f.settled('story expired');
    await c.show('Note to Self'); await c.show('Alice Liddell');
    assert.deepEqual([quote().dataset.state, words(quote()), quote().getAttribute('aria-disabled')], ['story', 'Story no longer available', null]);
  } finally { await finish(f); }
});

test('MSGR-23.7 AC3: a received story reaction draws as ONE system row "<Name> reacted ❤️ to your story", never a chip on any message', async () => {
  const f = await messagesFixture();
  try {
    const a = f.device(alice, 1), at = f.h.clock.now, own = f.h.ctx.aci, storyTs = at - hour;
    await f.pairWith(a);
    await f.stories.saveOwn(stored({ authorAci: own, timestamp: storyTs, body: 'Pizza Friday' }), f.h.store());
    await f.deliver([await f.frame(a, { v: 1, kind: 'text', timestamp: at - 1000, body: 'an ordinary message' })]);
    await f.deliver([await f.frame(a, { v: 1, kind: 'reaction', timestamp: at, targetTimestamp: storyTs, targetAuthorAci: own, emoji: heart, remove: false, story: true })]);
    const c = await open(f, 'Alice Liddell');
    const texts = c.transcript.children.map((n) => n.textContent);
    assert.equal(texts.filter((t) => t.includes(`reacted ${heart} to your story`)).length, 1);
    assert.ok(texts.some((t) => t.includes(`Alice Liddell reacted ${heart} to your story`)));
    assert.equal(c.transcript.children.some((n) => find(n, 'msg-reactions') !== undefined || find(n, 'msg-reaction') !== undefined), false, 'no reaction chip anywhere');
  } finally { await finish(f); }
});

test('MSGR-23.7 AC2: the sender\'s own reply draws "Story · <first line>" in Mara\'s 1:1, and her reaction row reads "You reacted ❤️ to Mara Okafor\'s story"', async () => {
  const r = await replyFixture();
  try {
    await r.seed({ authorAci: mara, timestamp: storyAt, body: `${tomatoes}\nnever shown` });
    const story = await r.view();
    await r.call('stories.reply', { storyRef: story.storyRef, text: 'Count me in' });
    await r.f.settled('reply');
    r.f.h.clock.now += 1000;
    await r.call('stories.react', { storyRef: story.storyRef, emoji: heart });
    await r.f.settled('reaction');
    const c = await open(r.f, 'Mara Okafor');
    const quote = find(c.rowOf('Count me in'), 'msg-quote');
    assert.deepEqual([quote.dataset.state, words(quote), quote.tabIndex, quote.dataset.quoteRef], ['story', `Story · ${tomatoes}`, -1, '']);
    assert.ok(c.transcript.children.some((n) => n.textContent.includes(`You reacted ${heart} to Mara Okafor's story`)));
  } finally { await finish(r.f); }
});
