import test from 'node:test';
import assert from 'node:assert/strict';
import { within } from './fixtures/settings/settings-ui.mjs';
import { loadStoriesUi, storedStory } from './fixtures/stories/stories-ui.mjs';
import { storiesViewerBoundary } from '../dist/main/stories-viewer-boundary.js';
import { maxStories, storyLifetimeMs } from '../dist/main/stories.js';
import { sealedLength } from '../dist/main/attachments-codec.js';
import { storyMedia } from '../dist/main/story-media.js';
import { hour, mara, maraSeed, names, now, opened, other, position, selected, tenants, tomato, v, withMedia } from './fixtures/stories/viewer-ui.mjs';
import { readAccountState } from '../dist/main/account-sync-reducers.js';

test('selected Stories row renders the second story and advances at five seconds', async () => {
  const ui = await opened();
  assert.equal(ui.by('story-viewer-name')?.textContent, 'Mara Okafor', 'selected row renders the stage content');
  assert.equal(ui.by('story-viewer-subtitle').textContent, '2 h ago · 2 of 3');
  assert.equal(ui.by('story-viewer-text').textContent, tomato);
  assert.equal(ui.by('story-viewer-progress').children.length, 3);
  await ui.runFor(4999);
  assert.equal(ui.by('story-viewer-subtitle').textContent, '2 h ago · 2 of 3');
  await ui.runFor(1);
  assert.equal(ui.by('story-viewer-subtitle').textContent, '1 h ago · 3 of 3');
  ui.key('ArrowLeft');
  await ui.idle('Left returns to the second story');
  assert.equal(ui.by('story-viewer-subtitle').textContent, '2 h ago · 2 of 3');
});

test('an overflowing progress strip follows the current segment through the 500th story', async () => {
  const seed = Array.from({ length: maxStories }, (_, i) =>
    storedStory({ authorAci: mara, timestamp: now - maxStories + i, viewed: i < maxStories - 2 }));
  const ui = await opened({ seed });
  const progress = v(ui, 'progress');
  // Simulate an overflowing scroller here. The Electron layout probe measures the real bar widths and viewport.
  Object.assign(progress, { scrollWidth: 3996, clientWidth: 376 });
  ui.key('ArrowRight');
  await ui.idle('last segment selected');
  assert.match(position(ui), /500 of 500$/);
  assert.equal(progress.children.length, maxStories);
  assert.equal(progress.children[499].scrolled, 1);
  assert.equal(progress.children[499].children[0].className, 'ds-run');
  ui.key('ArrowLeft');
  await ui.idle('preceding segment selected');
  assert.equal(progress.children[498].scrolled, 1);
});

test('a rejected local viewed write retries only while the same story is displayed', async () => {
  const seed = maraSeed();
  const ui = await opened({ seed });
  const baseline = ui.writes.length;
  let attempts = 0;
  ui.failPut((_ns, _id, value) => value?.viewed && ++attempts === 1);
  ui.key('ArrowRight');
  await ui.idle('first viewed write rejected');
  assert.equal(attempts, 1);
  assert.equal(ui.stories.stored().find((story) => story.timestamp === seed[2].timestamp).viewed, false);
  await ui.runFor(500);
  assert.equal(attempts, 2);
  assert.equal(ui.writes.length, baseline + 1);
  assert.equal(ui.writes.at(-1).value.timestamp, seed[2].timestamp);
  assert.equal(ui.writes.at(-1).value.viewed, true);

  await ui.stories.accept(mara, { timestamp: now, text: seed[2].text, attachment: null, caption: null, link: null, groupId: null }, null);
  await ui.runFor(500);
  ui.failPut((_ns, _id, value) => value?.viewed);
  ui.key('ArrowRight');
  await ui.idle('new story viewed write rejected');
  const retry = ui.timers.find((timer) => !timer.cancelled && timer.at === 1500);
  assert.ok(retry);
  ui.click(v(ui, 'close'));
  await ui.idle('close before retry');
  assert.equal(retry.cancelled, true);
  const views = ui.calls.filter(({ channel }) => channel === 'stories.view').length;
  retry.fn();
  await ui.idle('queued viewed retry after close');
  assert.equal(ui.calls.filter(({ channel }) => channel === 'stories.view').length, views);
});

