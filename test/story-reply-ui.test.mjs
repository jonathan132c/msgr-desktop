// MSGR-23.7-DESKTOP (tests named MSGR-23.7 ACn): the story viewer's Reply field and React buttons through the shipped markup and the
// verbatim ui.js + settings-nav.js + stories.js + story-viewer.js over the PRODUCTION dispatcher, stories-viewer-boundary.ts, stories-viewer.ts
// and stories.ts (fixtures/stories/stories-ui.mjs, its `viewer` option; the renderer's timers keep their delays on a virtual clock). The ONE fake is
// the reply service behind the viewer (it records what the renderer asked and answers a state word): the main-process path to the relay is
// test/story-reply.test.mjs's. The measured geometry (44 / 40 px, radius 22 / 20, the focus ring, Tab under real input, held progress) is
// `npm run layout`'s (test/layout/stories-viewer.mjs); the Electron-only claim that a focused field is not typed an `r` is named there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadStoriesUi } from './fixtures/stories/stories-ui.mjs';
import { stored } from './fixtures/stories/viewer.mjs';
import { fakeVideoHost } from './fixtures/stories/video-host.mjs';
import { createStoryViewer } from '../dist/main/stories-viewer.js';
import { storyViewerBoundary } from '../dist/main/stories-viewer-boundary.js';

const hour = 3_600_000, NOW = 1_800_000_000_000;
const mara = '00000000-0000-4000-8000-000000000001';
const titles = { direct: new Map([[mara, 'Mara Okafor']]), groups: new Map() };
const maraChat = 'c'.repeat(32);
const seed = [stored({ authorAci: mara, timestamp: NOW - 3 * hour, body: 'quartz-one', viewed: true }), stored({ authorAci: mara, timestamp: NOW - 2 * hour, body: 'First tomatoes of the year.' }),
  stored({ authorAci: mara, timestamp: NOW - hour, body: 'quartz-three' })];
const heart = '❤️';

/** `answer`: the reply service's state word (or a function of its kind, to hold a call in flight); `canReply`: its gate. */
async function viewing({ canReply = true, answer = 'queued' } = {}) {
  const sent = [];
  const replies = { canReply: () => canReply,
    reply: async (story, text) => { sent.push(['reply', story.authorAci, story.timestamp, text]); return typeof answer === 'function' ? answer('reply') : answer; },
    react: async (story, emoji) => { sent.push(['react', story.authorAci, story.timestamp, emoji]); return typeof answer === 'function' ? answer('react') : answer; } };
  const workspaceIds = ['conversation-avatar', 'conversation-name', 'conversation-verified', 'conversation-timer-line', 'conversation-timer', 'conversation-call',
    'conversation-pinned', 'conversation-pinned-text', 'conversation-pinned-count', 'composer-field', 'details-title'];
  const ui = await loadStoriesUi({ seed, titles, now: NOW, workspaceIds, viewer: ({ stories: service, clock }) => ({ ...storyViewerBoundary(((one) => () => one)(createStoryViewer({
    stories: () => service, now: () => clock.now, members: () => [{ row: { ref: maraChat, kind: 'direct', title: 'Mara Okafor' }, aci: mara, groupId: null }],
    download: async () => { throw new Error('no media'); }, media: { view: async () => { throw new Error('no media'); } }, allowed: () => true, open: async () => {}, monotonic: () => 0, replies: () => replies, video: fakeVideoHost().video }))), // MSGR-23.25 made the playback host required
  'attachments.thumbnail': async () => ({ schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '' }) }) });
  ui.by('story-stage').style = {};
  ui.by('story-stage').getBoundingClientRect = () => ({ left: 100, top: 0, width: 400, height: 700, right: 500, bottom: 700 });
  await ui.link();
  ui.click(ui.by('rail-stories')); await ui.idle('Stories opened');
  const field = ui.by('story-reply'), buttons = ui.by('story-reply-bar').children.slice(1);
  return { ui, sent, field, buttons };
}
const subtitle = (ui) => ui.by('story-subtitle').textContent;
const calls = (ui, channel) => ui.calls.filter((c) => c.channel === channel);
const enter = (ui, field, extra = {}) => ui.fire(field, 'keydown', { key: 'Enter', isComposing: false, shiftKey: false, ...extra });
/** The same Enter without waiting for the bridge to go idle (a reply held in flight never lets it): the event runs, then the microtasks and one macrotask turn. */
const enterNow = async (field, extra = {}) => {
  const event = { type: 'keydown', target: field, key: 'Enter', isComposing: false, isTrusted: true, defaultPrevented: false, preventDefault() {}, ...extra };
  for (const fn of field.listeners.keydown ?? []) fn(event);
  await new Promise((resolve) => setImmediate(resolve));
};
const turn = () => new Promise((resolve) => setImmediate(resolve));

