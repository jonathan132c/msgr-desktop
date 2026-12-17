// MSGR-23.7-DESKTOP (tests named MSGR-23.7 ACn): replying to and reacting to a story through the PRODUCTION main-process path
// (fixtures/stories/reply-harness.mjs): the dispatcher over stories-viewer-boundary.ts -> stories-viewer.ts -> story-reply.ts ->
// messages.ts's outbox lane, sealed by the real libsignal peer sessions, PUT over the harness's fake relay (the only fake besides the clock),
// decrypted by the author's own libsignal device. The receive side runs real libsignal envelopes through messages.ts into the encrypted history.
// Every wait is on a production settled() signal or an awaited call; the byte comparisons read the vectors from docs/content-schema.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { alice, hour, mara, reactAt, replyAt, replyFixture, groupReplyFixture, sealedPhoto, stored, storyAt, tomatoes } from './fixtures/stories/reply-harness.mjs';
import { messagesFixture } from './fixtures/messages/harness.mjs';
import { fakeVideoHost } from './fixtures/stories/video-host.mjs';
import { readAccountState } from '../dist/main/account-sync-reducers.js';
import { storyViewerBoundary } from '../dist/main/stories-viewer-boundary.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const vectors = new Map([...read('docs/content-schema.md').matchAll(/```json vector=(\S+)[^\n]*\n([^\n]*)\n```/g)].map((m) => [m[1], m[2]]));
const refused = { message: 'capability refused' };
const heart = '❤️';

test('MSGR-23.7 AC1: R, "Count me in" and Enter send exactly ONE text to Mara\'s aci, byte-identical to the story-reply vector', async () => {
  const r = await replyFixture();
  try {
    await r.seed({ authorAci: mara, timestamp: storyAt, body: tomatoes });
    const story = await r.view();
    assert.equal(story.canReply, true, 'Mara has a listed direct chat, so the reply field is offered');
    assert.equal(story.replyName, 'Reply to Mara…', 'the placeholder is built in main from the author\'s first name');
    const before = r.f.h.requests.length;
    const answer = await r.call('stories.reply', { storyRef: story.storyRef, text: 'Count me in' });
    await r.f.settled('story reply');
    assert.deepEqual(answer, { schemaVersion: 1, state: 'queued' });
    const sent = r.f.puts(mara);
    assert.equal(sent.length, 1, 'exactly one PUT /v1/messages/<Mara\'s aci>');
    assert.equal(sent[0].status, 200);
    const docs = await r.f.reads(r.device);
    assert.equal(docs.length, 1, 'one item for her one device');
    assert.ok(['prekey', 'ciphertext'].includes(docs[0].type), 'a libsignal envelope');
    assert.equal(docs[0].text, vectors.get('story-reply'), 'the decrypted document is the story-reply vector byte for byte');
    // Nothing else left but this account's own sentSync copy (own aci): no group, no other account.
    const own = r.f.h.ctx.aci, others = r.f.h.requests.slice(before).filter((q) => q.method === 'PUT' && q.path !== `/v1/messages/${mara}` && q.path !== `/v1/messages/${own}`);
    assert.deepEqual(others.map((q) => q.path), [], 'no other request carried a message');
  } finally { await r.f.cleanup(); }
});

test('MSGR-23.7 AC1: the reply\'s sentSync stays inside the closed account-state text (no storyContext) and is accepted, not refused', async () => {
  const r = await replyFixture();
  try {
    await r.seed({ authorAci: mara, timestamp: storyAt, body: tomatoes });
    await r.call('stories.reply', { storyRef: (await r.view()).storyRef, text: 'Count me in' });
    await r.f.settled('story reply');
    assert.equal(r.emitted.length, 1, 'ONE sentSync for the reply');
    const { event, result } = r.emitted[0];
    assert.notEqual(result, 'refused', 'the account-state codec accepted it');
    assert.deepEqual(Object.keys(event.content).sort(), ['body', 'kind', 'timestamp', 'v'], 'only the published text keys');
    assert.equal(event.content.body, 'Count me in');
    assert.doesNotMatch(JSON.stringify(event), /storyContext/);
  } finally { await r.f.cleanup(); }
});

