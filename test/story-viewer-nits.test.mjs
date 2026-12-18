// MSGR-11.274-DESKTOP (tests named MSGR-11.274 N<k>): the six review nits of MSGR-23.13's story viewer, over the PRODUCTION dispatcher,
// stories-viewer-boundary.ts, stories-viewer.ts and stories.ts (fixtures/stories/{viewer,state}.mjs) and the verbatim ui.js + stories.js
// + story-viewer.js (fixtures/stories/stories-ui.mjs). FAKES only at the edges: the photo download, the isolated media worker, the window
// media protection, the clock and the canvas's 2D context. Every wait is a settled promise, a recorded bridge call or a counted event-loop
// turn, bounded and named; none is a sleep. A held `stories.media` ask is a test-owned gate (ui.idle() waits for every bridge call, so a
// held one cannot be elapsed over: its proof is the renderer timers and the bar's DOM while it is held, then the elapse after it settles).
//   N1 a not-found stories.view answer carries nothing else     N2 a photo's bar and timer start at its painted picture
//   N3 an open More options menu holds the bars (data-held)     N4 DECLINED (a pin on the source comment and on the three identical copies)
//   N5 a failed story shows the failure line alone              N6 row() HMACs each DISTINCT row key once, memoized
// The measured menu hold (computed transform in Electron) is test/layout/stories-viewer.mjs's, re-derived by workspace-layout.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { readFile } from 'node:fs/promises';
import { dispatchCapability } from '../dist/main/security.js';
import { storyViewerBoundary } from '../dist/main/stories-viewer-boundary.js';
import { createStoryViewer } from '../dist/main/stories-viewer.js';
import { loadStoriesUi } from './fixtures/stories/stories-ui.mjs';
import { sealedPhoto, stored, viewerState } from './fixtures/stories/viewer.mjs';
import { storyState } from './fixtures/stories/state.mjs';
import { fakeVideoHost } from './fixtures/stories/video-host.mjs';

const hour = 3_600_000, NOW = 1_800_000_000_000, entry = 'file:///app/dist/renderer/index.html';
const mara = '00000000-0000-4000-8000-000000000001', ines = '00000000-0000-4000-8000-000000000005', tenants = '77777777-7777-4777-8777-777777777777';
const titles = { direct: new Map([[mara, 'Mara Okafor'], [ines, 'Ines Vidal']]), groups: new Map([[tenants, 'Tenants Union']]) };
const maraChat = 'c'.repeat(32);
const refused = { message: 'capability refused' };
const turn = () => new Promise((resolve) => setImmediate(resolve));
/** Waits (bounded, named, no fixed sleep) until `ready()`. */
async function until(ready, name) {
  for (let n = 0; n < 2000; n++) { if (ready()) return; await turn(); }
  assert.fail(`never reached: ${name}`);
}
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

// ---- N1: the not-found answer (stories-security.ts) --------------------------------------------------------------------------------

const none = Object.freeze({ schemaVersion: 1, found: false, storyRef: '', kind: '', body: '', background: '', font: '', caption: '', subtitle: '',
  position: 0, total: 0, duration: 0, hasLink: false, viewed: false, chatRef: '', replyName: '', canReply: false });
const view = (answer) => dispatchCapability({ 'stories.view': () => answer }, { senderUrl: entry, entrypoint: entry, channel: 'stories.view', payload: { ref: 'a'.repeat(32), index: 0 } });

test('MSGR-11.274 N1: a not-found stories.view answer carrying a font, position, duration, link or viewed mark is refused whole; the real not-found and a found story still cross', async () => {
  assert.deepEqual(await view({ ...none }), none, 'control: the empty not-found answer is accepted');
  for (const patch of [{ font: 'display' }, { position: 1 }, { duration: 5000 }, { hasLink: true }, { viewed: true }]) {
    await assert.rejects(view({ ...none, ...patch }), refused, `refused: ${JSON.stringify(patch)}`);
  }
  const v = viewerState({ now: NOW, seed: [stored({ authorAci: mara, timestamp: NOW - hour, body: 'quartz-found' })] });
  assert.deepEqual(await v.call('stories.view', { ref: 'f'.repeat(32), index: 0 }), none, 'the production boundary answers exactly the empty form for an unknown row');
  const found = await v.call('stories.view', { ref: v.stories.list()[0].ref, index: 0 });
  assert.deepEqual([found.found, found.kind, found.body, found.position, found.total, found.duration, found.viewed], [true, 'text', 'quartz-found', 1, 1, 5000, false], 'control: a found story is unchanged');
});