test('done false retries a displayed unviewed story and stops after the write succeeds', async () => {
  let attempts = 0;
  const ui = await loadStoriesUi({ seed: maraSeed(), now, titles: names, members: () => [{ aci: mara, row: { kind: 'direct' } }],
    viewerHandlers: (stories) => {
      const service = { ...stories, markViewed: (...args) => ++attempts === 1 ? Promise.resolve(false) : stories.markViewed(...args) };
      return storiesViewerBoundary({ service: () => service, allowed: () => true }).handlers;
    } });
  await ui.link();
  ui.click(ui.by('rail-stories'));
  await ui.idle('first viewed write returned done false');
  assert.equal(v(ui, 'text').textContent, tomato);
  assert.equal(attempts, 1);
  assert.equal(ui.writes.length, 0);
  await ui.runFor(500);
  assert.equal(attempts, 2);
  assert.deepEqual(ui.writes.map(({ value }) => [value.text.body, value.viewed]), [[tomato, true]]);
  await ui.runFor(1000);
  assert.equal(attempts, 2);
});

test('backward row crossing styles only stories with a stored viewed flag', async () => {
  const seed = [...maraSeed(), storedStory({ authorAci: other, groupId: tenants, timestamp: now - 4 * hour })];
  seed[0].viewed = false;
  const ui = await opened({ seed });
  assert.match(position(ui), /1 of 3$/);
  ui.click(ui.rows('stories-new').find((row) => row.textContent.includes('Tenants Union')));
  await ui.idle('Tenants selected');
  ui.click(v(ui, 'prev'));
  await ui.idle('back across rows');
  assert.match(position(ui), /3 of 3$/);
  assert.deepEqual(Array.from(v(ui, 'progress').children, (bar) => bar.className), ['ds-watched', '', '']);
});

test('stage thirds, arrow keys and buttons cross a New-to-Viewed reorder and end with empty selection', async () => {
  const ui = await opened({ seed: [...maraSeed(), storedStory({ authorAci: other, groupId: tenants, timestamp: now - 4 * hour })] });
  ui.hit(233.3, v(ui, 'avatar')); await ui.idle('left third on the avatar');
  assert.match(position(ui), /1 of 3$/);
  ui.hit(100 + 400 / 3, v(ui, 'name')); await ui.idle('right two thirds on the author');
  assert.match(position(ui), /2 of 3$/);
  ui.key('ArrowRight'); await ui.idle('right key');
  await ui.runFor(1000);
  assert.equal(ui.rows('stories-viewed')[0].textContent.includes('Mara Okafor'), true);
  ui.click(v(ui, 'next')); await ui.idle('next row after reorder');
  assert.equal(v(ui, 'name').textContent, 'Tenants Union');
  assert.deepEqual(selected(ui).map((row) => row.getAttribute('aria-label')), ['View Tenants Union’s story, Group story · 4 h ago']);
  ui.click(v(ui, 'prev')); await ui.idle('previous row');
  assert.equal(v(ui, 'name').textContent, 'Mara Okafor');
  assert.match(position(ui), /3 of 3$/);
  ui.key('ArrowRight'); await ui.idle('cross row with key');
  ui.key('ArrowRight'); await ui.idle('last story closes only the player');
  await ui.runFor(1000);
  assert.equal(ui.body.dataset.view, 'stories');
  assert.equal(v(ui, 'player').hidden, true);
  assert.deepEqual(selected(ui), []);
  ui.key('Escape'); await ui.idle('Esc uses the Chats route');
  assert.equal(ui.body.dataset.view, 'workspace');
});

test('a list refresh held across row navigation keeps only the new row selected', async () => {
  const refreshStarted = Promise.withResolvers(), releaseRefresh = Promise.withResolvers();
  let hold = false;
  const ui = await opened({
    seed: [...maraSeed(), storedStory({ authorAci: other, groupId: tenants, timestamp: now - 4 * hour })],
    intercept: async (channel) => {
      if (hold && channel === 'stories.list') {
        refreshStarted.resolve();
        await releaseRefresh.promise;
      }
    },
  });
  ui.key('ArrowRight');
  await ui.idle('Mara’s last story is marked viewed');
  hold = true;
  const polling = ui.runFor(1000);
  try {
    await within(refreshStarted.promise, 'New-to-Viewed refresh started');
    ui.key('ArrowRight');
    assert.deepEqual(selected(ui).map((row) => row.dataset.ref), [ui.rows('stories-new')[1].dataset.ref]);
  } finally {
    releaseRefresh.resolve();
    await polling;
  }
  assert.equal(v(ui, 'name').textContent, 'Tenants Union');
  assert.match(position(ui), /1 of 1$/);
  assert.equal(ui.rows('stories-viewed').some((row) => row.textContent.includes('Mara Okafor')), true);
  assert.deepEqual(selected(ui).map((row) => row.getAttribute('aria-label')), ['View Tenants Union’s story, Group story · 4 h ago']);
  ui.key('Escape');
  await ui.idle('Esc after the held refresh');
  assert.equal(ui.body.dataset.view, 'workspace');
  assert.equal(v(ui, 'player').hidden, true);
});

