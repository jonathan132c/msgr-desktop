// MSGR-23.21-DESKTOP (renderer; tests named MSGR-23.21): New story's Text / Photo / Video control, the Choose button, the preview and the
// caption through the PRODUCTION story-compose.js over the shipped markup (fixtures/stories/story-compose-ui.mjs `media: true`), with the
// production dispatcher, stories-boundary.ts, stories-post.ts and story-media-pick.ts behind the bridge over FAKE ports (no file system,
// worker, host or relay). Presence, text, attributes, focus and the bridge's calls are asserted here; the MEASURED segmented control is
// test/layout/story-compose.mjs, re-derived by test/workspace-layout.test.mjs. Every wait is a named, bounded bridge settlement.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadComposeUi } from './fixtures/stories/story-compose-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const failedNote = "Couldn't post. Check your connection.", tooLong = 'Videos can be up to 30 seconds';
const open = async (options) => { const ui = await loadComposeUi({ media: true, ...options }); ui.click(ui.by('stories-compose')); await ui.idle('opened'); return ui; };
const choose = async (ui, kind = 'photo', { size = 64, bytes = null } = {}) => {
  const path = kind === 'photo' ? '/picked/holiday.jpg' : '/picked/clip.mp4';
  ui.pick.dialog.path = path; ui.pick.files.set(path, { type: kind === 'photo' ? 'image/jpeg' : 'video/mp4', size: bytes ?? size });
  ui.click(ui.tab(kind)); ui.click(ui.by('story-media-choose')); await ui.idle(`${kind} picked`);
};
const tabs = (ui) => ['text', 'photo', 'video'].map((m) => ui.tab(m));

test('MSGR-23.21 AC1: the header shows Text, Photo, Video tabs, Text selected, as the artboard\'s segmented control', async () => {
  const ui = await open();
  const list = ui.by('story-tabs');
  assert.deepEqual([list.getAttribute('role'), list.getAttribute('aria-label')], ['tablist', 'Story type']);
  assert.deepEqual(tabs(ui).map((t) => [t.getAttribute('role'), t.textContent, t.getAttribute('aria-selected'), t.getAttribute('tabindex'), t.getAttribute('aria-controls')]),
    [['tab', 'Text', 'true', '0', 'story-canvas'], ['tab', 'Photo', 'false', '-1', 'story-canvas'], ['tab', 'Video', 'false', '-1', 'story-canvas']]);
  const head = ui.by('story-compose-cancel').parentNode;
  assert.deepEqual(head.children.map((n) => n.id || n.className), ['story-compose-cancel', 'story-tabs', 'story-compose-spacer'], 'Cancel, the tablist, then the 44 px spacer, as the artboard');
  assert.equal(ui.by('story-compose').dataset.mode, 'text');
  ui.click(ui.tab('photo'), { untrusted: true });
  assert.equal(ui.by('story-compose').dataset.mode, 'text', 'a script-made click changes nothing');
  ui.click(ui.tab('photo'));
  assert.deepEqual(tabs(ui).map((t) => [t.getAttribute('aria-selected'), t.getAttribute('tabindex')]), [['false', '-1'], ['true', '0'], ['false', '-1']]);
  assert.equal(ui.by('story-compose').dataset.mode, 'photo'); assert.equal(ui.document.activeElement, ui.tab('photo'));
  assert.equal(ui.by('story-text-pane').hidden, true, 'the text pane and its tools are hidden on Photo'); assert.equal(ui.by('story-media-pane').hidden, false);
  assert.equal(ui.by('story-text-extra').hidden, true);
  // The arrow keys, Home and End move the selection and focus, wrapping.
  for (const [key, want] of [['ArrowRight', 'video'], ['ArrowRight', 'text'], ['ArrowLeft', 'video'], ['Home', 'text'], ['End', 'video'], ['ArrowDown', 'text']]) {
    ui.key(key); assert.equal(ui.by('story-compose').dataset.mode, want, key); assert.equal(ui.document.activeElement, ui.tab(want));
  }
});