test('MSGR-23.7 AC1: R focuses the Reply field and does not type an r into it; an untrusted R, Ctrl / Meta / Alt + R or R in a dialog change nothing', async () => {
  const { ui, field } = await viewing();
  assert.equal(ui.by('story-viewer').dataset.state, 'showing');
  for (const [name, extra] of [['untrusted', { untrusted: true }], ['Ctrl', { ctrlKey: true }], ['Meta', { metaKey: true }], ['Alt', { altKey: true }]]) {
    assert.equal((await ui.key('r', extra)).defaultPrevented, false, `${name} + R is not the viewer's`);
    assert.notEqual(ui.document.activeElement, field, `${name} + R left the focus alone`);
  }
  const compose = ui.dom.element('section', { id: 'story-compose' }); compose.hidden = false; ui.body.appendChild(compose);
  await ui.key('R');
  assert.notEqual(ui.document.activeElement, field, 'R with the New story dialog open is that dialog\'s');
  compose.hidden = true;
  const event = await ui.key('r');
  assert.equal(event.defaultPrevented, true, 'preventDefault keeps the r itself out of the field');
  assert.equal(ui.document.activeElement, field);
  assert.equal(field.value, '', 'nothing typed');
  await ui.key('R', { target: field });
  assert.equal(ui.document.activeElement, field, 'R typed into the field is the field\'s own key');
});

test('MSGR-23.7 AC1: Enter sends ONE stories.reply carrying the text and the opaque story ref; the field clears once it queued', async () => {
  const { ui, sent, field } = await viewing();
  await ui.key('r');
  field.value = 'Count me in';
  await enter(ui, field);
  assert.deepEqual(calls(ui, 'stories.reply').map((c) => [c.payload.text, /^[0-9a-f]{32}$/.test(c.payload.storyRef), Object.keys(c.payload)]), [['Count me in', true, ['storyRef', 'text']]],
    'exactly one call: the opaque ref and the text, no aci or timestamp');
  assert.deepEqual(sent, [['reply', mara, NOW - 2 * hour, 'Count me in']], 'the main process resolved the ref to Mara\'s second story');
  assert.equal(field.value, '', 'a queued reply clears the field');
  assert.equal(ui.by('story-live').textContent, 'Reply sent');
  assert.equal(ui.by('story-reply-bar').getAttribute('aria-busy'), null);
});

test('MSGR-23.7 AC1 boundaries: blank text, Enter while composing (IME), Shift / Ctrl / Meta + Enter and an untrusted Enter send nothing; a second Enter in flight sends nothing', async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { ui, field, sent } = await viewing({ answer: () => held.then(() => 'queued') });
  await ui.key('r');
  for (const value of ['', '   \n ']) { field.value = value; await enter(ui, field); }
  field.value = 'Count me in';
  for (const extra of [{ isComposing: true }, { shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { isTrusted: false }]) await enter(ui, field, extra);
  assert.equal(calls(ui, 'stories.reply').length, 0, 'none of them sent');
  await enterNow(field);
  assert.equal(ui.by('story-reply-bar').getAttribute('aria-busy'), 'true', 'one reply in flight');
  await enterNow(field); await enterNow(field);
  assert.equal(calls(ui, 'stories.reply').length, 1, 'a second Enter while one is in flight sends nothing');
  release(); await ui.idle('reply settled');
  assert.equal(sent.length, 1);
  assert.equal(field.value, '');
});

test('MSGR-23.7 AC1: an unsupported or unavailable answer keeps the text and says so; waiting and held clear it with their own words', async () => {
  for (const [state, cleared, words] of [['unsupported', false, "Couldn't send your reply"], ['unavailable', false, "Couldn't send your reply"], ['waiting', true, 'Reply will send when you are online'],
    ['held', true, 'Reply held until the safety number is accepted']]) {
    const { ui, field } = await viewing({ answer: state });
    await ui.key('r'); field.value = 'Count me in'; await enter(ui, field);
    assert.equal(field.value === '', cleared, state);
    assert.equal(ui.by('story-live').textContent, words, state);
  }
});