test('MSGR-23.7 AC1: viewing sends nothing; a blank or oversized text, an unknown, an expired or a malformed story ref is refused whole', async () => {
  const r = await replyFixture();
  try {
    await r.seed({ authorAci: mara, timestamp: storyAt, body: tomatoes });
    const before = r.f.h.requests.length, row = r.rowRef();
    await r.call('stories.open', { ref: row });
    const story = await r.view(0, row);
    await r.call('stories.markViewed', { storyRef: story.storyRef });
    await r.f.settled('viewed');
    assert.equal(r.f.h.requests.length, before, 'open, view and markViewed made NO request');
    for (const payload of [{ storyRef: story.storyRef, text: '' }, { storyRef: story.storyRef, text: '  \n ' }, { storyRef: story.storyRef, text: 'x'.repeat(4097) },
      { storyRef: 'a'.repeat(32), text: 'hi' }, { storyRef: 'not-a-ref', text: 'hi' }, { storyRef: story.storyRef, text: 'hi', aci: mara }]) {
      await assert.rejects(r.call('stories.reply', payload), refused, JSON.stringify(payload).slice(0, 60));
    }
    r.f.h.clock.now += 25 * hour;
    await assert.rejects(r.call('stories.reply', { storyRef: story.storyRef, text: 'too late' }), refused, 'an expired story is gone');
    await assert.rejects(r.call('stories.react', { storyRef: story.storyRef, emoji: heart }), refused);
    assert.equal(r.f.h.requests.length, before, 'every refused call left nothing on the relay');
  } finally { await r.f.cleanup(); }
});

test('MSGR-23.7 AC2: the reply shows in Mara\'s 1:1 with the quote "Story · First tomatoes of the year. Bring a bag Saturday."', async () => {
  const r = await replyFixture();
  try {
    await r.seed({ authorAci: mara, timestamp: storyAt, body: `${tomatoes}\nsecond line never quoted` });
    await r.call('stories.reply', { storyRef: (await r.view()).storyRef, text: 'Count me in' });
    await r.f.settled('story reply');
    const rows = await r.f.transcript('Mara Okafor');
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].text, rows[0].outgoing, rows[0].quoteState, rows[0].quoteSender, rows[0].quoteText, rows[0].quoteRef],
      ['Count me in', true, 'story', 'Story', tomatoes, ''], 'only the first line, a non-navigable quote');
  } finally { await r.f.cleanup(); }
});

for (const [name, contentType, word] of [['photo', 'image/jpeg', 'Photo'], ['video', 'video/mp4', 'Video']]) {
  test(`MSGR-23.7 AC2: a reply to a ${name} story quotes "Story · ${word}"`, async () => {
    const r = await replyFixture();
    try {
      await r.seed({ authorAci: mara, timestamp: storyAt, attachment: sealedPhoto({ contentType }).pointer, caption: 'Quartz caption' });
      await r.call('stories.reply', { storyRef: (await r.view()).storyRef, text: 'Lovely' });
      await r.f.settled('story reply');
      const [row] = await r.f.transcript('Mara Okafor');
      assert.deepEqual([row.quoteState, row.quoteSender, row.quoteText], ['story', 'Story', word]);
    } finally { await r.f.cleanup(); }
  });
}

for (const failure of ['transport', 'decrypt']) {
  test(`MSGR-23.7 AC2 regression: a photo story whose media answered ${failure} still quotes "Story · Photo" (it never depends on the media answer)`, async () => {
    const r = await replyFixture();
    try {
      const photo = sealedPhoto({ digestOf: failure === 'decrypt' ? Buffer.from('another file') : undefined });
      if (failure === 'decrypt') r.fakes.sealed = photo.sealed;
      await r.seed({ authorAci: mara, timestamp: storyAt, attachment: photo.pointer });
      const story = await r.view();
      assert.equal((await r.call('stories.media', { storyRef: story.storyRef })).state, failure, 'the media read failed as named');
      await r.call('stories.reply', { storyRef: story.storyRef, text: 'Lovely' });
      await r.f.settled('story reply');
      const [row] = await r.f.transcript('Mara Okafor');
      assert.deepEqual([row.quoteSender, row.quoteText], ['Story', 'Photo']);
    } finally { await r.f.cleanup(); }
  });
}