// ---- renderer side (story-viewer.js) -----------------------------------------------------------------------------------------------

const rgba = () => ({ ok: true, view: { width: 1, height: 1, rgba: new Uint8Array([1, 2, 3, 4]) } });
/**
 * The shipped viewer over one row. `gate` (optional {waiting, release, asked}) holds every stories.media ask until released: the page then opens without
 * waiting for idle. `sealed` = the photo's bytes (absent = a controlled transport failure); `fakes.fail` makes a later download fail too.
 */
async function viewing({ stories, sealed = null, reveal = () => true, gate = null, fakes = { fail: false } } = {}) {
  const downloads = [], views = [], host = fakeVideoHost();
  const workspaceIds = ['conversation-avatar', 'conversation-name', 'conversation-verified', 'conversation-timer-line', 'conversation-timer', 'conversation-call',
    'conversation-pinned', 'conversation-pinned-text', 'conversation-pinned-count', 'composer-field', 'details-title'];
  const intercept = async (channel) => { if (channel === 'stories.media') { if (gate) { gate.asked++; await gate.waiting; } } };
  const ui = await loadStoriesUi({ seed: stories, titles, now: NOW, workspaceIds, intercept, viewer: ({ stories: service, clock }) => ({ ...storyViewerBoundary(((one) => () => one)(createStoryViewer({
    stories: () => service, now: () => clock.now, members: () => [{ row: { ref: maraChat, kind: 'direct' }, aci: mara, groupId: null }], video: host.video,
    download: async () => { if (!sealed || fakes.fail) { downloads.push('threw'); throw new Error('controlled transport failure'); } downloads.push('ok'); return Buffer.from(sealed); },
    media: { view: async (bytes) => { views.push(bytes.length); return rgba(); } }, allowed: () => reveal(), open: async () => {}, monotonic: () => 0 }))),
  'attachments.thumbnail': async () => ({ schemaVersion: 1, state: reveal() ? 'none' : 'protected', width: 0, height: 0, rgba: '' }) }) });
  ui.by('story-stage').style = {};
  ui.by('story-stage').getBoundingClientRect = () => ({ left: 100, top: 0, width: 400, height: 700, right: 500, bottom: 700 });
  const painted = [];
  ui.by('story-picture').getContext = () => ({ putImageData: (img) => painted.push([...img.data]), clearRect: () => {} });
  await ui.link();
  ui.click(ui.by('rail-stories'));
  if (gate) await until(() => gate.asked > 0, 'the held stories.media ask reached the gate'); else await ui.idle('Stories opened');
  return { ui, downloads, views, painted };
}
const holdGate = () => { const gate = { asked: 0, release: null, waiting: null }; gate.waiting = new Promise((resolve) => { gate.release = resolve; }); return gate; };
const subtitle = (ui) => ui.by('story-subtitle').textContent;
const currentFill = (ui) => ui.by('story-bars').children.find((b) => b.dataset.state === 'current').children[0];
/** The story's own 5 s timer (the renderer clock has not moved: it is due at 5000; stories.js's poll and the 1 s guard are due at 1000). */
const storyTimer = (ui) => ui.timers.some((t) => !t.cancelled && t.at === 5000);

const photo = (caption = null, link = null, options = {}) => { const p = sealedPhoto(options); return { p, stories: [stored({ authorAci: mara, timestamp: NOW - 2 * hour, attachment: p.pointer, caption, link }),
  stored({ authorAci: mara, timestamp: NOW - hour, body: 'after the photo' })] }; };

test('MSGR-11.274 N2: while a photo is still loading nothing runs: no bar fill, no 5 s timer, not even after a Pause and release; both start at the painted picture', async () => {
  const { p, stories } = photo(), gate = holdGate();
  const { ui, painted } = await viewing({ stories, sealed: p.sealed, gate });
  assert.equal(gate.asked, 1);
  assert.equal(ui.by('story-viewer').dataset.state, 'showing');
  assert.equal(currentFill(ui).className, 'dsv-fill', 'the current bar is empty and not running while the picture loads');
  assert.equal(currentFill(ui).dataset.duration, undefined);
  assert.equal(storyTimer(ui), false, 'no 5 s timer is armed before the picture exists');
  ui.click(ui.by('story-pause')); ui.click(ui.by('story-pause')); // a Pause and its release during the load
  assert.equal(ui.by('story-pause').getAttribute('aria-pressed'), 'false');
  assert.equal(storyTimer(ui), false, 'a release during the load arms no stale 5 s');
  gate.release();
  await ui.idle('the photo answered');
  assert.equal(painted.length, 1, 'the picture is painted');
  assert.equal(currentFill(ui).className, 'dsv-fill ds-run', 'the bar runs from the paint');
  assert.equal(currentFill(ui).dataset.duration, '5000');
  assert.equal(storyTimer(ui), true, 'the timer starts at the paint');
  await ui.elapse(4999);
  assert.equal(subtitle(ui), '2 h ago · 1 of 2', 'the 5 s have not run out yet');
  await ui.elapse(1);
  assert.equal(ui.by('story-body').textContent, 'after the photo', 'the timer expiring (not Pause) moved on');
});