test('an expired row loses its traversal position before the same row ref returns', async () => {
  const expiring = storedStory({ authorAci: mara, timestamp: now - storyLifetimeMs + 1 });
  const group = storedStory({ authorAci: other, groupId: tenants, timestamp: now - hour, viewed: true });
  const ui = await opened({ seed: [expiring, group] });
  const oldRef = selected(ui)[0].dataset.ref;
  await ui.runFor(1000);
  assert.equal(ui.rows('stories-viewed').some((row) => row.dataset.ref === oldRef), true);
  ui.key('ArrowRight');
  await ui.idle('traverse from a moved row to Tenants');
  assert.equal(v(ui, 'name').textContent, 'Tenants Union');

  await ui.advance(1);
  await ui.runFor(1000);
  assert.equal(ui.rows('stories-viewed').some((row) => row.dataset.ref === oldRef), false);
  assert.equal(await ui.stories.accept(mara, { timestamp: now, text: expiring.text,
    attachment: null, caption: null, link: null, groupId: null }, null), null);
  assert.equal(await ui.stories.markViewed(mara, now), true);
  await ui.runFor(1000);
  assert.equal(ui.rows('stories-viewed')[0].dataset.ref, oldRef);
  ui.key('ArrowLeft');
  await ui.idle('return to the replacement row in displayed order');
  assert.equal(v(ui, 'name').textContent, 'Mara Okafor');
});

test('Space after keyboard entry pauses playback, resumes from the list, and Close cancels the deadline', async () => {
  const ui = await opened();
  assert.equal(ui.document.activeElement, ui.by('rail-stories'));
  await ui.runFor(2000);
  assert.equal(ui.key(' ', ui.document.activeElement).defaultPrevented, true, 'Space pauses from the rail');
  assert.equal(v(ui, 'stage').dataset.paused, 'true');
  assert.equal(v(ui, 'pause').getAttribute('aria-label'), 'Resume');
  assert.equal(v(ui, 'pause').getAttribute('title'), 'Resume (Space)');
  await ui.runFor(5000);
  assert.match(position(ui), /2 of 3$/);
  const refreshed = selected(ui)[0];
  refreshed.focus();
  assert.equal(ui.key(' ', refreshed).defaultPrevented, true);
  assert.equal(v(ui, 'stage').dataset.paused, 'false');
  assert.equal(v(ui, 'pause').getAttribute('aria-label'), 'Pause');
  assert.equal(v(ui, 'pause').getAttribute('title'), 'Pause (Space)');
  assert.equal(ui.key(' ', v(ui, 'link')).defaultPrevented, false);
  await ui.runFor(2999);
  assert.match(position(ui), /2 of 3$/);
  await ui.runFor(1);
  assert.match(position(ui), /3 of 3$/);
  const queued = ui.timers.find((timer) => !timer.cancelled && timer.at === 15_000);
  assert.ok(queued, 'the third story armed a deadline');
  ui.click(v(ui, 'close')); await ui.idle('explicit close');
  const views = ui.calls.filter(({ channel }) => channel === 'stories.view').length;
  queued.fn();
  await ui.idle('stale deadline');
  assert.equal(ui.body.dataset.view, 'workspace');
  assert.equal(ui.calls.filter(({ channel }) => channel === 'stories.view').length, views);
});

test('a selected row adds live progress bars and a newly arrived row follows displayed order', async () => {
  const ui = await opened();
  const add = async (aci, timestamp) => assert.equal(await ui.stories.accept(aci, {
    timestamp, text: { body: 'New story', background: '#3E6B14', font: 'display' },
    attachment: null, caption: null, link: null, groupId: null,
  }, null), null);
  await add(mara, now - 1000);
  await add(other, now);
  await ui.runFor(1000);
  assert.match(position(ui), /2 of 4$/);
  assert.equal(v(ui, 'progress').children.length, 4);
  assert.equal(v(ui, 'stage').style['--ds-offset'], '-1000ms', 'the refresh preserves progress');
  ui.key('ArrowLeft'); await ui.idle('oldest Mara story');
  ui.click(v(ui, 'prev')); await ui.idle('previous displayed row');
  assert.equal(selected(ui)[0], ui.rows('stories-new')[0]);
  assert.match(position(ui), /1 of 1$/);
  ui.key('ArrowRight'); await ui.idle('next displayed row');
  assert.equal(v(ui, 'name').textContent, 'Mara Okafor');
  for (let i = 0; i < 3; i++) { ui.click(v(ui, 'next')); await ui.idle('next Mara story'); }
  assert.match(position(ui), /4 of 4$/);
});