test('MSGR-23.7 AC2: a reply to a GROUP story goes ONE 1:1 text to the author and NOTHING to the group, a member or a sender-key hand-off', async () => {
  const r = await groupReplyFixture();
  try {
    await r.seed({ authorAci: alice, groupId: r.groupId, timestamp: r.f.h.clock.now - 2 * hour, body: 'Meeting moved to Thursday.' });
    const row = r.f.stories.list().find((x) => x.group === true).ref;
    const story = await r.view(0, row);
    assert.equal(story.canReply, true);
    assert.match(story.replyName, /^Reply to Alice…$/, 'named for the AUTHOR\'s first name, not the group');
    const before = r.f.h.requests.length;
    assert.equal((await r.call('stories.reply', { storyRef: story.storyRef, text: 'Count me in' })).state, 'queued');
    await r.f.settled('group story reply');
    const sent = r.f.h.requests.slice(before).filter((q) => q.method === 'PUT').map((q) => q.path), own = r.f.h.ctx.aci;
    // Alice has two devices: the first PUT names one and the relay's 409 asks for the other, so ONE refused entry and ONE accepted re-send, both to Alice.
    assert.deepEqual([...new Set(sent.filter((p) => p !== `/v1/messages/${own}`))], [`/v1/messages/${alice}`], 'every message PUT went to Alice (own-device sync aside)');
    assert.equal(r.f.puts(alice).filter((p) => p.status === 200).length, 1, 'ONE accepted batch');
    assert.equal(r.f.groupPuts().length, 0, 'ZERO PUT /v1/groups/<id>/messages');
    const items = r.f.puts(alice).flatMap((p) => p.body.messages);
    assert.ok(items.length >= 1 && items.every((m) => m.type === 'prekey' || m.type === 'ciphertext'), 'only ordinary 1:1 items: no story, typing or sender-key tag');
    const [first] = await r.f.reads(r.authorDevices[0]);
    assert.equal(JSON.parse(first.text).kind, 'text', 'the author\'s device opens one text (not a senderKeyDistribution)');
    assert.equal(JSON.parse(first.text).storyContext.authorAci, alice);
    const [shown] = await r.f.transcript('Alice Liddell');
    assert.deepEqual([shown.text, shown.quoteState, shown.quoteText], ['Count me in', 'story', 'Meeting moved to Thursday.']);
  } finally { await r.f.cleanup(); }
});

test('MSGR-23.7 AC2: a blocked author is `unsupported`: nothing is written or sent, and the reply field is not offered', async () => {
  const r = await replyFixture();
  try {
    await r.seed({ authorAci: mara, timestamp: storyAt, body: tomatoes });
    const account = readAccountState(r.f.h.store()), now = r.f.h.clock.now;
    await r.f.h.store().put('profile', 'account-state', { ...account, versions: { ...account.versions, [`block:${mara}`]: [now, '1'] } });
    const story = await r.view(), before = r.f.h.requests.length;
    assert.equal(story.canReply, false);
    assert.equal((await r.call('stories.reply', { storyRef: story.storyRef, text: 'hi' })).state, 'unsupported');
    assert.equal((await r.call('stories.react', { storyRef: story.storyRef, emoji: heart })).state, 'unsupported');
    await r.f.settled('refused');
    assert.equal(r.f.h.requests.length, before, 'no envelope');
    assert.deepEqual(await r.f.transcript('Mara Okafor'), [], 'no row');
  } finally { await r.f.cleanup(); }
});

for (const emoji of ['❤️', '😂', '🔥']) {
  test(`MSGR-23.7 AC3: "React ${emoji}" sends one story reaction, and the sender's transcript reads "You reacted ${emoji} to Mara Okafor's story"`, async () => {
    const r = await replyFixture();
    try {
      r.f.h.clock.now = reactAt;
      await r.seed({ authorAci: mara, timestamp: storyAt, body: tomatoes });
      const answer = await r.call('stories.react', { storyRef: (await r.view()).storyRef, emoji });
      await r.f.settled('story reaction');
      assert.deepEqual(answer, { schemaVersion: 1, state: 'queued' });
      assert.equal(r.f.puts(mara).length, 1, 'exactly one PUT to the author');
      const docs = await r.f.reads(r.device);
      assert.equal(docs.length, 1);
      if (emoji === heart) assert.equal(docs[0].text, vectors.get('story-reaction'), 'the heart is the story-reaction vector byte for byte');
      assert.deepEqual(JSON.parse(docs[0].text), { emoji, kind: 'reaction', remove: false, story: true, targetAuthorAci: mara, targetTimestamp: storyAt, timestamp: reactAt, v: 1 });
      const rows = await r.f.transcript('Mara Okafor');
      assert.deepEqual(rows.map((x) => [x.kind, x.text]), [['system', `You reacted ${emoji} to Mara Okafor's story`]]);
      assert.equal(rows[0].reactions, '', 'never a reactions-table entry');
      assert.equal(r.emitted.length, 0, 'no sentSync: the story is not a message the phone holds (named gap)');
    } finally { await r.f.cleanup(); }
  });
}