test('MSGR-23.7 AC3: each trusted click on a React button sends exactly one stories.react with its emoji; an untrusted click, or a second one in flight, sends none', async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { ui, buttons, sent } = await viewing({ answer: (kind) => (kind === 'react' ? held.then(() => 'queued') : 'queued') });
  assert.deepEqual(buttons.map((b) => [b.getAttribute('aria-label'), b.dataset.emoji, b.textContent]), [['React ❤️', heart, heart], ['React 😂', '😂', '😂'], ['React 🔥', '🔥', '🔥']]);
  ui.click(buttons[0], { untrusted: true }); await ui.idle('untrusted click');
  assert.equal(calls(ui, 'stories.react').length, 0);
  ui.click(buttons[0]); await turn();
  ui.click(buttons[1]); await turn(); // a second click while the first is in flight
  assert.equal(calls(ui, 'stories.react').length, 1, 'one in flight at a time');
  release(); await ui.idle('settled');
  for (const b of buttons.slice(1)) { ui.click(b); await ui.idle(`react ${b.dataset.emoji}`); }
  assert.deepEqual(calls(ui, 'stories.react').map((c) => c.payload.emoji), [heart, '😂', '🔥']);
  assert.deepEqual(sent.map((s) => [s[0], s[3]]), [['react', heart], ['react', '😂'], ['react', '🔥']]);
  assert.equal(calls(ui, 'stories.react').every((c) => Object.keys(c.payload).join() === 'storyRef,emoji'), true);
  assert.equal(ui.by('story-live').textContent, 'Reacted 🔥');
});

test('MSGR-23.7 AC5: progress stops while the field has focus and resumes on blur with exactly what was left; no timer runs meanwhile', async () => {
  const { ui, field } = await viewing();
  await ui.elapse(2000);
  await ui.key('r');
  assert.equal(ui.by('story-bars').dataset.held, 'true', 'the running bar is held (CSS pauses it)');
  const views = calls(ui, 'stories.view').length, armed = ui.timers.filter((t) => !t.cancelled && t.fn.toString().includes('next')).length;
  await ui.elapse(10_000);
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'no advance over 10 s while focused');
  assert.equal(calls(ui, 'stories.view').length, views, 'no stories.view for the next story');
  assert.equal(armed, 0, 'no advance timer was armed');
  field.blur(); await ui.idle('blur');
  assert.equal(ui.by('story-bars').dataset.held, undefined, 'the hold is released');
  await ui.elapse(2999);
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'the 3 s that were left have not run out');
  await ui.elapse(1);
  assert.equal(subtitle(ui), '1 h ago · 3 of 3', 'then it advanced exactly once');
});

test('MSGR-23.7 AC5: focus hold is apart from the explicit Space pause: blur after a Space pause does NOT resume; a hidden page stays held through a blur', async () => {
  const { ui, field } = await viewing();
  await ui.key(' ');
  await ui.key('r'); field.blur(); await ui.idle('blur');
  assert.equal(ui.by('story-pause').getAttribute('aria-pressed'), 'true', 'still the user\'s pause');
  await ui.elapse(10_000);
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'blur resumed nothing');
  await ui.key(' ');
  await ui.elapse(2000);
  await ui.key('r');
  await ui.visibility(true); await ui.visibility(false);
  await ui.elapse(10_000);
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'a page hidden and shown again is still held while the field has focus');
  assert.equal(ui.by('story-bars').dataset.held, 'true');
  field.blur(); await ui.idle('blur');
  await ui.elapse(2999);
  assert.equal(subtitle(ui), '2 h ago · 2 of 3');
  await ui.elapse(1);
  assert.equal(subtitle(ui), '1 h ago · 3 of 3', 'the banked 3 s ran out after the blur');
});

test('MSGR-23.7 AC5 regression: Space, arrows and M typed in the field neither pause, navigate nor mute; a click on the field or the bar never navigates the stage', async () => {
  const { ui, field, buttons } = await viewing();
  await ui.key('r');
  for (const k of [' ', 'ArrowLeft', 'ArrowRight', 'm', 'M']) {
    const event = await ui.key(k, { target: field });
    assert.equal(event.defaultPrevented, false, `${JSON.stringify(k)} typed in the field is the field's`);
  }
  assert.equal(ui.by('story-pause').getAttribute('aria-pressed'), 'false');
  assert.equal(subtitle(ui), '2 h ago · 2 of 3');
  for (const node of [field, ui.by('story-reply-bar'), buttons[0]]) await ui.fire(node, 'click', { clientX: 100 + 300 });
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'a right-side click on the field, the bar or a React button moved no story');
  await ui.fire(field, 'keydown', { key: 'Escape' });
  assert.notEqual(ui.document.activeElement, field, 'Esc leaves the field');
  assert.equal(ui.body.dataset.view, 'stories', 'and does not close the viewer');
  assert.equal(ui.by('story-viewer').dataset.state, 'showing');
});