test('a refreshed row updates the paused stage name and initials without restarting playback', async () => {
  const titles = { direct: new Map(names.direct), groups: new Map(names.groups) };
  const ui = await opened({ titles });
  await ui.runFor(600);
  ui.key(' ');
  const fill = v(ui, 'progress').children[1].children[0];
  assert.equal(v(ui, 'avatar').textContent, 'MO');
  titles.direct.set(mara, 'Élodie Park');
  await ui.runFor(1000);
  assert.match(selected(ui)[0].getAttribute('aria-label'), /Élodie Park/);
  assert.equal(v(ui, 'name').textContent, 'Élodie Park');
  assert.equal(v(ui, 'avatar').textContent, 'ÉP');
  assert.equal(v(ui, 'progress').children[1].children[0], fill);
  assert.equal(v(ui, 'stage').dataset.paused, 'true');
  ui.key(' ');
  await ui.runFor(4399);
  assert.match(position(ui), /2 of 3$/);
  await ui.runFor(1);
  assert.match(position(ui), /3 of 3$/);
});

test('auto-advance preserves focused viewer controls and Space keeps native button activation', async () => {
  const ui = await opened({ seed: [...maraSeed(), storedStory({ authorAci: other, groupId: tenants, timestamp: now - 4 * hour })] });
  v(ui, 'more').focus();
  await ui.runFor(5000);
  assert.match(position(ui), /3 of 3$/);
  assert.equal(ui.document.activeElement, v(ui, 'more'));
  assert.equal(ui.key(' ', v(ui, 'close')).defaultPrevented, false);
  assert.equal(v(ui, 'stage').dataset.paused, 'false');
  v(ui, 'pause').focus();
  await ui.runFor(5000);
  assert.equal(v(ui, 'name').textContent, 'Tenants Union');
  assert.equal(ui.document.activeElement, v(ui, 'pause'));
});

test('Space on an unselected story row allows the focused button to open its story', async () => {
  const ui = await opened({ seed: [...maraSeed(), storedStory({ authorAci: other, groupId: tenants, timestamp: now - 4 * hour })] });
  const row = ui.rows('stories-new')[1];
  row.focus();
  assert.equal(ui.key(' ', row).defaultPrevented, false);
  assert.equal(v(ui, 'stage').dataset.paused, 'false');
  ui.click(row); // Chromium activates a focused button on Space keyup.
  await ui.idle('focused story row opened');
  assert.equal(v(ui, 'name').textContent, 'Tenants Union');
  assert.match(position(ui), /1 of 1$/);
});

test('reduced motion keeps the story for ten seconds and preserves manual navigation', async () => {
  const ui = await opened({ reduced: true });
  await ui.runFor(10_000);
  assert.match(position(ui), /2 of 3$/);
  ui.key('ArrowLeft'); await ui.idle('manual navigation');
  assert.match(position(ui), /1 of 3$/);
});

for (const kind of ['text', 'photo']) test(`restoring normal motion synchronizes the ${kind} fill and deadline`, async () => {
  const ui = await opened(kind === 'text' ? {} : { seed: withMedia('image/png'),
    ports: { media: async () => ({ state: 'photo', pixels: { width: 1, height: 1, rgba: new Uint8Array(4) } }) } });
  const stage = v(ui, 'stage');
  await ui.runFor(1200);
  ui.setReducedMotion(true);
  await ui.runFor(800);
  ui.key(' ');
  await ui.runFor(5000);
  assert.match(position(ui), /2 of 3$/);
  ui.setReducedMotion(false);
  assert.equal(stage.dataset.paused, 'true');
  assert.equal(stage.style['--ds-offset'], '-2000ms');
  ui.key(' ');
  await ui.runFor(500);
  ui.setReducedMotion(true);
  await ui.runFor(250);
  ui.setReducedMotion(false);
  assert.equal(stage.style['--ds-offset'], '-2750ms');
  await ui.runFor(2249);
  assert.match(position(ui), /2 of 3$/);
  await ui.runFor(1);
  assert.match(position(ui), /3 of 3$/);
});