test('MSGR-23.7 AC3: only the three offered emoji are accepted; anything else is refused whole', async () => {
  const r = await replyFixture();
  try {
    await r.seed({ authorAci: mara, timestamp: storyAt, body: tomatoes });
    const story = await r.view(), before = r.f.h.requests.length;
    for (const emoji of ['👍', '', 'x', '❤', '❤️❤️']) await assert.rejects(r.call('stories.react', { storyRef: story.storyRef, emoji }), refused, JSON.stringify(emoji));
    assert.equal(r.f.h.requests.length, before);
  } finally { await r.f.cleanup(); }
});

/** A peer (Alice) sends the author-side documents to THIS account: it is the story author. */
async function received({ story = true } = {}) {
  const f = await messagesFixture(), a = f.device(alice, 1);
  await f.pairWith(a);
  const own = f.h.ctx.aci, at = f.h.clock.now;
  // This account's own story, kept as stories.ts saveOwn keeps one (a text story posted from this computer): 23.5 h old, so it expires in 30 min.
  const storyAt = at - 23.5 * hour;
  if (story && !(await f.stories.saveOwn(stored({ authorAci: own, timestamp: storyAt, body: 'Pizza Friday\nbring plates' }), f.h.store()))) throw new Error('fixture: own story not kept');
  return { f, a, own, at, storyAt };
}
const reaction = (c, emoji = heart, patch = {}) => ({ v: 1, kind: 'reaction', timestamp: c.at, targetTimestamp: c.storyAt, targetAuthorAci: c.own, emoji, remove: false, story: true, ...patch });

test('MSGR-23.7 AC3: the author\'s device shows "<Name> reacted ❤️ to your story" as ONE system row; never a chip, a notification or a second row on replay', async () => {
  const c = await received();
  try {
    await c.f.deliver([await c.f.frame(c.a, reaction(c))]);
    const rows = await c.f.transcript('Alice Liddell');
    assert.deepEqual(rows.map((x) => [x.kind, x.text]), [['system', `Alice Liddell reacted ${heart} to your story`]]);
    assert.deepEqual(rows.map((x) => x.reactions), [''], 'no reactions-table chip');
    assert.deepEqual(c.f.osNotifications, [], 'no OS reaction notification');
    assert.equal((await c.f.call('notify.next')).found, false, 'no in-window reaction toast');
    await c.f.deliver([await c.f.frame(c.a, reaction(c), { timestamp: c.at + 1 })]);
    assert.equal((await c.f.transcript('Alice Liddell')).length, 1, 'a replay of the same reaction writes no second row');
    await c.f.deliver([await c.f.frame(c.a, reaction(c, '🔥', { timestamp: c.at + 5 }))]);
    assert.deepEqual((await c.f.transcript('Alice Liddell')).map((x) => x.text), [`Alice Liddell reacted ${heart} to your story`, 'Alice Liddell reacted 🔥 to your story'], 'a different reaction is its own row');
  } finally { await c.f.cleanup(); }
});

test('MSGR-23.7 AC3: a story reaction naming ANOTHER author, a removal or a bad emoji is dropped as unsupported (no row); a group-tagged one is never read', async () => {
  const c = await received();
  try {
    const before = c.f.messages.refusals().unsupported;
    for (const doc of [reaction(c, heart, { targetAuthorAci: alice }), reaction(c, heart, { remove: true, timestamp: c.at + 1 }), reaction(c, 'not an emoji', { timestamp: c.at + 2 })]) {
      await c.f.deliver([await c.f.frame(c.a, doc)]);
    }
    assert.equal(c.f.messages.refusals().unsupported - before, 3);
    assert.deepEqual(await c.f.transcript('Alice Liddell'), []);
    assert.deepEqual(c.f.osNotifications, []);
  } finally { await c.f.cleanup(); }
});

