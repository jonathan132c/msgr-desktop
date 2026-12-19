// MSGR-23.19-DESKTOP: the My story row's profile image, main-process side. Own stories (a posted text story to My story or a list, a
// photo / video story) are kept, counted in RECIPIENT order (oldest first, story-media.ts ownStoryOrder) and answered by
// stories.ownMedia as kind media | text. The driven app flow (posting through New story, then the row's measured ring / plus / preview and
// click split) is test/layout/my-story.mjs, run inside Electron by `npm run layout` and re-derived by test/workspace-layout.test.mjs.
// Real production composition: attachmentsFixture's encrypted store and libsignal sessions, createStories, storyMedia, createStoryPoster
// and storiesBoundary through the production dispatchCapability; only the relay edge and the clock are fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStoryPoster } from '../dist/main/stories-post.js';
import { createStories, storyMediaRef } from '../dist/main/stories.js';
import { ownStoryOrder, storyMedia } from '../dist/main/story-media.js';
import { storiesBoundary } from '../dist/main/stories-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { storyBackgrounds } from '../dist/main/messages-codec.js';
import { attachmentsFixture, plaintextOf } from './fixtures/attachments/harness.mjs';
import { alice, entrypoint } from './fixtures/messages/harness.mjs';
import { within } from './fixtures/unlink/harness.mjs';
import { pickHarness } from './fixtures/stories/pick-harness.mjs';

const text = (body, background = 'moss', font = 'display') => ({ text: body, background, font, link: '', audience: 'my-story' });
const groupRef = `group-${'ab'.repeat(16)}`, groupId = '11111111-1111-4111-8111-111111111111';

async function rig({ saveText, groups = false } = {}) {
  const a = await attachmentsFixture();
  const store = () => a.h.store(), ownAci = () => a.h.ctx.aci, now = () => a.h.clock.now;
  const armed = [];
  const timer = (fn) => { const entry = { fn, cancelled: false }; armed.push(entry); return () => { entry.cancelled = true; }; };
  const stories = createStories({ store, ownAci, now, timer, members: () => a.h.chats.members() });
  await stories.start();
  const own = storyMedia(store, ownAci, () => stories, now);
  const kept = [];
  const lane = () => {
    const base = a.f.messages.storyLane();
    return groups ? { ...base, sealGroup: async () => ({ messages: [] }), correctGroup: async () => false, send: async () => ({ kind: 'sent' }) } : base;
  };
  // MSGR-23.21-DESKTOP: a media story is posted only from a ref the pick service minted (the OS dialog, the 30 s rule), so the rig picks.
  const pick = pickHarness(a);
  const poster = createStoryPoster({ store, ownAci, now, timer: () => () => {}, lane, members: () => a.h.chats.members(), lists: () => null,
    ...(groups ? { groups: () => ({ resolve: () => ({ groupId }) }) } : {}),
    media: { upload: a.attachments.storyUpload, owns: pick.service.owns, release: pick.service.release, save: own.save,
      saveText: saveText ?? (async (...args) => { kept.push(args); return own.saveText(...args); }) } });
  const reveal = () => a.protection.revealAllowed();
  const handlers = storiesBoundary(() => stories, () => poster, own, reveal);
  const call = (channel, payload) => dispatchCapability(handlers, { channel, payload, senderUrl: entrypoint, entrypoint });
  const ownAt = (index) => call('stories.ownMedia', { index, includeMedia: true });
  const postMedia = async (plain) => {
    const picked = await pick.pick('video', plain);
    return picked.state === 'picked' ? call('stories.postMedia', { ref: picked.ref, audience: 'my-story', caption: '' }) : picked;
  };
  return { a, stories, own, poster, call, ownAt, postMedia, armed, kept, store, ownAci, handlers,
    async cleanup() { stories.stop(); await a.cleanup(); } };
}

test('MSGR-23.19 AC1 a posted my-story text story is kept as an own story and ownMedia answers it as kind text', async () => {
  const r = await rig();
  try {
    assert.equal((await r.call('stories.post', text('Moving day is Sunday', 'ocean', 'mono'))).state, 'posted');
    const first = await r.ownAt(0);
    assert.deepEqual({ state: first.state, count: first.count, kind: first.kind, text: first.text, background: first.background, font: first.font, mime: first.mime, bytes: first.bytes.byteLength },
      { state: 'ready', count: 1, kind: 'text', text: 'Moving day is Sunday', background: 'ocean', font: 'mono', mime: '', bytes: 0 });
    const [saved] = r.kept;
    assert.equal(saved[1], r.ownAci(), 'kept under this account');
    assert.deepEqual(saved[3], { body: 'Moving day is Sunday', background: storyBackgrounds[1], font: 'mono' }, 'the producer wire hex, never the word');
    assert.equal(r.stories.list().length, 0, 'the composer owns My story; no own duplicate in the contacts list');
  } finally { await r.cleanup(); }
});