test('a decoded photo is marked on display and remains visible for five seconds', async () => {
  const started = Promise.withResolvers(), decoded = Promise.withResolvers();
  const seed = withMedia('image/png');
  seed[0].viewed = false;
  const ui = await opened({ seed, ports: { media: async () => {
    started.resolve();
    return decoded.promise;
  } } });
  await ui.runFor(4900);
  ui.key('ArrowRight');
  const photoWrites = () => ui.writes.filter(({ value }) => value?.timestamp === seed[1].timestamp && value.viewed);
  try {
    await within(started.promise, 'waiting for the selected photo to decode');
    await ui.runFor(50);
    assert.equal(v(ui, 'canvas').hidden, true);
    assert.equal(photoWrites().length, 0);
  } finally {
    decoded.resolve({ state: 'photo', pixels: { width: 2, height: 1, rgba: new Uint8Array(8).fill(42) } });
    await ui.idle('decoded photo is displayed');
  }
  assert.equal(v(ui, 'canvas').hidden, false);
  assert.equal(v(ui, 'stage').getAttribute('aria-label'), 'Photo A caption');
  assert.equal(photoWrites().length, 1);
  await ui.runFor(4999);
  assert.match(position(ui), /2 of 3$/);
  assert.equal(v(ui, 'canvas').hidden, false);
  await ui.runFor(1);
  assert.match(position(ui), /3 of 3$/);
  assert.equal(v(ui, 'canvas').hidden, true);
  assert.equal(photoWrites().length, 1);
});

test('a photo reply arriving after navigation or close cannot paint or mark the abandoned story', async (t) => {
  for (const exit of ['next story', 'close']) {
    await t.test(exit, async () => {
      const mediaStarted = Promise.withResolvers(), releaseMedia = Promise.withResolvers();
      const seed = withMedia('image/png');
      seed[0].viewed = false;
      const rgba = new Uint8Array(8).fill(42);
      const ui = await opened({ seed, ports: { media: async (_pointer, signal) => {
        mediaStarted.resolve(signal);
        await releaseMedia.promise;
        return { state: 'photo', pixels: { width: 2, height: 1, rgba } };
      } } });
      ui.key('ArrowRight');
      try {
        const signal = await within(mediaStarted.promise, 'photo decode is in flight');
        assert.equal(v(ui, 'loading').hidden, false);
        assert.equal(v(ui, 'loading').getAttribute('role'), 'status');
        assert.equal(v(ui, 'loading').textContent, 'Loading story…');
        const cancelled = new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        if (exit === 'close') ui.click(v(ui, 'close'));
        else ui.key('ArrowRight');
        await within(cancelled, 'photo decode was cancelled');
      } finally {
        releaseMedia.resolve();
        await ui.idle('late photo result settled');
      }
      assert.deepEqual([...rgba], Array(8).fill(0));
      assert.deepEqual(v(ui, 'canvas').frames, []);
      assert.equal(v(ui, 'loading').hidden, true);
      assert.equal(ui.calls.some(({ channel, payload }) => channel === 'stories.view' && payload.index === 1), false);
      if (exit === 'close') assert.equal(ui.body.dataset.view, 'workspace');
      else assert.match(position(ui), /3 of 3$/);
    });
  }
});

test('the digest failure response shows the exact copy for five seconds without marking the failure', async () => {
  const seed = withMedia('image/png'), file = seed[1].attachment;
  const url = 'https://example.org/signed-story-photo';
  const ciphertext = Buffer.alloc(sealedLength(file.size), 0x41);
  const calls = [];
  const media = storyMedia({
    auth: () => ({ aci: mara, deviceId: 2, authPassword: 'fixture' }),
    routes: { downloadUrl: async (_auth, id) => { calls.push(['download', id]); return url; } },
    transfer: { get: async (target, limit) => { calls.push(['get', target, limit]); return ciphertext; } },
    open: function* () { calls.push(['open']); },
    decoder: { view: async () => { calls.push(['decode']); return { ok: false }; } },
  });
  const ui = await opened({ seed, ports: { media } });
  assert.deepEqual(calls, [['download', file.attachmentId], ['get', url, sealedLength(file.size)]]);
  assert.ok(ciphertext.every((byte) => byte === 0));
  assert.deepEqual(v(ui, 'canvas').frames, []);
  assert.equal(v(ui, 'error').textContent, "Couldn't load this story");
  assert.equal(v(ui, 'error').hidden, false);
  assert.equal(v(ui, 'canvas').hidden, true);
  assert.equal(v(ui, 'stage').getAttribute('aria-label'), 'Photo A caption');
  assert.equal(ui.writes.length, 0);
  await ui.runFor(4999);
  assert.match(position(ui), /2 of 3$/);
  await ui.runFor(1);
  assert.match(position(ui), /3 of 3$/);
});