test('MSGR-23.7 AC4: a received text with storyContext shows "Your story · <excerpt>", then "Story no longer available" once the story expired', async () => {
  const c = await received();
  try {
    await c.f.deliver([await c.f.frame(c.a, { v: 1, kind: 'text', timestamp: c.at, body: 'Count me in', storyContext: { authorAci: c.own, timestamp: c.storyAt } })]);
    const [row] = await c.f.transcript('Alice Liddell');
    assert.deepEqual([row.text, row.outgoing, row.quoteState, row.quoteSender, row.quoteText, row.quoteRef], ['Count me in', false, 'story', 'Your story', 'Pizza Friday', '']);
    // Timer expiry (the injected clock past expiresAt through the production timer), apart from an explicit stop below.
    const minute = 60_000;
    c.f.advance(29 * minute);
    assert.equal((await c.f.transcript('Alice Liddell'))[0].quoteSender, 'Your story', 'still held a minute before it expires (it expires 30 min after now)');
    c.f.advance(minute);
    await c.f.settled('story expired');
    const [gone] = await c.f.transcript('Alice Liddell');
    assert.deepEqual([gone.quoteState, gone.quoteSender, gone.quoteText], ['story', '', 'Story no longer available']);
  } finally { await c.f.cleanup(); }
});

test('MSGR-23.7 AC4: turning Stories off (an explicit stop that deletes the story) reads "Story no longer available" the same way', async () => {
  const c = await received();
  try {
    await c.f.deliver([await c.f.frame(c.a, { v: 1, kind: 'text', timestamp: c.at, body: 'Count me in', storyContext: { authorAci: c.own, timestamp: c.storyAt } })]);
    assert.equal((await c.f.transcript('Alice Liddell'))[0].quoteSender, 'Your story');
    assert.equal((await c.f.call('stories.setEnabled', { on: false })).done, true);
    await c.f.settled('stories off');
    assert.deepEqual((await c.f.transcript('Alice Liddell')).map((x) => [x.quoteSender, x.quoteText]), [['', 'Story no longer available']]);
  } finally { await c.f.cleanup(); }
});

test('MSGR-23.7 AC4: a storyContext naming another author is a plain text; a story this computer never held is "no longer available"; a malformed one is Unsupported', async () => {
  const c = await received({ story: false });
  try {
    await c.f.deliver([await c.f.frame(c.a, { v: 1, kind: 'text', timestamp: c.at, body: 'plain reply', storyContext: { authorAci: alice, timestamp: c.storyAt } })]);
    await c.f.deliver([await c.f.frame(c.a, { v: 1, kind: 'text', timestamp: c.at + 1, body: 'never held', storyContext: { authorAci: c.own, timestamp: c.storyAt } })]);
    const before = c.f.messages.refusals().malformed;
    await c.f.deliver([await c.f.frame(c.a, { v: 1, kind: 'text', timestamp: c.at + 2, body: 'bad context', storyContext: { authorAci: c.own.toUpperCase().replace(/[0-9-]/g, 'A'), timestamp: 'x' } })]);
    const rows = await c.f.transcript('Alice Liddell');
    assert.deepEqual(rows.map((x) => [x.text, x.quoteState, x.quoteSender, x.quoteText]), [['plain reply', '', '', ''], ['never held', 'story', '', 'Story no longer available']]);
    assert.equal(c.f.messages.refusals().malformed - before, 1, 'the malformed storyContext made the text Unsupported WHOLE: no row');
  } finally { await c.f.cleanup(); }
});