test('MSGR-11.274 N2: a download failure and a decrypt failure each keep their own 5 s from the failure, never from the ask', async () => {
  for (const [name, mismatch, outcome] of [['download', false, ['threw']], ['decrypt', true, ['ok']]]) {
    const { p, stories } = photo(null, null, mismatch ? { digestOf: Buffer.from('another file') } : {}), gate = holdGate();
    const { ui, downloads, views } = await viewing({ stories, sealed: mismatch ? p.sealed : null, gate });
    assert.equal(storyTimer(ui), false, `${name}: nothing armed while the ask is held`);
    gate.release();
    await ui.idle(`${name} failure answered`);
    assert.deepEqual(downloads, outcome, `${name}: the failing step (a transport failure throws at the download, a mismatch only after it)`);
    assert.deepEqual(views, [], `${name}: no plaintext reached the media worker`);
    assert.equal(ui.by('story-viewer').dataset.state, 'failed');
    assert.equal(storyTimer(ui), true, `${name}: the failure's own 5 s is armed`);
    await ui.elapse(4999);
    assert.equal(subtitle(ui), '2 h ago · 1 of 2');
    await ui.elapse(1);
    assert.equal(ui.by('story-body').textContent, 'after the photo', `${name}: 5 s after the failure the next story shows`);
  }
});

test('MSGR-11.274 N2 control: a protection lift that paints the photo again neither redraws the bars nor restarts the 5 s', async () => {
  const { p, stories } = photo();
  let reveal = true;
  const { ui, painted } = await viewing({ stories, sealed: p.sealed, reveal: () => reveal });
  const fill = currentFill(ui);
  assert.equal(painted.length, 1);
  reveal = false; await ui.elapse(1000);
  assert.equal(ui.by('story-picture').hidden, true, 'protected: wiped');
  reveal = true; await ui.elapse(1000);
  assert.equal(painted.length, 2, 'painted again from a fresh ready answer');
  assert.equal(currentFill(ui), fill, 'the same bar node: not redrawn');
  await ui.elapse(2999);
  assert.equal(subtitle(ui), '2 h ago · 1 of 2');
  await ui.elapse(1);
  assert.equal(ui.by('story-body').textContent, 'after the photo', '5 s after the FIRST paint, not after the second');
});

// ---- N3 ------------------------------------------------------------------------------------------------------------------------------

const texts = [stored({ authorAci: mara, timestamp: NOW - 2 * hour, body: 'quartz-one' }), stored({ authorAci: mara, timestamp: NOW - hour, body: 'quartz-two' })];

test('MSGR-11.274 N3: an open More options menu holds the bars (data-held) apart from Pause and the Reply field; closing, Esc or Next releases it', async () => {
  const { ui } = await viewing({ stories: texts });
  const bars = ui.by('story-bars'), held = () => bars.dataset.held, paused = () => bars.dataset.paused;
  assert.equal(held(), undefined, 'running: not held');
  ui.click(ui.by('story-more')); await ui.idle('More options');
  assert.deepEqual([held(), paused(), ui.by('story-pause').getAttribute('aria-pressed')], ['true', undefined, 'false'], 'the menu holds the bars; Pause is not pressed');
  await ui.key('Escape');
  assert.equal(held(), undefined, 'Esc closes the menu and releases the bars');
  ui.click(ui.by('story-more')); await ui.idle('More options');
  ui.click(ui.by('story-more')); await ui.idle('More options again');
  assert.equal(held(), undefined, 'a second click releases them');
  ui.click(ui.by('story-more')); await ui.idle('More options');
  ui.click(ui.by('story-next')); await ui.idle('Next story');
  assert.deepEqual([held(), ui.by('story-menu').hidden], [undefined, true], 'Next closes the menu and releases the bars');
  // The Reply field and the menu are two holds: only releasing both clears it.
  ui.click(ui.by('story-more')); await ui.idle('More options');
  ui.by('story-reply').focus();
  ui.by('story-reply').blur();
  assert.equal(held(), 'true', 'the field\'s blur leaves the open menu\'s hold');
  ui.by('story-reply').focus();
  await ui.key('Escape');
  assert.equal(held(), 'true', 'closing the menu leaves the focused field\'s hold');
  ui.by('story-reply').focus(); // Esc's own focus() of More options moved the fake's focus away; the field has it again
  ui.by('story-reply').blur();
  assert.equal(held(), undefined, 'both released');
  // Pause's own attribute stays Pause's.
  await ui.key(' ');
  assert.deepEqual([paused(), held()], ['true', undefined]);
  const css = await read('src/renderer/story-viewer.css');
  assert.match(css, /\.dsv-bars\[data-held\] \.ds-run\s*\{[^}]*animation-play-state:\s*paused/, 'the stylesheet pauses the running fill while data-held is set');
});