test('failed and expired video starts show the failure card for five seconds', async (t) => {
  for (const alive of [true, false]) {
    await t.test(alive ? 'initial decode failed' : 'host lease expired', async () => {
      let stops = 0;
      const ui = await opened({ seed: withMedia('video/mp4', 7300), ports: {
        media: async () => ({ state: 'video', output: {
          frame: async () => null, keepAlive: () => alive, stop: () => { stops++; },
        } }),
      } });
      assert.equal(v(ui, 'loading').hidden, false);
      assert.equal(v(ui, 'error').hidden, true);
      await ui.runFor(100);
      assert.equal(stops, 1);
      assert.equal(v(ui, 'loading').hidden, true);
      assert.equal(v(ui, 'error').hidden, false);
      assert.equal(v(ui, 'error').textContent, "Couldn't load this story");
      assert.equal(v(ui, 'canvas').hidden, true);
      assert.equal(ui.writes.length, 0);
      await ui.runFor(4999);
      assert.match(position(ui), /2 of 3$/);
      assert.equal(selected(ui).length, 1);
      await ui.runFor(1);
      assert.match(position(ui), /3 of 3$/);
    });
  }
});

test('link and More options do not step the stage and Go to chat activates the existing chat row', async () => {
  const seed = maraSeed(), chatRef = 'b'.repeat(32), links = [];
  seed[1].link = 'https://example.org/garden';
  const ui = await opened({ seed, ports: {
    members: () => [{ row: { kind: 'direct', ref: chatRef }, aci: mara }],
    openLink: async (url) => { links.push(url); return true; },
  } });
  const rows = ui.by('chat-rows');
  let refreshes = 0;
  rows.addEventListener('msgr:chats-refresh', () => { refreshes++; });
  ui.click(v(ui, 'link')); await ui.idle('external link');
  assert.deepEqual(links, [seed[1].link]);
  ui.click(v(ui, 'more'));
  assert.equal(ui.document.activeElement, v(ui, 'chat'));
  ui.key('Escape', v(ui, 'chat'));
  assert.equal(ui.document.activeElement, v(ui, 'more'));
  assert.match(position(ui), /2 of 3$/);
  ui.click(v(ui, 'more'));
  ui.click(v(ui, 'chat')); await ui.idle('Go to chat');
  assert.equal(ui.body.dataset.view, 'workspace');
  assert.equal(refreshes, 1);
  const chat = ui.addChat(chatRef, 'Mara Okafor');
  rows.dispatchEvent({ type: 'msgr:chats', detail: { linked: true, asked: 1 } });
  assert.equal(chat.getAttribute('aria-selected'), 'true');
  assert.equal(ui.document.activeElement, chat);
});

test('video uses the document duration, paints bounded pixels and sends pause and mute to the host only on video', async () => {
  const controls = [];
  const ui = await opened({ seed: withMedia('video/mp4', 7300), ports: {
    media: async () => ({ state: 'video', output: { frame: async (control) => {
      controls.push(control);
      return { width: 2, height: 1, rgba: new Uint8Array(8).fill(42), duration: 5000, position: 100 };
    }, keepAlive: () => true, stop() {} } }),
  } });
  await ui.runFor(100);
  assert.equal(v(ui, 'loading').hidden, true);
  assert.equal(v(ui, 'stage').getAttribute('aria-label'), 'Video A caption');
  assert.equal(v(ui, 'progress').getAttribute('aria-hidden'), 'true');
  assert.equal(v(ui, 'stage').style['--ds-duration'], '7300ms');
  assert.equal(v(ui, 'stage').style['--ds-offset'], '-100ms', 'the playing fill starts at the host position');
  assert.deepEqual(v(ui, 'canvas').frames[0], { width: 2, height: 1, data: Array(8).fill(42) });
  ui.key('m'); await ui.idle('host unmuted');
  ui.key(' '); await ui.idle('host paused');
  assert.deepEqual(controls, [{ muted: true, paused: true }, { muted: true, paused: false }, { muted: false, paused: false }, { muted: false, paused: true }]);
  const painted = v(ui, 'canvas').frames.length;
  const polls = ui.calls.filter(({ channel }) => channel === 'stories.media').length;
  await ui.runFor(1000);
  assert.ok(ui.calls.filter(({ channel }) => channel === 'stories.media').length >= polls + 4);
  assert.equal(controls.length, 4, 'unchanged pause renewals request no host frames');
  assert.equal(v(ui, 'canvas').frames.length, painted);
  ui.key('ArrowRight'); await ui.idle('text story');
  ui.key('m'); await ui.idle('mute on text');
  assert.equal(controls.length, 4);
});