test('MSGR-23.19 AC1 the newest own story is ownMedia index count-1', async () => {
  const r = await rig();
  try {
    await r.call('stories.post', text('first', 'moss'));
    await r.call('stories.post', text('second', 'rose'));
    const counted = await r.call('stories.ownMedia', { index: 0, includeMedia: false });
    assert.equal(counted.count, 2);
    assert.equal(counted.state, 'none');
    const newest = await r.ownAt(counted.count - 1);
    assert.deepEqual([newest.text, newest.background], ['second', 'rose']);
  } finally { await r.cleanup(); }
});

test('MSGR-23.19 AC3 ownMedia index order is the timestamp order the recipient received (text and media)', async () => {
  const r = await rig();
  const plain = plaintextOf(512);
  try {
    assert.equal((await r.call('stories.post', text('A one', 'moss'))).state, 'posted');
    assert.equal((await r.postMedia(plain)).state, 'posted');
    assert.equal((await r.call('stories.post', text('C three', 'clay'))).state, 'posted');
    const received = (await r.a.f.reads(r.a.f.device(alice, 1))).map((d) => JSON.parse(d.text)).filter((doc) => doc.kind === 'story')
      .sort((left, right) => left.timestamp - right.timestamp);
    assert.equal(received.length, 3);
    for (const [index, doc] of received.entries()) {
      const mine = await r.ownAt(index);
      assert.equal(mine.state, 'ready', `index ${index}`);
      if (doc.text) assert.deepEqual([mine.kind, mine.text], ['text', doc.text.body], `index ${index} is the recipient's ${index + 1}. story`);
      else { assert.equal(mine.kind, 'media'); assert.deepEqual(Buffer.from(mine.bytes), plain); assert.equal(mine.text, ''); }
    }
    assert.deepEqual([0, 1, 2].map((i) => received[i].text?.body ?? null), ['A one', null, 'C three']);
    assert.deepEqual([{ timestamp: 3 }, { timestamp: 1 }, { timestamp: 2 }].sort(ownStoryOrder).map((x) => x.timestamp), [1, 2, 3], 'the one named comparator is oldest first');
  } finally { await r.cleanup(); }
});

test('MSGR-23.19 stories.ownMedia text answers are re-derived by the dispatcher', async () => {
  const r = await rig();
  const base = { schemaVersion: 1, count: 1, revision: 1, state: 'ready', mime: '', bytes: new Uint8Array(), kind: 'text', text: 'hi', background: 'moss', font: 'body' };
  const answering = (answer) => {
    const handlers = storiesBoundary(() => r.stories, () => r.poster, { own: async () => ({ ...answer, bytes: new Uint8Array(answer.bytes) }) }, () => true);
    return dispatchCapability(handlers, { channel: 'stories.ownMedia', payload: { index: 0, includeMedia: true }, senderUrl: entrypoint, entrypoint });
  };
  try {
    assert.equal((await answering(base)).text, 'hi', 'the well-formed answer crosses');
    for (const [name, bad] of [['a text answer carrying bytes', { bytes: [1] }], ['an unknown background word', { background: '#3E6B14' }],
      ['an unknown font', { font: 'serif' }], ['a blank body', { text: '  ' }], ['an over-long body', { text: 'x'.repeat(701) }],
      ['a text answer with a mime', { mime: 'image/png' }], ['a ready answer with no kind', { kind: '' }],
      ['kind and text on none', { state: 'none' }], ['a media answer carrying text', { kind: 'media', mime: 'image/png', bytes: [1] }]]) {
      await assert.rejects(answering({ ...base, ...bad }), undefined, name);
    }
  } finally { await r.cleanup(); }
});

test('MSGR-23.19 a group text post keeps no own copy and a refused copy never turns posted into failed', async () => {
  const group = await rig({ groups: true });
  try {
    assert.equal((await group.call('stories.post', { ...text('for the tenants'), audience: groupRef })).state, 'posted');
    assert.equal(group.kept.length, 0, 'a group story is not kept');
    assert.equal((await group.call('stories.ownMedia', { index: 0, includeMedia: false })).count, 0);
  } finally { await group.cleanup(); }
  for (const saveText of [async () => false, async () => { throw new Error('store failed'); }]) {
    const r = await rig({ saveText });
    try {
      assert.equal((await r.call('stories.post', text('delivered anyway'))).state, 'posted');
      assert.equal((await r.call('stories.ownMedia', { index: 0, includeMedia: false })).count, 0);
    } finally { await r.cleanup(); }
  }
});

