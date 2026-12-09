// MSGR-23.21-DESKTOP (renderer; tests named MSGR-23.21): New story's Text / Photo / Video tabs through the PRODUCTION story-compose.js over the
// shipped markup, with the production dispatcher and story-media-boundary.ts behind the bridge. The state cases use a CONTROLLED story-media
// service and poster (fixtures/stories/story-compose-ui.mjs controlledMedia); the AC2 renderer case and the AC5 end-to-end case put the REAL
// main-process path behind the bridge (fixtures/stories/media-harness.mjs: the real picker, media worker, upload, libsignal peers; fakes only at
// the relay, the object store and the OS dialog). Element presence, text, attributes and focus are asserted here; the MEASURED tab colours
// and the 200-character cap typed into the real field are test/workspace-layout.test.mjs's, read from the Electron layout report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { jpegFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { alice, erin, fay, mediaFixture } from './fixtures/stories/media-harness.mjs';
import { controlledMedia, loadComposeUi } from './fixtures/stories/story-compose-ui.mjs';
import { video } from './fixtures/stories/video-fixtures.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const failedNote = "Couldn't post. Check your connection.", tooLong = 'Videos can be up to 30 seconds';
const opened = async (controlled = controlledMedia(), from = 'stories-mine') => {
  const ui = await loadComposeUi({ handlers: controlled.handlers });
  ui.click(ui.by(from)); await ui.idle('opened');
  return { ui, c: controlled };
};
const tab = (ui, name) => ui.tabs().find((t) => t.textContent === name);
const select = (ui, name) => ui.click(tab(ui, name));
/** Opens the dialog, selects `name`'s tab and chooses a file (one trusted click, then every bridge call settled). */
const picked = async (name = 'Photo', controlled) => { const { ui, c } = await opened(controlled); select(ui, name); ui.click(ui.by('story-media-pick')); await ui.idle(`picked ${name}`); return { ui, c }; };
const media = (ui) => ui.by('story-compose').dataset.media;

test('MSGR-23.21 AC1: the header holds Cancel, a Text / Photo / Video tablist and a 44 px spacer; Text is selected on open; clicks and arrow keys move the selection', async () => {
  const { ui } = await opened();
  const head = ui.by('story-compose-cancel').parentNode;
  assert.deepEqual(head.children.map((n) => n.id || n.className), ['story-compose-cancel', 'story-kinds', 'story-compose-spacer'], 'Cancel, the tablist, a spacer: the artboard\'s header');
  const list = ui.by('story-kinds');
  assert.deepEqual([list.getAttribute('role'), list.getAttribute('aria-label')], ['tablist', 'Story type']);
  assert.deepEqual(ui.tabs().map((t) => [t.tagName, t.getAttribute('role'), t.textContent, t.getAttribute('aria-selected'), t.getAttribute('tabindex')]),
    [['BUTTON', 'tab', 'Text', 'true', '0'], ['BUTTON', 'tab', 'Photo', 'false', '-1'], ['BUTTON', 'tab', 'Video', 'false', '-1']]);
  assert.equal(ui.by('story-compose').dataset.kind, 'text'); assert.equal(ui.by('story-media').hidden, true, 'the media slot is hidden on the Text tab');
  assert.equal(ui.by('story-caption').hidden, true); assert.equal(ui.by('story-canvas').children.includes(ui.by('story-media')), true, 'the media slot is INSIDE the 440 px canvas slot');
  select(ui, 'Photo');
  assert.deepEqual(ui.tabs().map((t) => [t.getAttribute('aria-selected'), t.getAttribute('tabindex')]), [['false', '-1'], ['true', '0'], ['false', '-1']]);
  assert.equal(ui.by('story-compose').dataset.kind, 'photo'); assert.equal(ui.by('story-media').hidden, false); assert.equal(ui.by('story-caption').hidden, false);
  assert.equal(ui.document.activeElement, tab(ui, 'Photo'), 'a click focuses the tab');
  ui.click(tab(ui, 'Video'), { untrusted: true });
  assert.equal(ui.by('story-compose').dataset.kind, 'photo', 'a script-made click selects nothing');
  ui.key('ArrowRight'); assert.equal(ui.by('story-compose').dataset.kind, 'video'); assert.equal(ui.document.activeElement, tab(ui, 'Video'), 'selection follows focus');
  ui.key('ArrowRight'); assert.equal(ui.by('story-compose').dataset.kind, 'text', 'the selection wraps');
  ui.key('ArrowLeft'); assert.equal(ui.by('story-compose').dataset.kind, 'video', 'and wraps back');
  ui.key('Home'); assert.equal(ui.by('story-compose').dataset.kind, 'text'); ui.key('End'); assert.equal(ui.by('story-compose').dataset.kind, 'video');
  ui.key('ArrowDown'); assert.equal(ui.by('story-compose').dataset.kind, 'text');
  ui.key('ArrowRight', { isTrusted: false }); assert.equal(ui.by('story-compose').dataset.kind, 'text', 'a script-made key moves nothing');
  assert.equal(ui.by('story-media-pick').textContent, 'Choose a photo'); select(ui, 'Video'); assert.equal(ui.by('story-media-pick').textContent, 'Choose a video');
});