test('a block clears already displayed text and invalidates its timer', async () => {
  const ui = await opened();
  assert.equal(v(ui, 'text').textContent, tomato);
  const state = readAccountState(ui.store);
  await ui.store.put('profile', 'account-state', { ...state, versions: { ...state.versions, [`block:${mara}`]: [now, '1'] } });
  ui.viewer.revalidate();
  await ui.idle('blocked story cleared');
  assert.equal(v(ui, 'player').hidden, true);
  assert.equal(v(ui, 'text').textContent, '');
  assert.equal(v(ui, 'stage').getAttribute('aria-label'), 'Story');
  const writes = ui.writes.length;
  await ui.runFor(5000);
  assert.equal(ui.writes.length, writes);
});

test('held-frame retains the final video pixels until the declared duration elapses', async () => {
  const ui = await opened({ seed: withMedia('video/mp4', 5000), ports: {
    media: async () => ({ state: 'video', output: { frame: async () => ({
      width: 2, height: 1, rgba: new Uint8Array(8).fill(42), duration: 1500, position: 1500,
    }), keepAlive: () => true, stop() {} } }),
  } });
  await ui.runFor(100);
  const canvas = v(ui, 'canvas');
  const expected = [{ width: 2, height: 1, data: Array(8).fill(42) }];
  assert.deepEqual(canvas.frames, expected);
  await ui.runFor(3499);
  assert.equal(canvas.hidden, false);
  assert.deepEqual(canvas.frames, expected);
  assert.match(position(ui), /2 of 3$/);
  await ui.runFor(1);
  assert.match(position(ui), /3 of 3$/);
});

for (const decodedDuration of [1500, 5000]) test(`reduced motion retains the final frame without a host or media polls (decoded ${decodedDuration} ms)`, async () => {
  let stops = 0, starts = 0;
  const ui = await opened({ reduced: true, seed: withMedia('video/mp4', 5000), ports: {
    media: async () => {
      starts++;
      return { state: 'video', output: { keepAlive: () => true, stop: () => { stops++; },
        frame: async () => ({ width: 1, height: 1, rgba: Uint8Array.of(1, 2, 3, 4), duration: decodedDuration, position: decodedDuration }),
      } };
    },
  } });
  await ui.runFor(5100);
  assert.equal(stops, 1);
  const polls = () => ui.calls.filter(({ channel }) => channel === 'stories.media').length;
  const completed = polls();
  ui.key('m'); ui.key(' '); ui.key(' ');
  await ui.runFor(10_000);
  assert.equal(polls(), completed);
  assert.equal(starts, 1);
  assert.equal(v(ui, 'canvas').hidden, false);
  assert.deepEqual(v(ui, 'canvas').frames, [{ width: 1, height: 1, data: [1, 2, 3, 4] }]);
  assert.match(position(ui), /2 of 3$/);
  ui.key('ArrowRight'); await ui.idle('manual navigation from completed video');
  assert.match(position(ui), /3 of 3$/);
  assert.equal(stops, 1);
});

test('muting during the final frame request keeps its host position and declared advance deadline', async () => {
  const finalRequested = Promise.withResolvers(), releaseFinal = Promise.withResolvers();
  const positions = [0, 100, 1500];
  const ui = await opened({ seed: withMedia('video/mp4', 5000), ports: {
    media: async () => ({ state: 'video', output: { keepAlive: () => true, stop() {}, frame: async () => {
      const position = positions.shift();
      if (position === 1500) {
        finalRequested.resolve();
        await releaseFinal.promise;
      }
      return { width: 1, height: 1, rgba: new Uint8Array(4), duration: 1500, position };
    } } }),
  } });
  await ui.runFor(100);
  assert.equal(v(ui, 'stage').style['--ds-offset'], '-100ms');
  const pending = ui.runFor(100);
  try {
    await within(finalRequested.promise, 'final video frame in flight');
    ui.key('m');
  } finally {
    releaseFinal.resolve();
    await pending;
  }
  assert.equal(ui.calls.filter(({ channel }) => channel === 'stories.media').at(-1).payload.muted, false);
  assert.equal(v(ui, 'stage').style['--ds-offset'], '-1500ms');
  await ui.runFor(3499);
  assert.equal(v(ui, 'canvas').frames.length, 2);
  assert.match(position(ui), /2 of 3$/);
  await ui.runFor(1);
  assert.match(position(ui), /3 of 3$/);
});

