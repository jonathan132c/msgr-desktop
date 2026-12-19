// MSGR-11.279-DESKTOP (review nits of MSGR-23.21; tests named MSGR-11.279 N1 .. N7): N2 (Discard / a newer pick / unlink zero the poster's held
// upload), N3 (a video pick holds ONE buffer), N4 (a pinned story pick holds none of the chat's two staged slots), N6 (the tabs' panel) and N7
// (the audience a tab change parked) are behavior; N1 (video metadata), N5 (pick feedback) and the whole read of N3 are DECLINED, pinned by their
// source comment and a control that nothing silently changed. Production paths: the dispatcher over story-media-pick.ts, stories-post.ts and
// attachments.ts behind fixtures/stories/{pick,post}-harness.mjs (real file system, encrypted store, worker code, libsignal peers; FAKES only at the
// OS dialog, the playback host and the relay edge), and the production story-compose.js over the shipped index.html (fixtures/stories/story-compose-ui.mjs).
// Every wait is a named, bounded signal (within / idle), never a sleep. Layout is not measured here: N6 / N7 are attribute and selection presence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { attachmentsFixture, plaintextOf } from './fixtures/attachments/harness.mjs';
import { jpegFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { pickHarness } from './fixtures/stories/pick-harness.mjs';
import { mediaPost, erin } from './fixtures/stories/post-harness.mjs';
import { loadComposeUi } from './fixtures/stories/story-compose-ui.mjs';
import { fakeVideoHost } from './fixtures/stories/video-host.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const zero = (bytes) => [...bytes].every((b) => b === 0);

// ---- N2: a released pick's upload is zeroed in the poster ----
/** A pick the relay refuses to deliver: the post fails, the poster keeps its upload (mediaPending) and the pick stays held. */
const failedPost = async (m, name = 'first.jpg') => {
  const picked = await m.pick.pick('photo', jpegFixture({ metadata: true }), name);
  assert.equal(picked.state, 'picked');
  m.refuse.set(erin, 503);
  assert.equal((await m.post({ ref: picked.ref })).state, 'failed', 'the failure boundary is the relay refusing Erin, not an upload or a deadline');
  m.refuse.delete(erin);
  return picked.ref;
};
/** A no-op that waits its turn on the poster's serial chain (an over-long caption is refused first, whatever the ref): everything queued before it has run. */
const settle = (m) => within(m.poster.postMedia({ ref: '0'.repeat(32), audience: 'my-story', caption: 'x'.repeat(201) }), 'the poster chain settled');
const live = (upload) => !zero(upload.sealed) && !zero(upload.file.key);

test('MSGR-11.279 N2: Discard after a failed post zeroes the retained ciphertext and file key, and the old ref can no longer be posted', async () => {
  const m = await mediaPost();
  try {
    const ref = await failedPost(m);
    assert.equal(m.uploads.length, 1);
    const [held] = m.uploads;
    assert.equal(live(held), true, 'control: the poster holds the ciphertext and the file key after the failure');
    await settle(m);
    await m.poster.forgetMedia?.('1'.repeat(32));
    assert.equal(live(held), true, 'control: releasing some other ref changes nothing');
    assert.deepEqual(await m.pick.drop(ref), { schemaVersion: 1, done: true });
    await settle(m);
    assert.equal(zero(held.sealed), true, 'the ciphertext is zeroed');
    assert.equal(zero(held.file.key), true, 'the file key is zeroed');
    assert.deepEqual(m.pick.staged.released, [ref], 'the pick told the poster about exactly this ref');
    assert.equal((await m.post({ ref })).state, 'refused', 'the old ref is not posted again');
    assert.equal(m.uploads.length, 1, 'and nothing was uploaded again');
  } finally { await m.cleanup(); }
});

test('MSGR-11.279 N2: a newer pick replacing the old one, and clear() on unlink, zero it too', async () => {
  const newer = await mediaPost();
  try {
    await failedPost(newer);
    const [held] = newer.uploads;
    assert.equal(live(held), true);
    assert.equal((await newer.pick.pick('photo', jpegFixture({ metadata: true }), 'second.jpg')).state, 'picked');
    await settle(newer);
    assert.equal(zero(held.sealed) && zero(held.file.key), true, 'the replaced pick\'s upload is zeroed');
  } finally { await newer.cleanup(); }
  const unlinked = await mediaPost();
  try {
    await failedPost(unlinked);
    const [held] = unlinked.uploads;
    assert.equal(live(held), true);
    unlinked.pick.service.clear();
    await settle(unlinked);
    assert.equal(zero(held.sealed) && zero(held.file.key), true, 'clear() (unlink / store change) zeroes it');
  } finally { await unlinked.cleanup(); }
});

test('MSGR-11.279 N2: a landed post still answers posted (the no-op release behind it never deadlocks the chain) and its upload is zeroed', async () => {
  const m = await mediaPost();
  try {
    const picked = await m.pick.pick('photo', jpegFixture({ metadata: true }), 'landed.jpg');
    assert.deepEqual(await within(m.post({ ref: picked.ref }), 'the post landed', 30_000), { schemaVersion: 1, state: 'posted', note: '' });
    await settle(m);
    assert.equal(m.uploads.length, 1);
    assert.equal(zero(m.uploads[0].sealed), true);
    assert.deepEqual(m.pick.staged.released, [picked.ref], 'the poster\'s own release went through forget(), once');
    // The pick is spent and the poster is idle: a fresh pick posts and settles as before.
    const next = await m.pick.pick('photo', jpegFixture({ metadata: true }), 'next.jpg');
    assert.equal((await within(m.post({ ref: next.ref }), 'the next post landed', 30_000)).state, 'posted');
  } finally { await m.cleanup(); }
});

test('MSGR-11.279 N2: main.ts wires the REQUIRED released port to the poster\'s forgetMedia inside the createStoryPick call', async () => {
  const line = (await read('src/main/main.ts')).split('\n').find((l) => l.includes('createStoryPick({'));
  assert.ok(line, 'main.ts composes the story pick');
  assert.ok(line.includes('released: (ref) => { void storyPoster.forgetMedia(ref); }'), 'bound to storyPoster.forgetMedia, never awaited (it queues behind a running post)');
  assert.match(await read('src/main/story-media-pick.ts'), /^\s*released\(ref: string\): void;$/m, 'REQUIRED in StoryPickPorts: not optional');
});

// ---- N3: one 100 MiB buffer, not two (the whole read is declined) ----
test('MSGR-11.279 N3: load() posts an exact allocation as it is, leaving the zeroing to its caller; a view onto a larger buffer is still copied and the copy zeroed', async () => {
  const exact = fakeVideoHost();
  const plain = new Uint8Array(64).fill(7);
  assert.equal((await exact.video.load('exact', plain)).state, 'ready');
  assert.equal(exact.commands.at(-1).value.bytes, plain, 'the very buffer the caller passed is what the host was handed: no second copy');
  assert.equal(zero(plain), false, 'load() does not zero what it did not copy (the caller does)');
  const pooled = fakeVideoHost();
  const backing = new ArrayBuffer(128), view = new Uint8Array(backing, 16, 64).fill(9);
  assert.equal((await pooled.video.load('view', view)).state, 'ready');
  const posted = pooled.commands.at(-1).value.bytes;
  assert.notEqual(posted, view, 'a view is copied');
  assert.equal(posted.byteOffset === 0 && posted.byteLength === posted.buffer.byteLength, true, 'into an exact allocation, so no unrelated pooled byte is cloned into the host');
  assert.equal(pooled.commands.at(-1).bytes.every((b) => b === 9), true, 'the host got the view\'s bytes');
  assert.equal(zero(posted), true, 'the copy was zeroed');
  assert.equal(view.every((b) => b === 9), true, 'the caller\'s view is intact');
});

test('MSGR-11.279 N3: a video pick hands the probe host the ONE buffer it read, zeroed when the pick returns; the whole read is declined in its source', async () => {
  const a = await attachmentsFixture(), host = fakeVideoHost(), seen = [], real = host.video;
  host.video = { ...real, load: (ref, plain) => { seen.push(plain); return real.load(ref, plain); } };
  const p = pickHarness(a, { host });
  try {
    const original = plaintextOf(4096);
    assert.equal((await p.pick('video', original)).state, 'picked');
    assert.equal(seen.length, 1, 'one probe');
    assert.equal(host.commands.at(-1).value.bytes, seen[0], 'the host was handed the pick\'s own buffer, not a second copy of up to 100 MiB');
    assert.equal(seen[0].length, original.length);
    assert.equal(host.commands.at(-1).bytes.equals(original), true, 'carrying the file\'s bytes');
    assert.equal(zero(seen[0]), true, 'zeroed by the pick\'s finally');
    assert.equal(Buffer.concat(p.staged.appended).equals(original), true, 'control: what was staged is the file as picked');
  } finally { await a.cleanup(); }
  const source = await read('src/main/story-media-pick.ts');
  const marker = source.indexOf('MSGR-11.279-DESKTOP nit 3 (whole read) DECLINED'), fn = source.indexOf('async function readWhole');
  assert.ok(marker > 0 && fn > marker, 'the decline is written above readWhole');
  assert.equal(source.slice(marker, fn).includes('function'), false, 'and belongs to it: no other declaration between');
  assert.match(source.slice(marker, fn), /moov/); assert.match(source.slice(marker, fn), /TOCTOU/);
});

// ---- N4: a pinned story pick holds none of the chat's two staged slots ----
test('MSGR-11.279 N4: with a story pick pinned, two chat attachments are still staged and the FIRST is not evicted; the pin survives', async () => {
  const a = await attachmentsFixture(), p = pickHarness(a);
  const begin = async (n) => { const r = await a.call('attachments.begin', { name: `chat-${n}.bin`, type: 'application/octet-stream', size: 64 }); assert.equal(r.state, 'open'); return r.ref; };
  const append = (ref) => a.call('attachments.append', { ref, bytes: Buffer.alloc(1).toString('base64') });
  try {
    const picked = await p.pick('video', plaintextOf(2048));
    assert.equal(picked.state, 'picked');
    const first = await begin(1), second = await begin(2);
    assert.deepEqual(await append(first), { schemaVersion: 1, ok: true }, 'the first chat attachment is still staged');
    assert.deepEqual(await append(second), { schemaVersion: 1, ok: true });
    assert.equal(a.attachments.pinStory(picked.ref), true, 'the pinned pick survived both begins');
    // Control: maxStaged is unchanged. A third chat begin evicts the oldest unheld CHAT slot, never the pin.
    const third = await begin(3);
    await assert.rejects(append(first), 'the oldest chat slot went');
    assert.deepEqual(await append(third), { schemaVersion: 1, ok: true }); assert.deepEqual(await append(second), { schemaVersion: 1, ok: true });
    assert.equal(p.service.owns(picked.ref), true);
    // Dropped: the capacity is two chat slots again and the pick's slot is gone.
    assert.deepEqual(await p.drop(picked.ref), { schemaVersion: 1, done: true });
    assert.equal(a.attachments.pinStory(picked.ref), false, 'the dropped slot is gone');
    const fourth = await begin(4);
    await assert.rejects(append(second), 'two chat slots only: the oldest went');
    assert.deepEqual(await append(third), { schemaVersion: 1, ok: true }); assert.deepEqual(await append(fourth), { schemaVersion: 1, ok: true });
  } finally { await a.cleanup(); }
  const plain = await attachmentsFixture();
  try {
    const begin = async (n) => (await plain.call('attachments.begin', { name: `c${n}`, type: 'application/octet-stream', size: 64 })).ref;
    const [one] = [await begin(1), await begin(2)]; await begin(3);
    await assert.rejects(plain.call('attachments.append', { ref: one, bytes: Buffer.alloc(1).toString('base64') }), 'control: with no story pin the third begin evicts the oldest');
  } finally { await plain.cleanup(); }
});

// ---- N1 / N5: declined, pinned by their source comments ----
test('MSGR-11.279 N1: video container metadata is DECLINED in the video branch of pick(), and a picked video is staged exactly as picked', async () => {
  const source = await read('src/main/story-media-pick.ts');
  const marker = source.indexOf('MSGR-11.279-DESKTOP nit 1 DECLINED'), branch = source.indexOf('const video = ports.video()');
  assert.ok(marker > source.indexOf('} else {') && marker < branch && branch - marker < 1500, 'the decline sits on the video branch');
  const a = await attachmentsFixture(), p = pickHarness(a);
  try {
    const original = plaintextOf(4096);
    assert.equal((await p.pick('video', original)).state, 'picked');
    assert.equal(Buffer.concat(p.staged.appended).equals(original), true, 'control: nothing silently rewrote the container');
  } finally { await a.cleanup(); }
});

test('MSGR-11.279 N5: no refusal copy is invented for an unsupported pick (DECLINED at pickMedia); the state word reaches data-pick and the note stays empty', async () => {
  const source = await read('src/renderer/story-compose.js');
  const marker = source.indexOf('MSGR-11.279-DESKTOP nit 5 DECLINED'), start = source.indexOf('const pickMedia'), end = source.indexOf('const focusPrimary');
  assert.ok(start < marker && marker < end, 'the decline sits inside pickMedia');
  const ui = await loadComposeUi({ media: true });
  ui.click(ui.by('stories-compose')); await ui.idle('opened');
  ui.pick.dialog.path = '/picked/empty.jpg'; ui.pick.files.set('/picked/empty.jpg', { type: 'image/jpeg', size: 0 });
  ui.click(ui.tab('photo')); ui.click(ui.by('story-media-choose')); await ui.idle('an unsupported pick answered');
  assert.equal(ui.by('story-media-pane').dataset.pick, 'unsupported');
  assert.equal(ui.by('story-media-note').textContent, '', 'main answers no note for it, and the renderer adds none');
  assert.equal(ui.by('story-media-pane').dataset.media, 'none');
});

// ---- N6: the tabs' panel ----
test('MSGR-11.279 N6: #story-canvas is the tabs\' role=tabpanel and its aria-labelledby follows the selected tab (also after a reopen)', async () => {
  const ui = await loadComposeUi();
  const canvas = ui.by('story-canvas');
  ui.click(ui.by('stories-compose')); await ui.idle('opened');
  assert.equal(canvas.getAttribute('role'), 'tabpanel');
  assert.equal(canvas.getAttribute('aria-labelledby'), 'story-tab-text');
  for (const mode of ['text', 'photo', 'video']) assert.equal(ui.tab(mode).getAttribute('aria-controls'), 'story-canvas', `${mode}'s aria-controls still names the panel`);
  ui.click(ui.tab('photo')); assert.equal(canvas.getAttribute('aria-labelledby'), 'story-tab-photo');
  ui.key('ArrowRight'); assert.equal(canvas.getAttribute('aria-labelledby'), 'story-tab-video');
  assert.equal(ui.by(canvas.getAttribute('aria-labelledby')).getAttribute('aria-selected'), 'true', 'it names the selected tab');
  ui.click(ui.by('story-compose-cancel')); assert.equal(ui.by('story-compose').hidden, true);
  ui.click(ui.by('stories-compose')); await ui.idle('reopened');
  assert.equal(canvas.getAttribute('aria-labelledby'), 'story-tab-text', 'a reopened dialog starts on Text');
  assert.match(await read('src/renderer/index.html'), /<div id="story-canvas" class="story-canvas" role="tabpanel" aria-labelledby="story-tab-text"/, 'the shipped markup carries it from the start');
});

// ---- N7: the audience a tab change parked ----
const withRows = async () => {
  const ui = await loadComposeUi({ media: true, groups: true, lists: true });
  const { rows } = ui.service.candidates();
  assert.equal((await ui.service.create('Close friends', rows.slice(0, 2).map((c) => c.ref))).state, 'saved');
  ui.click(ui.by('stories-compose')); await ui.idle('rows loaded');
  const group = ui.listRows().find((r) => r.dataset.audience.startsWith('group-')), list = ui.listRows().find((r) => !r.dataset.audience.startsWith('group-'));
  assert.ok(group && list, 'the fixture offers both a list and a group');
  return { ui, group, list, mine: ui.by('story-audience-mine') };
};
const checked = (node) => node.getAttribute('aria-checked');

test('MSGR-11.279 N7: a group selected on Text is selected again when Photo / Video hand back to Text, and a Text post goes to it', async () => {
  const { ui, group, mine } = await withRows();
  ui.click(group); assert.equal(checked(group), 'true');
  ui.click(ui.tab('photo'));
  assert.deepEqual([checked(mine), checked(group)], ['true', 'false'], 'as before: Photo falls back to My story');
  ui.click(ui.tab('video')); assert.equal(checked(mine), 'true', 'still My story across Photo -> Video');
  ui.click(ui.tab('text'));
  assert.deepEqual([checked(group), checked(mine), group.getAttribute('tabindex')], ['true', 'false', '0'], 'Text selects the group again');
  ui.type('Moving day'); ui.click(ui.by('story-post')); await ui.idle('posted from Text');
  assert.equal(ui.posts().at(-1).payload.audience, group.dataset.audience, 'stories.post carries the group\'s ref');
});

test('MSGR-11.279 N7: a list selected on Text is kept across the tabs (it is a valid media audience)', async () => {
  const { ui, list, mine } = await withRows();
  ui.click(list); ui.click(ui.tab('photo')); assert.equal(checked(list), 'true');
  ui.click(ui.tab('text')); assert.deepEqual([checked(list), checked(mine)], ['true', 'false']);
});

test('MSGR-11.279 N7: a choice made on Photo / Video (click or arrow keys) is never undone by the parked group', async () => {
  const clicked = await withRows();
  clicked.ui.click(clicked.group); clicked.ui.click(clicked.ui.tab('photo')); clicked.ui.click(clicked.mine);
  clicked.ui.click(clicked.ui.tab('text'));
  assert.deepEqual([checked(clicked.mine), checked(clicked.group)], ['true', 'false'], 'My story chosen on Photo stays My story on Text');
  const keyed = await withRows();
  keyed.ui.click(keyed.group); keyed.ui.click(keyed.ui.tab('photo')); keyed.mine.focus(); keyed.ui.key('ArrowDown');
  assert.equal(checked(keyed.list), 'true', 'the arrow key chose the list row');
  keyed.ui.click(keyed.ui.tab('text'));
  assert.deepEqual([checked(keyed.list), checked(keyed.group), checked(keyed.mine)], ['true', 'false', 'false'], 'the keyboard choice stays on Text');
});

test('MSGR-11.279 N7: a group no longer offered stays My story, and a reopened dialog starts on My story', async () => {
  const gone = await withRows();
  gone.ui.click(gone.group); gone.ui.click(gone.ui.tab('photo'));
  gone.group.remove(); // a refetch that no longer offers the group
  gone.ui.click(gone.ui.tab('text'));
  assert.equal(checked(gone.mine), 'true', 'My story, since the parked group is not there');
  const reopened = await withRows();
  reopened.ui.click(reopened.group); reopened.ui.click(reopened.ui.tab('photo'));
  reopened.ui.click(reopened.ui.by('story-compose-cancel')); assert.equal(reopened.ui.by('story-compose').hidden, true);
  reopened.ui.click(reopened.ui.by('stories-compose')); await reopened.ui.idle('reopened');
  const group = reopened.ui.listRows().find((r) => r.dataset.audience.startsWith('group-'));
  assert.deepEqual([checked(reopened.mine), checked(group)], ['true', 'false'], 'reopening starts on My story');
  reopened.ui.click(reopened.ui.tab('photo')); reopened.ui.click(reopened.ui.tab('text'));
  assert.deepEqual([checked(reopened.mine), checked(group)], ['true', 'false'], 'and nothing is restored from the closed dialog');
});