test('MSGR-23.21 AC1: the tabs are the artboard\'s: the selected tab on var(--sc-tab-selected) = --color-raised, the track on --color-surface (14 px radius, 3 px padding), tabs 8 px 16 px at 14 px / 600, radius 11 px', async () => {
  const css = (await read('src/renderer/story-compose.css')).replace(/\/\*[\s\S]*?\*\//g, ''), tokens = await read('src/renderer/tokens.css');
  for (const pin of [/--sc-tabs-bg: var\(--color-surface\);/, /--sc-tabs-radius: var\(--radius-2\);/, /--sc-tabs-pad: 3px;/, /--sc-tab-pad: 8px 16px;/, /--sc-tab-radius: 11px;/,
    /--sc-tab-size: 0\.875rem;/, /--sc-tab-weight: 600;/, /--sc-tab-selected: var\(--color-raised\);/, /--sc-tab-idle: var\(--color-muted\);/,
    /\.story-kind\[aria-selected="true"\] \{ background: var\(--sc-tab-selected\); color: var\(--color-text\); \}/,
    /\.story-kinds \{[^}]*background: var\(--sc-tabs-bg\);[^}]*border-radius: var\(--sc-tabs-radius\);[^}]*padding: var\(--sc-tabs-pad\);|\.story-kinds \{[^}]*padding: var\(--sc-tabs-pad\);[^}]*border-radius: var\(--sc-tabs-radius\);[^}]*background: var\(--sc-tabs-bg\);/,
    /\.story-kind \{[^}]*padding: var\(--sc-tab-pad\);[^}]*border-radius: var\(--sc-tab-radius\);[^}]*color: var\(--sc-tab-idle\);/,
    /\.story-compose-head \{[^}]*justify-content: space-between;/, /\.story-compose-spacer \{ width: var\(--sc-close\);/]) assert.match(css, pin);
  assert.match(tokens, /--radius-2: 14px;/); assert.match(tokens, /--color-raised: #1F262A;/); assert.match(tokens, /--color-raised: #E9ECE6;/);
  const rules = css.replace(/:root \{[\s\S]*?\n\}/, '');
  assert.doesNotMatch(rules, /#[0-9A-Fa-f]{3,8}\b|rgba?\(/, 'outside the named values: only var()s');
  const own = new Set([...css.matchAll(/^\s+(--sc-[a-z0-9-]+):/gm)].map((m) => m[1]));
  for (const [, name] of css.matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(own.has(name) || tokens.includes(`${name}: `), name);
  for (const name of ['--sc-media-bg', '--sc-media-gap', '--sc-media-glyph', '--sc-media-glyph-icon', '--sc-media-radius']) assert.ok(own.has(name), `${name} is a named gap value`);
});

test('MSGR-23.21 AC1: story-compose.js holds no filesystem or network capability; choosing a file is ONE stories.pickMedia {kind}; there is no file input', async () => {
  const source = await read('src/renderer/story-compose.js'), html = await read('src/renderer/index.html');
  assert.doesNotMatch(source, /FileReader|new File\b|new Blob|showOpenFilePicker|webkitdirectory|createObjectURL|fetch\(|XMLHttpRequest|WebSocket|EventSource|require\(|import\(|localStorage|sessionStorage|indexedDB|sendBeacon|innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function/);
  const dialog = html.slice(html.indexOf('<section id="story-compose"'), html.indexOf('</section>', html.indexOf('<section id="story-compose"')));
  assert.doesNotMatch(dialog, /type="file"|<input[^>]*accept=|webkitdirectory/, 'no input[type=file] anywhere in the dialog');
  const preload = await read('src/preload/preload.cjs');
  for (const channel of ['stories.pickMedia', 'stories.discardMedia', 'stories.postMedia']) assert.ok(preload.includes(`'${channel}'`), channel);
  assert.match(preload, /contextBridge\.exposeInMainWorld\('msgr', Object\.freeze\(\{ invoke:/, 'the preload exposes only invoke');
  const { ui, c } = await opened();
  select(ui, 'Photo');
  ui.click(ui.by('story-media-pick'), { untrusted: true }); await ui.idle('untrusted pick');
  assert.deepEqual(ui.mediaCalls('stories.pickMedia'), [], 'a script-made click chooses nothing');
  ui.click(ui.by('story-media-pick')); ui.click(ui.by('story-media-pick'));
  assert.equal(ui.by('story-media-pick').getAttribute('aria-busy'), 'true', 'busy while the main process runs the dialog');
  await ui.idle('picked');
  assert.deepEqual(ui.mediaCalls('stories.pickMedia').map((x) => x.payload), [{ kind: 'photo' }], 'ONE bridge call, the kind only: no path, no name');
  assert.deepEqual(c.picks, ['photo']); assert.equal(ui.by('story-media-pick').getAttribute('aria-busy'), null);
  assert.equal(ui.dom.all(ui.by('story-compose')).some((n) => n.localName === 'input' && n.getAttribute('type') === 'file'), false);
});

test('MSGR-23.21 AC2 (renderer): picking the 31 s video shows the main process\'s note and leaves Post disabled', async () => {
  const m = await mediaFixture();
  try {
    const ui = await loadComposeUi({ handlers: m.handlers });
    ui.click(ui.by('stories-mine')); await ui.idle('opened'); select(ui, 'Video');
    m.dialog.path = await m.file('long.mp4', video.s31());
    ui.click(ui.by('story-media-pick')); await ui.idle('picked a 31 s video');
    const note = ui.by('story-media-note');
    assert.equal(note.textContent, tooLong); assert.equal(note.getAttribute('role'), 'alert');
    assert.equal(media(ui), 'none'); assert.equal(ui.by('story-post').disabled, true);
    assert.equal(m.uploadRefusal.attempts, 0, 'nothing was uploaded'); assert.equal(ui.by('story-compose').dataset.picks, '1');
    ui.key('Enter', { ctrlKey: true }); await ui.idle('ctrl+enter');
    assert.deepEqual(ui.mediaCalls('stories.postMedia'), [], 'Post stays disabled: no post');
    // A good video next: the note clears, the video is held, Post enables.
    m.dialog.path = await m.file('ok.mp4', video.s12());
    ui.click(ui.by('story-media-pick')); await ui.idle('picked a 12 s video');
    assert.equal(note.textContent, ''); assert.equal(media(ui), 'video'); assert.equal(ui.by('story-post').disabled, false);
  } finally { await m.cleanup(); }
});

test('MSGR-23.21 AC2 (renderer): a picked photo paints its sanitized thumbnail; a picked video shows its length as m:ss and a glyph, never pixels', async () => {
  const photo = await picked('Photo');
  const canvas = photo.ui.by('story-media-preview');
  assert.equal(media(photo.ui), 'photo'); assert.equal(canvas.hidden, false); assert.equal(canvas.paints, 1);
  assert.deepEqual([canvas.width, canvas.height], [2, 1]); assert.deepEqual([...canvas.bitmap], [1, 2, 3, 255, 4, 5, 6, 255], 'the pixels the main process answered');
  assert.equal(photo.ui.by('story-media-glyph').hidden, true); assert.equal(photo.ui.by('story-media-length').hidden, true); assert.equal(photo.ui.by('story-post').disabled, false);
  const clip = await picked('Video', controlledMedia({ answers: [{ state: 'picked', seconds: 30 }] }));
  assert.equal(media(clip.ui), 'video'); assert.equal(clip.ui.by('story-media-preview').hidden, true); assert.equal(clip.ui.by('story-media-glyph').hidden, false);
  assert.equal(clip.ui.by('story-media-length').hidden, false); assert.equal(clip.ui.by('story-media-length').textContent, '0:30');
  const odd = await picked('Video', controlledMedia({ answers: [{ state: 'picked', seconds: 5 }] }));
  assert.equal(odd.ui.by('story-media-length').textContent, '0:05');
  const none = await picked('Photo', controlledMedia({ answers: [{ state: 'picked', thumb: null }] }));
  assert.equal(none.ui.by('story-media-preview').hidden, true, 'no thumbnail (a progressive JPEG): no canvas'); assert.equal(none.ui.by('story-media-glyph').hidden, false); assert.equal(media(none.ui), 'photo');
});

test('MSGR-23.21 AC4: on the Photo and on the Video tab Post is disabled until media of that kind is picked; Ctrl/Cmd+Enter posts nothing', async () => {
  for (const name of ['Photo', 'Video']) {
    const { ui, c } = await opened();
    select(ui, name);
    assert.equal(ui.by('story-post').disabled, true, `${name}: nothing picked`);
    ui.key('Enter', { ctrlKey: true }); ui.key('Enter', { metaKey: true }); await ui.idle('ctrl+enter');
    assert.deepEqual([ui.mediaCalls('stories.postMedia').length, ui.posts().length], [0, 0]);
    ui.click(ui.by('story-post'), { untrusted: true }); await ui.idle('disabled click');
    assert.equal(c.posts.length, 0);
  }
  const { ui } = await picked('Photo');
  assert.equal(ui.by('story-post').disabled, false, 'a picked photo enables Photo');
  select(ui, 'Video'); assert.equal(ui.by('story-post').disabled, true, 'but not Video: the held media is a photo');
  select(ui, 'Text'); assert.equal(ui.by('story-post').disabled, true, 'and Text needs its own text');
  ui.type('Hello'); assert.equal(ui.by('story-post').disabled, false, 'Text with typed text stays enabled (MSGR-23.20)');
  ui.key('Enter', { ctrlKey: true }); await ui.idle('text post');
  assert.deepEqual([ui.posts().length, ui.mediaCalls('stories.postMedia').length], [1, 0], 'a Text post is stories.post, never a media post');
});

test('MSGR-23.21 AC4: the caption field accepts at most 200 characters (maxlength 200, typing 201 keeps 200) and is labelled Caption', async () => {
  const { ui } = await opened(); select(ui, 'Photo');
  const field = ui.by('story-caption');
  assert.deepEqual([field.getAttribute('maxlength'), field.getAttribute('aria-label'), field.tagName, field.getAttribute('type')], ['200', 'Caption', 'INPUT', 'text']);
  ui.typeCaption('x'.repeat(201)); assert.equal(field.value.length, 200);
  ui.typeCaption('é'.repeat(200)); assert.equal(field.value.length, 200);
  assert.equal(ui.by('story-text').getAttribute('maxlength'), '700', 'the text area keeps its own bound');
});

test('MSGR-23.21 AC4: with a picked photo or video, with or without a caption, Escape and Cancel ask "Discard this story?" with Discard and Keep editing', async () => {
  for (const name of ['Photo', 'Video']) for (const caption of ['', 'Moving boxes']) for (const close of ['escape', 'cancel']) {
    const { ui, c } = await picked(name);
    if (caption) { ui.typeCaption(caption); }
    if (close === 'escape') ui.key('Escape'); else ui.click(ui.by('story-compose-cancel'));
    const label = `${name} / ${caption || 'no caption'} / ${close}`;
    assert.equal(ui.by('story-discard').hidden, false, label); assert.equal(ui.by('story-compose').hidden, false);
    assert.equal(ui.by('story-discard-title').textContent, 'Discard this story?', label);
    assert.deepEqual([ui.by('story-discard-confirm').textContent, ui.by('story-discard-keep').textContent], ['Discard', 'Keep editing']);
    assert.equal(ui.document.activeElement, ui.by('story-discard-keep'), 'focus is on Keep editing');
    // Keep editing keeps the media and the caption and sends nothing.
    ui.click(ui.by('story-discard-keep')); await ui.idle('kept');
    assert.equal(ui.by('story-discard').hidden, true); assert.equal(media(ui), name.toLowerCase()); assert.equal(ui.by('story-caption').value, caption);
    assert.deepEqual([c.discards.length, c.posts.length], [0, 0], `${label}: Keep editing sends nothing`);
    assert.equal(ui.document.activeElement, ui.by('story-media-pick'), 'focus returns to the media slot');
    // Discard closes, frees the media in main with ONE discardMedia {ref}, posts nothing and returns focus to the opener.
    ui.key('Escape'); ui.click(ui.by('story-discard-confirm')); await ui.idle('discarded');
    assert.equal(ui.by('story-compose').hidden, true, label); assert.equal(ui.document.activeElement, ui.by('stories-mine'));
    assert.deepEqual(ui.mediaCalls('stories.discardMedia').map((x) => x.payload), [{ ref: c.discards[0] }]); assert.equal(c.discards.length, 1);
    assert.deepEqual([c.posts.length, ui.posts().length], [0, 0]); assert.equal(c.held, null, 'main no longer holds it');
    ui.click(ui.by('stories-mine')); assert.equal(media(ui), 'none', 'reopened empty'); assert.equal(ui.by('story-caption').value, '');
    assert.equal(ui.by('story-compose').dataset.kind, 'text');
  }
  const { ui, c } = await opened();
  select(ui, 'Photo'); ui.key('Escape');
  assert.equal(ui.by('story-compose').hidden, true, 'no media, no text: the dialog closes directly'); assert.equal(c.discards.length, 0);
});

test('MSGR-23.21 AC4: a pick answered after a tab switch is dropped and its media freed in main; a cancelled or refused pick keeps the media held before', async () => {
  const stale = controlledMedia();
  const { ui } = await opened(stale);
  select(ui, 'Photo');
  const release = stale.hold();
  ui.click(ui.by('story-media-pick'));
  assert.equal(ui.by('story-post').disabled, true, 'Post waits while the dialog is open');
  select(ui, 'Video');
  release(); await ui.idle('stale answer');
  assert.equal(media(ui), 'none', 'the answer for the Photo tab was dropped'); assert.equal(ui.by('story-compose').dataset.picks, '1', 'but it was received');
  assert.equal(ui.by('story-media-preview').paints, 0, 'nothing was painted'); assert.deepEqual(stale.discards, [String(1).padStart(32, 'a')], 'the dropped pick was freed in main');
  assert.equal(stale.held, null);
  const keep = controlledMedia({ answers: [{ state: 'picked' }, { state: 'cancelled' }, { state: 'unsupported' }] });
  const r = await opened(keep); select(r.ui, 'Photo');
  r.ui.click(r.ui.by('story-media-pick')); await r.ui.idle('first'); const ref = keep.held.ref; assert.equal(media(r.ui), 'photo');
  r.ui.click(r.ui.by('story-media-pick')); await r.ui.idle('cancelled');
  assert.equal(media(r.ui), 'photo'); assert.equal(r.ui.by('story-media-note').textContent, '', 'a cancelled dialog says nothing'); assert.equal(keep.held.ref, ref);
  r.ui.click(r.ui.by('story-media-pick')); await r.ui.idle('refused');
  assert.equal(media(r.ui), 'photo', 'a refused pick keeps the held photo'); assert.equal(r.ui.by('story-post').disabled, false); assert.equal(keep.held.ref, ref);
  assert.equal(r.ui.by('story-media-note').textContent, "This image type can't be sent yet: its hidden details (like location) can't be removed. Send a JPEG or PNG instead.", 'the main process\'s note, as given');
  const clip = controlledMedia({ answers: [{ state: 'too-long' }] });
  const v = await opened(clip); select(v.ui, 'Video'); v.ui.click(v.ui.by('story-media-pick')); await v.ui.idle('too long');
  assert.equal(v.ui.by('story-media-note').textContent, tooLong); assert.equal(media(v.ui), 'none');
  select(v.ui, 'Photo'); assert.equal(v.ui.by('story-media-note').textContent, '', 'a tab switch clears the note');
});

test('MSGR-23.21 AC5: a media post is ONE stories.postMedia {media: ref, caption, audience}; posted closes the dialog; a held media with its caption survives a failure and is posted again', async () => {
  const c = controlledMedia({ postAnswers: ['failed', 'posted'] });
  const { ui } = await picked('Photo', c);
  ui.typeCaption('Moving boxes');
  ui.click(ui.by('story-post'));
  assert.equal(ui.by('story-compose').dataset.state, 'posting'); assert.equal(ui.by('story-compose').getAttribute('aria-busy'), 'true');
  ui.click(ui.by('story-post')); await ui.idle('failed');
  assert.deepEqual(c.posts, [{ media: c.held.ref, caption: 'Moving boxes', audience: 'my-story' }], 'one post in flight; the payload is the ref, the caption and the audience');
  assert.equal(ui.by('story-compose').hidden, false); assert.equal(ui.by('story-compose').dataset.state, 'failed'); assert.equal(ui.by('story-compose-note').textContent, failedNote);
  assert.equal(ui.by('story-caption').value, 'Moving boxes'); assert.equal(media(ui), 'photo'); assert.equal(ui.by('story-media-preview').paints, 1, 'the picked image is intact');
  ui.click(ui.by('story-post')); await ui.idle('posted');
  assert.equal(ui.by('story-compose').hidden, true); assert.equal(ui.by('story-compose-note').textContent, ''); assert.equal(ui.by('story-compose').dataset.posts, '2');
  assert.deepEqual([c.posts.length, c.posts[1].media === c.posts[0].media, ui.posts().length], [2, true, 0]);
  assert.equal(ui.mediaCalls('stories.discardMedia').length, 0, 'a posted media is already gone in main: nothing to discard');
  assert.equal(ui.document.activeElement, ui.by('stories-mine'));
});

test('MSGR-23.21 AC5: a refused media post (the main process no longer holds the ref) drops the stale media and disables Post', async () => {
  const c = controlledMedia({ postAnswers: ['refused'] });
  const { ui } = await picked('Video', c);
  ui.click(ui.by('story-post')); await ui.idle('refused');
  assert.equal(media(ui), 'none'); assert.equal(ui.by('story-post').disabled, true); assert.equal(ui.by('story-compose').hidden, false);
  assert.equal(ui.by('story-media-glyph').hidden, true);
});

test('MSGR-23.21 AC5: a relay refusal keeps the picked image and "Moving boxes" with the note; the accepted retry closes the dialog without a second upload', async () => {
  const m = await mediaFixture();
  try {
    const ui = await loadComposeUi({ handlers: m.handlers });
    ui.click(ui.by('stories-mine')); await ui.idle('opened'); select(ui, 'Photo');
    m.dialog.path = await m.file('moving.jpg', jpegFixture());
    ui.click(ui.by('story-media-pick')); await ui.idle('picked');
    ui.typeCaption('Moving boxes');
    const preview = ui.by('story-media-preview'), painted = Uint8ClampedArray.from(preview.bitmap);
    assert.equal(media(ui), 'photo'); assert.equal(preview.paints, 1);
    m.refuse.set(alice, 503);
    ui.click(ui.by('story-post')); await ui.idle('refused'); await m.f.settled('refused post');
    assert.equal(ui.by('story-compose').hidden, false, 'the dialog stays open'); assert.equal(ui.by('story-compose').dataset.state, 'failed');
    assert.equal(ui.by('story-compose-note').textContent, failedNote);
    assert.equal(ui.by('story-caption').value, 'Moving boxes'); assert.equal(media(ui), 'photo');
    assert.equal(preview.paints, 1, 'the preview was not repainted'); assert.deepEqual(preview.bitmap, painted, 'and still shows the same picture');
    assert.equal(m.uploadUrlCalls().length, 1);
    const counts = Object.fromEntries([erin, fay].map((aci) => [aci, m.storyPuts(aci).length])), first = m.storyPuts(alice).at(-1).body.timestamp;
    m.refuse.delete(alice); m.f.h.clock.now += 5000;
    ui.click(ui.by('story-post')); await ui.idle('accepted'); await m.f.settled('accepted post');
    assert.equal(ui.by('story-compose').hidden, true, 'the accepted retry closes the dialog'); assert.equal(ui.by('story-compose').dataset.posts, '2');
    assert.equal(m.uploadUrlCalls().length, 1, 'STILL one upload'); assert.equal(m.objectPuts().length, 1);
    const sent = ui.mediaCalls('stories.postMedia');
    assert.equal(sent.length, 2); assert.equal(sent[0].payload.media, sent[1].payload.media, 'both attempts name the same media ref');
    assert.deepEqual(sent[0].payload, { media: sent[0].payload.media, caption: 'Moving boxes', audience: 'my-story' });
    for (const aci of [erin, fay]) assert.equal(m.storyPuts(aci).length, counts[aci], `${aci} was reached the first time: not sent twice`);
    assert.equal(m.storyPuts(alice).at(-1).status, 200); assert.equal(m.storyPuts(alice).at(-1).body.timestamp, first, 'both attempts are the same post');
    const [doc] = await m.storyDocs(m.f.device(erin)); assert.deepEqual([doc.caption, doc.timestamp], ['Moving boxes', first]);
  } finally { await m.cleanup(); }
});

test('MSGR-23.21 AC1: Tab wraps inside the dialog on the Photo / Video tabs (Cancel, the tab, Choose, Caption, Send to, New custom list, Post) and the text-only controls are out of the order', async () => {
  const { ui } = await picked('Photo');
  const order = [ui.by('story-compose-cancel'), tab(ui, 'Photo'), ui.by('story-media-pick'), ui.by('story-caption'), ui.by('story-audience-mine'), ui.by('story-audience-new'), ui.by('story-post')];
  ui.by('story-post').focus(); ui.key('Tab');
  assert.equal(ui.document.activeElement, order[0], 'Tab from Post wraps to Cancel');
  ui.key('Tab', { shiftKey: true }); assert.equal(ui.document.activeElement, order.at(-1), 'Shift+Tab from Cancel wraps to Post');
  // The text-only controls are never focus targets of the wrap on a media tab.
  for (const id of ['story-text', 'story-font', 'story-link']) { ui.by(id).focus(); ui.key('Tab'); assert.notEqual(ui.document.activeElement, ui.by(id)); }
  select(ui, 'Text'); ui.type('x'); ui.by('story-post').focus();
  ui.key('Tab'); assert.equal(ui.document.activeElement, ui.by('story-compose-cancel'), 'the wrap works on the Text tab too');
  ui.key('Tab', { shiftKey: true }); assert.equal(ui.document.activeElement, ui.by('story-post'));
});

test('MSGR-23.21 AC1: without the bridge the tabs and the pick change nothing and throw nothing', async () => {
  const ui = await loadComposeUi({ bridge: false });
  ui.click(ui.by('stories-mine')); select(ui, 'Photo');
  ui.click(ui.by('story-media-pick')); await ui.idle('no bridge');
  assert.equal(ui.calls.length, 0); assert.equal(media(ui), 'none'); assert.equal(ui.by('story-post').disabled, true);
});