test('Space keeps video progress frozen when a pending final frame arrives', async () => {
  const finalRequested = Promise.withResolvers(), releaseFinal = Promise.withResolvers();
  const positions = [0, 100, 1500];
  const ui = await opened({ seed: withMedia('video/mp4', 5000), ports: {
    media: async () => ({ state: 'video', output: { keepAlive: () => true, stop() {}, frame: async () => {
      const position = positions.shift();
      if (position === 1500) {
        finalRequested.resolve();
        await releaseFinal.promise;
      }
      return { width: 1, height: 1, rgba: new Uint8Array(4), duration: 1500, position };
    } } }),
  } });
  const stage = v(ui, 'stage');
  await ui.runFor(100);
  assert.equal(stage.style['--ds-offset'], '-100ms');
  const pending = ui.runFor(100);
  try {
    await within(finalRequested.promise, 'final video frame in flight');
    ui.key(' ');
  } finally {
    releaseFinal.resolve();
    await pending;
  }
  assert.equal(ui.calls.filter(({ channel }) => channel === 'stories.media').at(-1).payload.paused, true);
  assert.equal(stage.style['--ds-offset'], '-100ms');
  await ui.runFor(5000);
  assert.equal(stage.style['--ds-offset'], '-100ms');
  assert.match(position(ui), /2 of 3$/);
  ui.key(' '); await ui.idle('host resumed');
  assert.equal(stage.style['--ds-offset'], '-1500ms');
  await ui.runFor(3499);
  assert.match(position(ui), /2 of 3$/);
  await ui.runFor(1);
  assert.match(position(ui), /3 of 3$/);
});

test('a rapid pause and resume rejects timing from a request already in flight', async () => {
  const stale = Promise.withResolvers(), releaseStale = Promise.withResolvers();
  const fresh = Promise.withResolvers(), releaseFresh = Promise.withResolvers();
  const positions = [0, 100, 900, 1200];
  const ui = await opened({ seed: withMedia('video/mp4', 5000), ports: {
    media: async () => ({ state: 'video', output: { keepAlive: () => true, stop() {}, frame: async () => {
      const position = positions.shift();
      if (position === 900) { stale.resolve(); await releaseStale.promise; }
      if (position === 1200) { fresh.resolve(); await releaseFresh.promise; }
      return { width: 1, height: 1, rgba: new Uint8Array(4), duration: 5000, position };
    } } }),
  } });
  const stage = v(ui, 'stage');
  await ui.runFor(100);
  assert.equal(stage.style['--ds-offset'], '-100ms');
  const pending = ui.runFor(100);
  try {
    await within(stale.promise, 'pre-pause sample in flight');
    ui.key(' '); ui.key(' ');
    releaseStale.resolve();
    await within(fresh.promise, 'fresh playing sample in flight');
    assert.equal(stage.style['--ds-offset'], '-100ms');
  } finally {
    releaseStale.resolve();
    releaseFresh.resolve();
    await pending;
  }
  assert.equal(stage.style['--ds-offset'], '-1200ms');
});

test('video fill and deadline use successive host positions rather than time since first paint', async () => {
  const positions = [0, 1000, 4950];
  const ui = await opened({ seed: withMedia('video/mp4', 5000), ports: {
    media: async () => ({ state: 'video', output: { frame: async () => ({
      width: 2, height: 1, rgba: new Uint8Array(8), duration: 5000, position: positions.shift(),
    }), keepAlive: () => true, stop() {} } }),
  } });
  await ui.runFor(100);
  assert.equal(v(ui, 'stage').style['--ds-offset'], '-1000ms');
  await ui.runFor(100);
  assert.equal(v(ui, 'stage').style['--ds-offset'], '-4950ms');
  await ui.runFor(49);
  assert.match(position(ui), /2 of 3$/);
  await ui.runFor(1);
  assert.match(position(ui), /3 of 3$/);
});

test('photo mute is inert and a protection transition clears displayed pixels between polls', async () => {
  let reveals = true;
  const ui = await opened({ seed: withMedia('image/png'), ports: {
    allowed: () => reveals, media: async () => ({ state: 'photo', pixels: { width: 2, height: 1, rgba: new Uint8Array(8).fill(42) } }),
  } });
  const canvas = v(ui, 'canvas');
  assert.equal(canvas.hidden, false);
  const before = ui.calls.length;
  ui.key('m'); ui.click(v(ui, 'mute')); await ui.idle('mute on photo is inert');
  assert.equal(ui.calls.length, before);
  reveals = false;
  ui.viewer.protect();
  reveals = true;
  assert.equal(canvas.hidden, true);
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
  await ui.idle('protection close settles');
  assert.deepEqual(selected(ui), []);
  assert.equal(ui.calls.filter(({ channel }) => channel === 'stories.media').length, 1);
});