test('MSGR-23.19 expiry: the last own story expiring (the armed timer fired) answers count 0', async () => {
  const r = await rig();
  try {
    await r.call('stories.post', text('short lived'));
    assert.equal((await r.call('stories.ownMedia', { index: 0, includeMedia: false })).count, 1);
    r.a.f.advance(86_400_006);
    assert.equal((await r.call('stories.ownMedia', { index: 0, includeMedia: false })).count, 0, 'excluded at read time once expired');
    const timer = r.armed.filter((entry) => !entry.cancelled).at(-1);
    assert.ok(timer, 'the stories service armed its expiry timer');
    timer.fn();
    await within(r.stories.settled(), 'the expiry sweep');
    assert.deepEqual(r.stories.stored(), []);
    assert.deepEqual([(await r.ownAt(0)).state, (await r.ownAt(0)).kind], ['none', '']);
  } finally { await r.cleanup(); }
});

test('MSGR-23.19 deletion: turning Stories off deletes own stories, count 0', async () => {
  const r = await rig();
  try {
    await r.call('stories.post', text('to be deleted'));
    assert.equal((await r.call('stories.setEnabled', { on: false })).done, true);
    assert.equal((await r.call('stories.ownMedia', { index: 0, includeMedia: false })).state, 'protected', 'off: nothing is revealed');
    assert.equal((await r.call('stories.setEnabled', { on: true })).done, true);
    const after = await r.call('stories.ownMedia', { index: 0, includeMedia: false });
    assert.deepEqual([after.state, after.count], ['none', 0]);
  } finally { await r.cleanup(); }
});

test('MSGR-23.19 a missing own copy answers none with the count kept (a local read failure, nothing is downloaded)', async () => {
  const r = await rig();
  try {
    assert.equal((await r.postMedia(plaintextOf(512))).state, 'posted');
    const [row] = r.stories.stored();
    await r.store().deleteAttachment(storyMediaRef(r.ownAci(), row.timestamp));
    const answer = await r.ownAt(0);
    assert.deepEqual([answer.state, answer.count, answer.kind, answer.bytes.byteLength], ['none', 1, '', 0]);
  } finally { await r.cleanup(); }
});

/** The real (frozen) store's members with getAttachment wrapped by `around`; the same object every call, so own()'s store check holds. */
const wrapStore = (real, around) => ({ ...real, getAttachment: (id) => around(() => real.getAttachment(id)) });

test('MSGR-23.19 a preview asked while another media read is in flight answers protected (transient), never a cached none', async () => {
  const r = await rig();
  try {
    assert.equal((await r.postMedia(plaintextOf(512))).state, 'posted');
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const store = wrapStore(r.store(), async (read) => { await gate; return read(); });
    const own = storyMedia(() => store, r.ownAci, () => r.stories, () => r.a.h.clock.now);
    const first = own.own(0, true, () => true);
    const busy = await own.own(0, true, () => true);
    assert.equal(busy.state, 'protected', 'busy is transient, so the renderer asks again on the next poll');
    release();
    const done = await within(first, 'the held read');
    assert.deepEqual([done.state, done.kind], ['ready', 'media']);
  } finally { await r.cleanup(); }
});

test('MSGR-23.19 protection turning on during a media read answers protected, never none', async () => {
  const r = await rig();
  try {
    assert.equal((await r.postMedia(plaintextOf(512))).state, 'posted');
    let shown = true;
    const store = wrapStore(r.store(), async (read) => { const sealed = await read(); shown = false; return sealed; });
    const own = storyMedia(() => store, r.ownAci, () => r.stories, () => r.a.h.clock.now);
    const answer = await own.own(0, true, () => shown);
    assert.deepEqual([answer.state, answer.bytes.byteLength], ['protected', 0]);
  } finally { await r.cleanup(); }
});

test('MSGR-23.19 a text story answer reads the stories store once', async () => {
  const r = await rig();
  try {
    await r.call('stories.post', text('read once'));
    let reads = 0;
    const counted = { ...r.stories, stored: () => { reads++; return r.stories.stored(); } };
    const own = storyMedia(r.store, r.ownAci, () => counted, () => r.a.h.clock.now);
    const answer = await own.own(0, true, () => true);
    assert.deepEqual([answer.state, answer.kind, answer.text], ['ready', 'text', 'read once']);
    assert.equal(reads, 1, 'one stored() pass per includeMedia answer');
  } finally { await r.cleanup(); }
});

test('MSGR-23.19 protected while the screen is locked, text stories included', async () => {
  const r = await rig();
  try {
    await r.call('stories.post', text('private'));
    r.a.protection.screenLocked(true);
    const locked = await r.ownAt(0);
    assert.deepEqual([locked.state, locked.kind, locked.text, locked.count], ['protected', '', '', 0]);
  } finally { await r.cleanup(); }
});