test('MSGR-23.21 AC1: a trusted Choose click sends exactly ONE stories.pickMedia and the dialog is the main process\'s; the photo preview is painted from stories.mediaPreview', async () => {
  const ui = await open();
  ui.pick.dialog.path = '/picked/holiday.jpg'; ui.pick.files.set('/picked/holiday.jpg', { type: 'image/jpeg', size: 64 });
  ui.click(ui.tab('photo'));
  ui.click(ui.by('story-media-choose'), { untrusted: true }); await ui.idle('an untrusted click');
  assert.equal(ui.callsOf('stories.pickMedia').length, 0, 'a script-made click asks nothing'); assert.equal(ui.pick.dialog.count, 0);
  ui.click(ui.by('story-media-choose')); await ui.idle('picked');
  assert.deepEqual(ui.callsOf('stories.pickMedia'), [{ channel: 'stories.pickMedia', payload: { kind: 'photo' } }], 'ONE call, the kind only: no path, name or bytes');
  assert.equal(ui.pick.dialog.count, 1); assert.deepEqual(ui.pick.dialog.filters, ['photo']);
  const pane = ui.by('story-media-pane');
  assert.equal(pane.dataset.media, 'picked'); assert.match(pane.dataset.ref, /^[0-9a-f]{32}$/); assert.equal(pane.dataset.pick, 'picked');
  assert.equal(ui.callsOf('stories.mediaPreview').length, 1); assert.deepEqual(ui.callsOf('stories.mediaPreview')[0].payload, { ref: pane.dataset.ref });
  assert.equal(ui.paints.length, 1); assert.deepEqual([ui.paints[0].width, ui.paints[0].height], [2, 2]); assert.deepEqual(ui.paints[0].data, Array.from({ length: 16 }, (_, i) => i + 1));
  assert.equal(ui.by('story-media-preview').hidden, false); assert.equal(ui.by('story-media-caption').hidden, false, 'the caption field shows once media is picked');
  assert.equal(ui.by('story-media-choose').textContent, 'Choose another photo');
  assert.equal(ui.by('story-media-note').textContent, '');
});