test('MSGR-23.7 AC7: a reply and a reaction leave only as libsignal envelopes; no relay body, URL or log line carries a name, the text, the excerpt, the emoji or the key', async () => {
  const r = await replyFixture(), logged = [], saved = {}, writes = [];
  for (const m of ['log', 'info', 'warn', 'error', 'debug']) { saved[m] = console[m]; console[m] = (...args) => logged.push(args); }
  const out = process.stdout.write, err = process.stderr.write;
  process.stdout.write = (chunk, ...rest) => { writes.push(String(chunk)); return typeof rest.at(-1) === 'function' ? rest.at(-1)() ?? true : true; };
  process.stderr.write = (chunk, ...rest) => { writes.push(String(chunk)); return typeof rest.at(-1) === 'function' ? rest.at(-1)() ?? true : true; };
  try {
    await r.seed({ authorAci: mara, timestamp: storyAt, body: tomatoes });
    const story = await r.view();
    await r.call('stories.reply', { storyRef: story.storyRef, text: 'Count me in' });
    await r.f.settled('reply');
    r.f.h.clock.now = reactAt;
    await r.call('stories.react', { storyRef: story.storyRef, emoji: heart });
    await r.f.settled('react');
    const sent = r.puts().filter((q) => q.path === `/v1/messages/${mara}`);
    assert.equal(sent.length, 2, 'one reply, one reaction');
    for (const q of sent) {
      const body = JSON.parse(q.body);
      assert.ok(body.messages.length > 0 && body.messages.every((m) => (m.type === 'prekey' || m.type === 'ciphertext') && /^[A-Za-z0-9+/=]+$/.test(m.content)), 'ciphertext items only');
    }
    const wire = r.puts().map((q) => `${q.path}\n${q.body}`).join('\n');
    for (const secret of ['Count me in', 'First tomatoes', 'Mara', 'Okafor', heart, 'storyContext', 'targetAuthorAci', 'story-reply', mara.replace(/-/g, '')]) assert.equal(wire.includes(secret), false, `the relay never saw ${secret}`);
    // The only way back to the document is the author's libsignal decrypt.
    assert.deepEqual((await r.f.reads(r.device)).map((d) => JSON.parse(d.text).kind), ['text', 'reaction']);
  } finally {
    process.stdout.write = out; process.stderr.write = err; Object.assign(console, saved);
    await r.f.cleanup();
  }
  const log = JSON.stringify([...logged, ...writes]);
  for (const secret of ['Count me in', 'tomatoes', 'Mara', 'Okafor', heart, mara]) assert.equal(log.includes(secret), false, `no log or stream line carried ${secret}`);
  const source = read('src/main/story-reply.ts');
  assert.doesNotMatch(source, /console\.|process\.std|logger|\blog\(/i, 'story-reply.ts has no log call');
});

test('MSGR-23.7 AC7 failure boundary: with the peer session layer down nothing is sent in the clear (the reply is retained, zero relay bodies)', async () => {
  const r = await replyFixture();
  try {
    await r.seed({ authorAci: mara, timestamp: storyAt, body: tomatoes });
    const story = await r.view(), before = r.f.h.requests.length;
    r.f.peersDown(true);
    const answer = await r.call('stories.reply', { storyRef: story.storyRef, text: 'Count me in' });
    await r.f.settled('retained');
    assert.notEqual(answer.state, 'queued', 'not claimed as sent');
    assert.deepEqual(r.puts().slice(r.puts().length - (r.f.h.requests.length - before)).filter((q) => q.path === `/v1/messages/${mara}`), [], 'nothing to the author');
    assert.equal(r.f.h.requests.slice(before).some((q) => q.body && String(q.body).includes('Count me in')), false, 'no plaintext body reached the relay');
  } finally { await r.f.cleanup(); }
});

test('MSGR-23.7: without a reply service the channels answer unavailable (never a silent send), and the dispatcher still validates the request', async () => {
  const r = await replyFixture();
  try {
    await r.seed({ authorAci: mara, timestamp: storyAt, body: tomatoes });
    const story = await r.view();
    const { createStoryViewer } = await import('../dist/main/stories-viewer.js');
    const bare = createStoryViewer({ stories: () => r.f.stories, now: () => r.f.h.clock.now, members: () => r.f.h.chats.members(), media: { view: async () => ({ ok: false, view: null }) },
      allowed: () => true, open: async () => {}, monotonic: () => 0, download: async () => { throw new Error('none'); }, video: fakeVideoHost().video }); // MSGR-23.25 made the playback host required
    const handlers = storyViewerBoundary(() => bare), before = r.f.h.requests.length;
    const own = bare.view(r.rowRef(), 0); // this viewer's own per-launch ref
    assert.equal(own.canReply, false);
    assert.deepEqual(await handlers['stories.reply']({ storyRef: own.storyRef, text: 'hi' }), { schemaVersion: 1, state: 'unavailable' });
    assert.deepEqual(await handlers['stories.react']({ storyRef: own.storyRef, emoji: heart }), { schemaVersion: 1, state: 'unavailable' });
    assert.deepEqual(await storyViewerBoundary(() => null)['stories.reply']({ storyRef: story.storyRef, text: 'hi' }), { schemaVersion: 1, state: 'unavailable' });
    assert.equal(r.f.h.requests.length, before);
  } finally { await r.f.cleanup(); }
});