test('MSGR-23.7 AC5: the hint row reads "R reply" between "M mute" and "Esc close"; Tab order is the field then ❤️, 😂, 🔥 after the stage controls, each reachable', async () => {
  const { ui } = await viewing();
  const hint = (n) => { const keys = n.children.map((k) => k.textContent).join(' '); return `${keys} ${n.textContent.slice(0, -keys.length).trim()}`; };
  assert.deepEqual(ui.by('story-hints').children.map(hint), ['← → previous / next', 'Space pause', 'M mute', 'R reply', 'Esc close']);
  assert.deepEqual(ui.by('story-hints').children[3].children.map((k) => k.tagName), ['KBD']);
  const tabbable = ui.dom.all(ui.by('story-stage')).filter((n) => ['BUTTON', 'INPUT'].includes(n.tagName) && n.getAttribute('tabindex') === null);
  assert.deepEqual(tabbable.map((n) => n.id || n.getAttribute('aria-label')).slice(-4), ['story-reply', 'React ❤️', 'React 😂', 'React 🔥'], 'DOM order: the stage controls, then the field and the three buttons');
  assert.equal(ui.by('story-reply').tagName, 'INPUT');
  assert.equal(ui.by('story-reply').getAttribute('type'), 'text');
  assert.equal(ui.by('story-reply').getAttribute('aria-keyshortcuts'), 'R');
});

test('MSGR-23.7 AC1: the placeholder is main\'s "Reply to <first name>…"; without a reply path the field and the buttons are disabled, and R does nothing', async () => {
  const on = await viewing();
  assert.equal(on.field.placeholder, 'Reply to Mara…');
  assert.equal(on.field.getAttribute('aria-label'), 'Reply to Mara');
  assert.equal(on.field.disabled, false);
  assert.deepEqual(on.buttons.map((b) => b.disabled), [false, false, false]);
  const off = await viewing({ canReply: false });
  assert.equal(off.field.disabled, true);
  assert.deepEqual(off.buttons.map((b) => b.disabled), [true, true, true]);
  assert.equal(off.ui.by('story-reply-bar').dataset.disabled, 'true');
  await off.ui.key('r');
  assert.notEqual(off.ui.document.activeElement, off.field, 'R does not focus a disabled field');
});

test('MSGR-23.7 AC1: a story change clears the typed text; going back to Chats empties the field and the hold', async () => {
  const { ui, field } = await viewing();
  await ui.key('r'); field.value = 'half a thought';
  field.blur(); await ui.idle('blur');
  await ui.key('ArrowRight');
  assert.equal(field.value, '', 'the next story starts with an empty field');
  await ui.key('r'); field.value = 'again';
  await ui.key('Escape', { target: ui.body });
  assert.equal(field.value, '', 'closing the viewer clears it');
  assert.equal(ui.by('story-bars').dataset.held, undefined);
});

test('MSGR-23.7 AC5 / design: the reply row\'s values are the artboard\'s, in the viewer\'s ONE theme file, and its focus ring is the stage ink', async () => {
  const css = await readFile(new URL('../src/renderer/story-viewer.css', import.meta.url), 'utf8');
  for (const [name, value] of [['--dsv-reply-height', '44px'], ['--dsv-reply-radius', '22px'], ['--dsv-reply-border', 'rgba(255, 255, 255, .35)'], ['--dsv-reply-line', '1px'], ['--dsv-reply-inset', '12px'],
    ['--dsv-reply-bottom', '14px'], ['--dsv-reply-gap', '8px'], ['--dsv-reply-pad', '16px'], ['--dsv-reply-size', '.875rem'], ['--dsv-reply-placeholder', 'rgba(255, 255, 255, .7)'],
    ['--dsv-react', '40px'], ['--dsv-react-radius', '20px'], ['--dsv-react-fill', 'rgba(255, 255, 255, .12)'], ['--dsv-react-size', '1.125rem']]) {
    assert.match(css, new RegExp(`${name}: ${value.replace(/[().]/g, '\\$&')};`), `${name}: ${value}`);
  }
  assert.match(css, /\.dsv-bars\[data-held\] \.ds-run/, 'the held bars pause');
  assert.match(css, /\.dsv-reply-field:focus-visible, \.dsv-react:focus-visible \{ outline: var\(--ws-focus-ring\) solid var\(--dsv-stage-ink\); outline-offset: var\(--ws-focus-ring\); \}/);
  assert.match(css, /#story-viewer:not\(\[data-kind="text"\]\) \.dsv-text \{ top: auto; bottom: var\(--dsv-media-text-bottom\); \}/, 'a photo / video caption clears the bar');
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /<span><kbd>M<\/kbd> mute<\/span><span><kbd>R<\/kbd> reply<\/span><span><kbd>Esc<\/kbd> close<\/span>/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'no raw hex colour in the viewer\'s theme file');
});