test('MSGR-23.21 AC1: the renderer holds no filesystem or network capability: no global of that kind is looked up across open, tab, choose, caption and post', async () => {
  const watch = new Set();
  const ui = await open({ media: true, watch });
  await choose(ui); ui.typeCaption('Tonight'); ui.click(ui.by('story-post')); await ui.idle('posted');
  assert.equal(ui.by('story-compose').hidden, true, 'the whole flow ran');
  const forbidden = ['require', 'process', 'fetch', 'XMLHttpRequest', 'WebSocket', 'FileReader', 'Blob', 'indexedDB', 'showOpenFilePicker', 'localStorage', 'sessionStorage', 'EventSource'];
  assert.deepEqual(forbidden.filter((name) => watch.has(name)), [], 'the script never reached for them');
  assert.ok(watch.has('window') && watch.has('document'), 'positive control: the recorder sees the globals the script does use');
  const strip = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
  const names = /\b(require|process|fetch|XMLHttpRequest|WebSocket|FileReader|indexedDB|showOpenFilePicker|localStorage|sessionStorage)\b|new Blob\b|\.files\b/;
  assert.doesNotMatch(strip(await read('src/renderer/story-compose.js')), new RegExp(`${names.source}|\\bBlob\\b`), 'story-compose.js names none of them');
  assert.doesNotMatch(strip(await read('src/renderer/story-media.js')), /\b(FileReader|fetch|XMLHttpRequest|WebSocket|showOpenFilePicker)\b|\.files\b|type\s*=\s*['"]file/, 'story-media.js lost its picker and its FileReader staging');
  const html = await read('src/renderer/index.html');
  assert.doesNotMatch(html, /type="file"/i); assert.doesNotMatch(html, /id="story-media-(?:file|compose|progress|post|cancel)"|id="stories-photos"/);
  const preload = await read('src/preload/preload.cjs');
  assert.match(preload, /exposeInMainWorld\('msgr', Object\.freeze\(\{ invoke:/); assert.doesNotMatch(preload, /exposeInMainWorld\('(?!msgr')/);
  for (const channel of ['stories.pickMedia', 'stories.mediaPreview', 'stories.dropMedia']) assert.ok(preload.includes(`'${channel}'`), `${channel} is allowlisted`);
});

test('MSGR-23.21: every id in index.html is unique (a caption field once shadowed the story viewer\'s #story-caption, so its photo caption never showed)', async () => {
  const html = await read('src/renderer/index.html');
  const ids = [...html.matchAll(/<[a-zA-Z][^>]*?\sid="([^"]+)"/g)].map((m) => m[1]);
  const seen = new Set(), duplicates = [];
  for (const id of ids) { if (seen.has(id)) duplicates.push(id); seen.add(id); }
  assert.deepEqual(duplicates, [], 'no duplicate id');
  assert.ok(ids.includes('story-caption') && ids.includes('story-media-caption'), 'the viewer\'s caption and the composer\'s are two nodes');
});

test('MSGR-23.21 AC4: Photo and Video with no picked media keep Post disabled; a picked photo then switching to Video is still disabled; Text keeps its blank-text rule', async () => {
  const ui = await open();
  const post = ui.by('story-post');
  assert.equal(post.disabled, true, 'Text, blank');
  ui.type('Moving day'); assert.equal(post.disabled, false, 'R1: the Text tab is unchanged');
  ui.type('');
  for (const mode of ['photo', 'video']) { ui.click(ui.tab(mode)); assert.equal(post.disabled, true, `${mode} with nothing picked`); }
  ui.click(ui.by('story-post')); await ui.idle('a disabled post');
  assert.equal(ui.callsOf('stories.postMedia').length + ui.callsOf('stories.post').length, 0, 'nothing is posted');
  await choose(ui, 'photo'); assert.equal(post.disabled, false, 'photo picked on Photo');
  ui.click(ui.tab('video')); assert.equal(post.disabled, true, 'a photo is not a video: Video stays disabled');
  assert.equal(ui.by('story-media-caption').hidden, true, 'and the photo\'s caption is not shown there');
  ui.click(ui.tab('photo')); assert.equal(post.disabled, false); assert.equal(ui.by('story-media-caption').hidden, false, 'back on Photo it is still picked');
  ui.click(ui.tab('text')); assert.equal(post.disabled, true, 'Text is blank again whatever is picked');
  ui.key('Enter', { ctrlKey: true }); await ui.idle('ctrl enter');
  assert.equal(ui.callsOf('stories.postMedia').length + ui.callsOf('stories.post').length, 0, 'Ctrl+Enter honours the same rule');
});

test('MSGR-23.21 AC4: the caption accepts at most 200 characters, and the posted payload\'s caption is at most 200', async () => {
  const ui = await open();
  await choose(ui);
  assert.equal(ui.by('story-media-caption').getAttribute('maxlength'), '200');
  ui.typeCaption('x'.repeat(201)); assert.equal(ui.by('story-media-caption').value.length, 200, '201 typed, 200 kept');
  ui.typeCaption(`${'y'.repeat(199)}😀`); assert.equal(ui.by('story-media-caption').value, 'y'.repeat(199), 'never cut between the halves of a surrogate pair');
  ui.typeCaption(`  ${'z'.repeat(150)}  `);
  ui.click(ui.by('story-post')); await ui.idle('posted');
  const [call] = ui.callsOf('stories.postMedia');
  assert.equal(call.payload.caption, 'z'.repeat(150), 'trimmed'); assert.ok(call.payload.caption.length <= 200);
  assert.deepEqual(Object.keys(call.payload).sort(), ['audience', 'caption', 'ref']); assert.equal(call.payload.audience, 'my-story');
  assert.equal(ui.callsOf('stories.postMedia').length, 1, 'ONE stories.postMedia');
});

test('MSGR-23.21 AC4: a picked image or video, with or without a caption, asks Discard this story? on Esc and on Cancel; Keep editing keeps it; Discard sends ONE stories.dropMedia', async () => {
  for (const kind of ['photo', 'video']) for (const caption of ['', 'A caption']) for (const how of ['Escape', 'Cancel']) {
    const ui = await open(), name = `${kind} / ${caption === '' ? 'no caption' : 'caption'} / ${how}`;
    await choose(ui, kind); if (caption) ui.typeCaption(caption);
    const ref = ui.by('story-media-pane').dataset.ref;
    if (how === 'Escape') ui.key('Escape'); else ui.click(ui.by('story-compose-cancel'));
    assert.equal(ui.by('story-discard').hidden, false, `${name}: asks`);
    assert.equal(ui.by('story-discard-title').textContent, 'Discard this story?');
    assert.deepEqual([ui.by('story-discard-confirm').textContent, ui.by('story-discard-keep').textContent], ['Discard', 'Keep editing']);
    assert.equal(ui.document.activeElement, ui.by('story-discard-keep'), `${name}: focus on Keep editing`);
    assert.equal(ui.by('story-compose').hidden, false, 'the dialog stays open while asking');
    ui.click(ui.by('story-discard-keep'));
    assert.equal(ui.by('story-discard').hidden, true); assert.equal(ui.by('story-media-pane').dataset.ref, ref, `${name}: the media is kept`);
    assert.equal(ui.by('story-media-caption').value, caption, `${name}: and so is the caption`);
    assert.equal(ui.callsOf('stories.dropMedia').length, 0, 'Keep editing drops nothing');
    assert.equal(ui.document.activeElement, ui.by('story-media-caption'), `${name}: focus goes back to the field`);
    if (how === 'Escape') ui.key('Escape'); else ui.click(ui.by('story-compose-cancel'));
    ui.click(ui.by('story-discard-confirm')); await ui.idle(`${name} discarded`);
    assert.deepEqual(ui.callsOf('stories.dropMedia'), [{ channel: 'stories.dropMedia', payload: { ref } }], `${name}: ONE dropMedia`);
    assert.equal(ui.by('story-compose').hidden, true); assert.equal(ui.pick.staging.releases.includes(ref), true, 'main released the slot');
  }
  // Control: nothing picked and blank text closes without asking.
  const ui = await open();
  ui.click(ui.tab('photo')); ui.click(ui.by('story-compose-cancel'));
  assert.equal(ui.by('story-compose').hidden, true); assert.equal(ui.by('story-discard').hidden, true);
  assert.equal(ui.callsOf('stories.dropMedia').length, 0);
});

test('MSGR-23.21 AC2: a 31 s video shows the main-process note and picks nothing; the next pick clears it; other refusals pick nothing and show no invented copy', async () => {
  const ui = await open();
  ui.pick.video.ms = 31_000;
  await choose(ui, 'video');
  assert.equal(ui.by('story-media-note').textContent, tooLong); assert.equal(ui.by('story-media-note').getAttribute('role'), 'alert');
  assert.equal(ui.by('story-media-pane').dataset.media, 'none'); assert.equal(ui.by('story-media-pane').dataset.pick, 'tooLong');
  assert.equal(ui.by('story-post').disabled, true, 'nothing picked: Post stays disabled'); assert.equal(ui.by('story-media-caption').hidden, true);
  assert.equal(ui.pick.staging.begins, 0, 'nothing was staged');
  ui.pick.video.ms = 30_000;
  ui.click(ui.by('story-media-choose')); await ui.idle('a shorter video');
  assert.equal(ui.by('story-media-note').textContent, ''); assert.equal(ui.by('story-media-pane').dataset.media, 'picked'); assert.equal(ui.by('story-post').disabled, false);
  ui.pick.files.set('/picked/clip.mp4', { type: 'video/mp4', size: 0 });
  ui.click(ui.by('story-media-choose')); await ui.idle('an empty video');
  assert.equal(ui.by('story-media-pane').dataset.pick, 'unsupported'); assert.equal(ui.by('story-media-note').textContent, '', 'no copy beyond the ticket\'s own');
  assert.equal(ui.by('story-media-pane').dataset.media, 'picked', 'an unsupported re-pick keeps the earlier pick');
});

test('MSGR-23.21 AC5: a relay refusal keeps the dialog, the picture and the caption with the note; the accepted retry closes it', async () => {
  const ui = await open({ answers: ['retry'] });
  await choose(ui); ui.typeCaption('Moving boxes');
  const ref = ui.by('story-media-pane').dataset.ref, painted = ui.paints.length;
  ui.click(ui.by('story-post')); await ui.idle('refused');
  const compose = ui.by('story-compose');
  assert.equal(compose.hidden, false); assert.equal(compose.dataset.state, 'failed'); assert.equal(ui.by('story-compose-note').textContent, failedNote);
  assert.equal(ui.by('story-media-pane').dataset.ref, ref, 'the same pick'); assert.equal(ui.by('story-media-caption').value, 'Moving boxes');
  assert.equal(ui.by('story-media-preview').hidden, false); assert.equal(ui.paints.length, painted, 'the picture was not repainted away');
  assert.equal(compose.getAttribute('aria-busy'), null); assert.equal(ui.by('story-post').disabled, false);
  ui.typeCaption('Moving boxes!'); assert.equal(ui.by('story-compose-note').textContent, '', 'editing the caption clears the note'); assert.equal(compose.dataset.state, 'open');
  ui.click(ui.by('story-post')); await ui.idle('accepted');
  assert.equal(compose.hidden, true); assert.equal(compose.dataset.state, 'closed'); assert.equal(compose.dataset.posts, '2');
  assert.equal(ui.callsOf('stories.postMedia').length, 2); assert.equal(ui.pick.uploads.count, 1, 'ONE upload for both attempts');
  assert.equal(ui.callsOf('stories.dropMedia').length, 0, 'a landed post needs no drop: main released the pick');
  assert.equal(ui.document.activeElement, ui.by('stories-compose'));
  assert.equal(ui.by('story-media-pane').dataset.media, 'none', 'reset');
});

test('MSGR-23.21 AC1: the photo preview is wiped while the page is hidden and asked again when it shows, never painted while protected', async () => {
  const ui = await open();
  await choose(ui);
  assert.equal(ui.paints.length, 1);
  const cleared = ui.clears.length;
  ui.setHidden(true);
  assert.ok(ui.clears.length > cleared, 'the canvas is cleared'); assert.equal(ui.by('story-media-preview').hidden, true);
  const asked = ui.callsOf('stories.mediaPreview').length;
  ui.setHidden(false); await ui.idle('shown again');
  assert.equal(ui.callsOf('stories.mediaPreview').length, asked + 1, 're-asked on visible'); assert.equal(ui.paints.length, 2); assert.equal(ui.by('story-media-preview').hidden, false);
  ui.pick.protection.allowed = false; ui.setHidden(true); ui.setHidden(false); await ui.idle('protected');
  assert.equal(ui.paints.length, 2, 'a `protected` answer paints nothing'); assert.equal(ui.by('story-media-preview').hidden, true);
  assert.equal(ui.by('story-post').disabled, false, 'the pick itself is still held');
});

test('MSGR-23.21: on Photo and Video a group row is hidden and aria-disabled and a selected group falls back to My story; the Text tab offers it again', async () => {
  const ui = await loadComposeUi({ media: true, groups: true, lists: true });
  const { rows } = ui.service.candidates();
  assert.equal((await ui.service.create('Close friends', rows.slice(0, 2).map((c) => c.ref))).state, 'saved');
  ui.click(ui.by('stories-compose')); await ui.idle('rows loaded');
  const group = ui.listRows().find((r) => r.dataset.audience.startsWith('group-')), list = ui.listRows().find((r) => !r.dataset.audience.startsWith('group-'));
  assert.ok(group && list, 'the fixture offers both a list and a group');
  ui.click(group); assert.equal(group.getAttribute('aria-checked'), 'true');
  ui.click(ui.tab('photo'));
  assert.deepEqual([group.hidden, group.getAttribute('aria-disabled')], [true, 'true']); assert.equal(list.hidden, false);
  assert.equal(ui.by('story-audience-mine').getAttribute('aria-checked'), 'true', 'the selected group fell back to My story');
  ui.click(ui.tab('text'));
  assert.deepEqual([group.hidden, group.getAttribute('aria-disabled')], [false, 'false'], 'Text offers the group again');
  ui.click(ui.tab('video')); await choose(ui, 'video');
  ui.click(list); ui.click(ui.by('story-post')); await ui.idle('posted to a list');
  assert.equal(ui.callsOf('stories.postMedia')[0].payload.audience, list.dataset.audience, 'a list is a valid media audience');
});
