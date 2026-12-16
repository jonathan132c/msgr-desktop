import test from 'node:test';
import assert from 'node:assert/strict';
import { createStoryPoster } from '../dist/main/stories-post.js';
import { createStories, storyMediaRef } from '../dist/main/stories.js';
import { storyMedia } from '../dist/main/story-media.js';
import { storiesBoundary } from '../dist/main/stories-boundary.js';
import { attachmentsFixture, plaintextOf } from './fixtures/attachments/harness.mjs';
import { alice } from './fixtures/messages/harness.mjs';
import { dispatchCapability } from '../dist/main/security.js';
import { entrypoint } from './fixtures/messages/harness.mjs';

test('six media stories reach the accepted audience and their protected local copies expire', async () => {
  const a = await attachmentsFixture();
  const store = () => a.h.store(), ownAci = () => a.h.ctx.aci, now = () => a.h.clock.now;
  const timer = () => () => {};
  const stories = createStories({ store, ownAci, now, timer, members: () => a.h.chats.members() });
  const own = storyMedia(store, ownAci, () => stories, now);
  const poster = createStoryPoster({ store, ownAci, now, timer, lane: () => a.f.messages.storyLane(),
    members: () => a.h.chats.members(), lists: () => null,
    media: { upload: a.attachments.storyUpload, save: own.save } });
  const handlers = storiesBoundary(() => stories, () => poster, own, () => a.protection.revealAllowed());
  const call = (channel, payload) => dispatchCapability(handlers, { channel, payload, senderUrl: entrypoint, entrypoint });
  const plain = plaintextOf(512);
  try {
    for (let index = 0; index < 6; index++) {
      const opened = await a.call('attachments.begin', { name: 'clip.mp4', type: 'video/mp4', size: plain.length });
      await a.call('attachments.append', { ref: opened.ref, bytes: plain.toString('base64') });
      assert.equal((await call('stories.postMedia', { ref: opened.ref, audience: 'my-story' })).state, 'posted');
    }
    const docs = await a.f.reads(a.f.device(alice, 1));
    assert.equal(docs.filter((doc) => doc.type === 'story').length, 6);
    const posted = stories.stored();
    assert.equal(posted.length, 6);
    assert.deepEqual(stories.list(), [], 'the composer owns My story; no own duplicate appears in the contacts list');
    const displayed = await call('stories.ownMedia', { index: 0, includeMedia: true });
    assert.equal(displayed.count, 6);
    assert.equal(displayed.state, 'ready');
    assert.equal(displayed.mime, 'video/mp4');
    assert.equal(displayed.kind, 'media');
    assert.deepEqual(Buffer.from(displayed.bytes), plain);
    a.protection.screenLocked(true);
    assert.equal((await call('stories.ownMedia', { index: 0, includeMedia: true })).state, 'protected');
    a.f.advance(86_400_006);
    await stories.sweep();
    assert.deepEqual(stories.stored(), []);
    assert.equal(await store().getAttachment(storyMediaRef(ownAci(), posted[0].timestamp)), undefined);
  } finally {
    stories.stop();
    await a.cleanup();
  }
});