// ---- N4: declined ----------------------------------------------------------------------------------------------------------------

test('MSGR-11.274 N4: the tints, initials() and the tint-from-ref rule stay three IDENTICAL copies; the decline and its reason are in the source', async () => {
  const [viewer, stories, chats] = await Promise.all(['story-viewer.js', 'stories.js', 'chats.js'].map((f) => read(`src/renderer/${f}`)));
  assert.match(viewer, /MSGR-11\.274 nit 4 declined/);
  assert.match(viewer.slice(viewer.indexOf('MSGR-11.274 nit 4 declined'), viewer.indexOf('const say = ')), /no shared module[\s\S]*global[\s\S]*<script>[\s\S]*identical/);
  const pieces = (source) => ({
    tints: /const tints = (\[[^\]]*\]);/.exec(source)?.[1],
    initials: /const initials = \(title\) => \{([\s\S]*?)\n  \};/.exec(source)?.[1],
    rule: /tints\[parseInt\((?:rowRef|ref)\.slice\(-2\), 16\) % tints\.length\] \|\| ''/.exec(source)?.[0].replace(/rowRef/, 'ref'),
  });
  const base = pieces(stories);
  for (const [name, source] of [['story-viewer.js', viewer], ['chats.js', chats]]) {
    const copy = pieces(source);
    assert.ok(base.tints && base.initials && base.rule, 'stories.js carries all three pieces');
    assert.deepEqual(copy, base, `${name} carries byte-identical copies`);
  }
});

// ---- N5 ------------------------------------------------------------------------------------------------------------------------------

/** The failure line stands alone: no caption, text or link chip of the story that failed; the header and the stage's accessible name stay. */
function failureAlone(ui, where) {
  assert.equal(ui.by('story-viewer').dataset.state, 'failed', `${where}: failed`);
  assert.equal(ui.visible(ui.by('story-failure')), true, `${where}: the failure line shows`);
  assert.equal(ui.by('story-failure').textContent, "Couldn't load this story");
  assert.deepEqual([ui.by('story-caption').textContent, ui.by('story-body').textContent, ui.by('story-view-link').hidden], ['', '', true], `${where}: no caption, text or link chip beside it`);
  assert.equal(ui.visible(ui.by('story-picture')), false, `${where}: no picture`);
  assert.deepEqual([ui.by('story-name').textContent, subtitle(ui), ui.by('story-bars').children.length], ['Mara Okafor', '2 h ago · 1 of 2', 2], `${where}: the header stays`);
  assert.equal(ui.by('story-stage').getAttribute('aria-label'), 'Photo, quartz-caption', `${where}: the stage's accessible name stays (MSGR-23.13 AC9)`);
}

test('MSGR-11.274 N5: a photo that fails to download or to decrypt shows the failure line alone, without its caption or link chip', async () => {
  for (const [name, mismatch] of [['download', false], ['decrypt', true]]) {
    const { p, stories } = photo('quartz-caption', 'https://example.org/rally', mismatch ? { digestOf: Buffer.from('another file') } : {});
    const { ui } = await viewing({ stories, sealed: mismatch ? p.sealed : null });
    failureAlone(ui, name);
    await ui.elapse(5000);
    assert.equal(ui.by('story-body').textContent, 'after the photo', `${name}: it still moves on 5 s later`);
    assert.equal(ui.by('story-view-link').hidden, true, 'the next story (no link) keeps the chip hidden');
  }
});

test('MSGR-11.274 N5: a painted photo whose re-ask then fails shows the failure line alone too', async () => {
  const { p, stories } = photo('quartz-caption', 'https://example.org/rally'), fakes = { fail: false };
  let reveal = true;
  const { ui, painted } = await viewing({ stories, sealed: p.sealed, reveal: () => reveal, fakes });
  assert.deepEqual([painted.length, ui.by('story-caption').textContent, ui.by('story-view-link').hidden], [1, 'quartz-caption', false], 'control: the painted photo has its caption and link');
  reveal = false; await ui.elapse(1000);
  reveal = true; fakes.fail = true; await ui.elapse(1000);
  failureAlone(ui, 're-ask');
});

// ---- N6: stories.ts row() ---------------------------------------------------------------------------------------------------------

/** How many createHmac calls `work` makes (node:crypto patched for its duration; syncBuiltinESMExports updates stories.ts's live binding). */
async function hmacs(work) {
  const real = crypto.createHmac;
  let n = 0;
  crypto.createHmac = (...args) => { n++; return real(...args); };
  syncBuiltinESMExports();
  try { await work(); } finally { crypto.createHmac = real; syncBuiltinESMExports(); }
  return n;
}
const at = (n) => NOW - n * hour;
const rowSeed = () => [
  ...[1, 2, 3, 4].map((n) => stored({ authorAci: mara, timestamp: at(n), body: `mara-${n}` })),
  ...[5, 6, 7].map((n) => stored({ authorAci: ines, timestamp: at(n), body: `ines-${n}` })),
  ...[8, 9].map((n) => stored({ authorAci: ines, groupId: tenants, timestamp: at(n), body: `tenants-${n}` })),
  stored({ authorAci: mara, timestamp: NOW - 25 * hour, body: 'expired' }),
];

test('MSGR-11.274 N6: row() costs no HMAC for a listed row and one per DISTINCT row key (not per story) for a ref it does not know; output unchanged', async () => {
  const gets = { direct: 0 };
  const direct = new (class extends Map { get(key) { gets.direct++; return super.get(key); } })(titles.direct);
  const s = storyState({ seed: rowSeed(), now: NOW, titles: { direct, groups: titles.groups } });
  const listed = s.stories.list();
  assert.deepEqual(listed.map((r) => r.name).sort(), ['Ines Vidal', 'Mara Okafor', 'Tenants Union']);
  for (const row of listed) assert.equal(await hmacs(() => s.stories.row(row.ref)), 0, `${row.name}: a viewer row opened from the list HMACs nothing`);
  const cold = storyState({ seed: rowSeed(), now: NOW, titles });
  assert.equal(await hmacs(() => cold.stories.row('0'.repeat(32))), 3, 'a ref the memo lacks costs the 3 distinct row keys, not the 9 stories');
  assert.equal(await hmacs(() => cold.stories.row('0'.repeat(32))), 0, 'asked again: remembered');
  // Output equivalence (the base's contract).
  const maraRow = s.stories.row(listed.find((r) => r.name === 'Mara Okafor').ref), group = s.stories.row(listed.find((r) => r.name === 'Tenants Union').ref);
  assert.deepEqual([maraRow.name, maraRow.group, maraRow.stories.map((e) => e.timestamp)], ['Mara Okafor', false, [4, 3, 2, 1].map(at)], 'oldest first, the expired story excluded');
  assert.deepEqual([group.name, group.group, group.stories.map((e) => e.body ?? e.text.body)], ['Tenants Union', true, ['tenants-9', 'tenants-8']]);
  assert.equal(s.stories.row('1'.repeat(32)), null, 'an unknown ref');
  assert.equal(s.stories.row(7), null, 'a non-string ref');
  // The cost that stays (declined): one story read and one titles lookup per call.
  const real = s.store.get; let reads = 0;
  s.store.get = (...args) => { reads++; return real(...args); };
  gets.direct = 0;
  const ref = listed.find((r) => r.name === 'Ines Vidal').ref;
  s.stories.row(ref); const first = reads; reads = 0;
  s.stories.row(ref);
  assert.equal(reads, first, 'the same store reads on every call');
  assert.equal(first, 10 + 1, 'every stored story record and the Stories switch, per call: unchanged by the memo');
  assert.equal(gets.direct, 2, 'one titles lookup per call');
  s.store.get = real;
  // A store change (here: the switch off) still answers null, and the memo does not resurrect it.
  await s.stories.setEnabled(false);
  assert.equal(s.stories.row(ref), null, 'disabled');
  const source = await read('src/main/stories.ts');
  assert.match(source, /MSGR-11\.274 nit 6 \(part\) declined/);
});
