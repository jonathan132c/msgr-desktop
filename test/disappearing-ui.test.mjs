// MSGR-14.9-DESKTOP through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js + timer.js in one vm
// context (fixtures/chats/chats-ui.mjs `timer: true`, via fixtures/search/search-ui.mjs), answered through the production
// dispatcher by the REAL disappearing service over the real message path (fixtures/disappearing/state.mjs). Measured, not
// presence-only: the exact chats.setTimer / settings.setDefaultTimer calls (none for a synthetic click), focus after each step,
// aria-expanded / aria-checked, the one live-region announcement, the system row COUNTED in the DOM, and an expired row's very
// node leaving #transcript on the re-derive. Each wait is on its own signal (the bridge going idle, the controlled timers).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ALICE, GROUP, disappearingFixture } from './fixtures/disappearing/state.mjs';
import * as disappearingApi from '../dist/main/disappearing.js';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';

const STALL_MS = 20_000;
const textOf = (n) => (n.dataset.kind === 'system' ? n.children[0] : (n.className === 'msg-own' ? n : n.children[0]).children[0]).textContent;
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
// A namespace import: the MSGR-11.109-DESKTOP pre-fix run (fixtures/disappearing/prefix-red.mjs) builds the base, whose module
// lacks presetLabels / defaultTimerText, and must reach each case instead of failing at module load.
const { sweepIntervalMs, timerPresets, systemRowText } = disappearingApi;
const presetLabels = disappearingApi.presetLabels ?? [], defaultTimerText = disappearingApi.defaultTimerText ?? (() => '');

async function timing(d, call = d.call) {
  const view = await loadSearchUi({ call }, { timer: true });
  assert.ok(view.timerLoaded, 'timer.js ran');
  await view.rendered(1);
  const t = view.by('transcript'), button = view.by('conversation-timer-button'), menu = view.by('timer-menu');
  const open = async (title) => { const loads = view.signals.transcript.length; view.row(title).click(); await view.until(() => view.signals.transcript.length > loads, `${title} opened`, STALL_MS); await view.idle(); };
  const calls = (channel) => view.calls.filter((c) => c.channel === channel).map((c) => JSON.parse(c.payload));
  /** Fires the controlled timers (the transcript re-derive, timer.js's poll) until `ok`, bounded and named. */
  const rederive = async (ok, name) => {
    for (let i = 0; i < 10 && !ok(); i++) { await view.until(() => view.timers.length > 0, `${name}: a timer armed`, STALL_MS); view.tick(); await view.idle(); }
    assert.ok(ok(), name);
  };
  return { view, t, button, menu, open, calls, rederive };
}

test('AC2 the header: the timer line and the button for a direct chat; only a TRUSTED choice sends ONE chats.setTimer, says it once and adds ONE system row', async () => {
  const d = await disappearingFixture();
  try {
    const c = await timing(d);
    await c.open(ALICE);
    assert.deepEqual([c.button.hidden, c.view.by('conversation-timer-line').hidden, c.view.by('conversation-timer').textContent], [false, false, 'disappears after 1 hour']);
    c.button.click();
    assert.deepEqual([c.menu.hidden, c.button.getAttribute('aria-expanded')], [true, 'false'], 'a synthetic click opens nothing');
    c.button.dispatch('click', { isTrusted: true });
    assert.deepEqual([c.menu.hidden, c.button.getAttribute('aria-expanded')], [false, 'true']);
    const items = c.menu.children;
    assert.deepEqual(items.map((b) => b.textContent), ['Off', '30 seconds', '5 minutes', '1 hour', '8 hours', '1 day', '1 week', '4 weeks']);
    assert.deepEqual(items.map((b) => b.getAttribute('aria-checked')), ['false', 'false', 'false', 'true', 'false', 'false', 'false', 'false']);
    assert.equal(c.view.focused(), items[3], 'focus on the current timer');
    items[1].click();
    await c.view.idle();
    assert.deepEqual(c.calls('chats.setTimer'), [], 'a synthetic choice sends nothing');
    items[2].dispatch('click', { isTrusted: true });
    await c.view.idle(); await d.f.settled('timer set from the UI');
    assert.deepEqual(c.calls('chats.setTimer'), [{ ref: await d.f.ref(ALICE), seconds: 300 }]);
    assert.deepEqual([c.menu.hidden, c.view.focused()], [true, c.button], 'closed, focus back on the button');
    assert.deepEqual(c.view.announced.filter((a) => a.region === 'timer-live').map((a) => a.text), ['Disappearing messages set to 5 minutes']);
    await c.rederive(() => c.t.children.some((n) => n.dataset.kind === 'system'), 'the system row is shown');
    assert.deepEqual(c.t.children.filter((n) => n.dataset.kind === 'system').map(textOf), ['Disappearing messages set to 5 minutes'], 'exactly one system row');
    const row = c.t.children.find((n) => n.dataset.kind === 'system');
    assert.deepEqual([row.className, row.getAttribute('role'), row.dataset.quotable, row.children.length], ['msg-system', 'note', 'false', 2], 'text nodes only, no actions');
    await c.rederive(() => c.view.by('conversation-timer').textContent === 'disappears after 5 minutes', 'the header line follows');
  } finally { await d.cleanup(); }
});

test('AC2 Escape closes the timer menu with focus measured back on the button, sending nothing', async () => {
  const d = await disappearingFixture();
  try {
    const c = await timing(d);
    await c.open(ALICE);
    c.button.dispatch('click', { isTrusted: true });
    const focused = c.view.focused();
    c.view.key(focused, 'ArrowDown');
    assert.equal(c.view.focused(), c.menu.children[4], 'arrows move');
    c.view.key(c.view.focused(), 'Escape');
    assert.deepEqual([c.menu.hidden, c.view.focused(), c.button.getAttribute('aria-expanded')], [true, c.button, 'false']);
    assert.deepEqual(c.calls('chats.setTimer'), []);
  } finally { await d.cleanup(); }
});

test('AC2 Settings > Disappearing messages: the presets as radios, the synced default checked; only a trusted choice sends ONE settings.setDefaultTimer', async () => {
  const d = await disappearingFixture();
  try {
    const c = await timing(d), section = c.view.by('timers'), options = c.view.by('timers-options');
    await c.view.until(() => !section.hidden, 'the section shows once a default is synced', STALL_MS);
    const current = Number(section.dataset.default), radios = options.children;
    assert.equal(radios.length, 8);
    assert.deepEqual(radios.filter((b) => b.getAttribute('aria-checked') === 'true').map((b) => Number(b.dataset.seconds)), [current]);
    const target = radios.find((b) => Number(b.dataset.seconds) !== current && b.dataset.seconds === '604800') ?? radios[0];
    target.click();
    await c.view.idle();
    assert.deepEqual(c.calls('settings.setDefaultTimer'), [], 'a synthetic click sends nothing');
    target.dispatch('click', { isTrusted: true });
    await c.view.idle(); await d.f.settled('default set from the UI');
    assert.deepEqual(c.calls('settings.setDefaultTimer'), [{ seconds: Number(target.dataset.seconds) }]);
    assert.equal(c.view.by('timers-status').textContent, `New chats: ${target.textContent}`);
    await c.rederive(() => target.getAttribute('aria-checked') === 'true', 'the new default is checked');
  } finally { await d.cleanup(); }
});

test('AC1 while running: an expired row\'s very node leaves #transcript on the re-derive after the scheduler\'s tick; the live row keeps its node', async () => {
  const d = await disappearingFixture();
  try {
    const T0 = d.f.h.clock.now;
    await d.fromAlice(d.textDoc(T0, 'gone soon', { expireTimerSeconds: 60 }), d.textDoc(T0 + 1, 'stays'));
    const c = await timing(d);
    await c.open(ALICE);
    const gone = c.t.children.find((n) => textOf(n) === 'gone soon'), kept = c.t.children.find((n) => textOf(n) === 'stays');
    assert.ok(gone && kept);
    await d.advance(sweepIntervalMs);
    await c.rederive(() => gone.parentNode === null, 'the expired node was removed');
    assert.deepEqual(c.t.children.map(textOf), ['stays']);
    assert.equal(c.t.children[0], kept, 'the live row is the same node (reconciled, not rebuilt)');
  } finally { await d.cleanup(); }
});

// ---- MSGR-11.109-DESKTOP: the seven review nits, each through the same production UI path. ----

/** The trusted keydown the user's own key press is (the fixture's key() is script-made). */
const press = (node, key, init = {}) => node.dispatch('keydown', { key, isTrusted: true, ...init });

test('MSGR-11.109 AC2: the header menu opens under its trigger, end-aligned (measured from the button\'s rect); the shipped CSS takes it out of the flow', async () => {
  const d = await disappearingFixture();
  try {
    const c = await timing(d);
    await c.open(ALICE);
    c.button.getBoundingClientRect = () => ({ left: 1180, right: 1220, top: 12, bottom: 52, width: 40, height: 40 });
    c.menu.offsetWidth = 200; c.menu.offsetHeight = 300;
    c.button.dispatch('click', { isTrusted: true });
    assert.equal(c.menu.hidden, false);
    assert.deepEqual([c.menu.style.left, c.menu.style.top], ['1020px', '52px'], 'right edge on the trigger\'s right edge, top on its bottom');
    c.view.key(c.view.focused(), 'Escape');
    // Near the window's left edge it is kept inside the window rather than following the trigger off-screen.
    c.button.getBoundingClientRect = () => ({ left: 110, right: 150, top: 12, bottom: 52, width: 40, height: 40 });
    c.button.dispatch('click', { isTrusted: true });
    assert.deepEqual([c.menu.style.left, c.menu.style.top], ['0px', '52px']);
    const css = await read('src/renderer/workspace.css');
    assert.match(css, /\n\.timer-menu \{ position: fixed; z-index: 3; margin: 0; \}\n/, 'positioned like .reaction-bar / .quote-menu');
    assert.doesNotMatch(css, /\.timer-menu \{ margin: var\(--space-2\) var\(--space-6\) 0; \}/, 'no longer a block in the conversation flow');
  } finally { await d.cleanup(); }
});

test('MSGR-11.109 AC3: a chat switch through the real row click shows the destination\'s KNOWN timer line before its two chats.timer answers; a late answer for the previous chat never paints', async () => {
  const d = await disappearingFixture();
  try {
    const held = []; let hold = false;
    // Deferred IPC: while `hold`, each chats.timer call waits until the test releases it, then gets the REAL dispatcher answer.
    const call = (channel, payload) => (hold && channel === 'chats.timer'
      ? new Promise((resolve, reject) => { held.push({ payload, go: () => d.call(channel, payload).then(resolve, reject) }); }) : d.call(channel, payload));
    const group = await d.call('chats.timer', { ref: await d.f.ref(GROUP) });
    assert.ok(group.found && group.seconds > 0 && group.seconds !== 3600, 'the controlled group has its own non-zero timer');
    const c = await timing(d, call), lineNode = c.view.by('conversation-timer-line'), text = c.view.by('conversation-timer');
    const shows = () => [lineNode.hidden, text.textContent];
    await c.open(ALICE);
    assert.deepEqual(shows(), [false, 'disappears after 1 hour']);
    await c.open(GROUP);
    assert.deepEqual(shows(), [false, `disappears after ${group.label}`]);
    hold = true;
    c.view.row(ALICE).click();
    assert.deepEqual(shows(), [false, 'disappears after 1 hour'], 'shown at once from what Alice\'s chat last answered, not cleared');
    await c.view.until(() => held.length === 2, 'the switch asked chats.timer twice (the chat, then the default)', STALL_MS);
    assert.deepEqual(held.map((h) => h.payload.ref === ''), [false, true]);
    c.view.row(GROUP).click();
    assert.deepEqual(shows(), [false, `disappears after ${group.label}`], 'the group\'s own known line while Alice\'s answers are still out');
    await c.view.until(() => held.length === 4, 'the second switch asked twice too', STALL_MS);
    // Alice's two answers land first (late, for the previous chat): each delivered, then every continuation run.
    await Promise.all(held.splice(0, 2).map((h) => h.go()));
    await new Promise(setImmediate);
    assert.deepEqual(shows(), [false, `disappears after ${group.label}`], 'Alice\'s late answers never paint over the selected group');
    hold = false;
    for (const h of held.splice(0)) h.go();
    await c.view.idle();
    assert.deepEqual(shows(), [false, `disappears after ${group.label}`]);
    assert.equal(c.view.row(ALICE).dataset.timer, 'disappears after 1 hour', 'each row keeps only its own chat\'s line');
  } finally { await d.cleanup(); }
});

test('MSGR-11.109 AC4: the Settings radiogroup roves one tabindex 0; trusted arrows / Home / End move AND select through the click\'s one settings.setDefaultTimer, persisted', async () => {
  const d = await disappearingFixture();
  try {
    const c = await timing(d), section = c.view.by('timers'), options = c.view.by('timers-options'), status = c.view.by('timers-status');
    await c.view.until(() => !section.hidden, 'the section shows once a default is synced', STALL_MS);
    const radios = () => options.children, tabs = () => radios().map((b) => b.tabIndex), checked = () => radios().map((b) => b.getAttribute('aria-checked'));
    const at = () => radios().findIndex((b) => b.getAttribute('aria-checked') === 'true');
    assert.equal(radios().length, 8);
    assert.deepEqual(tabs(), radios().map((_b, i) => (i === at() ? 0 : -1)), 'one roving tabindex: the checked radio');
    const step = async (key, want) => {
      const before = c.calls('settings.setDefaultTimer').length, from = radios().find((b) => b.tabIndex === 0);
      const event = press(from, key);
      assert.equal(event.defaultPrevented, true, `${key} is the group's own`);
      const target = radios()[want];
      assert.deepEqual([c.view.focused(), tabs(), checked()], [target, radios().map((_b, i) => (i === want ? 0 : -1)), radios().map((_b, i) => String(i === want))], `${key} moved and checked`);
      await c.view.idle(); await d.f.settled(`${key} default`);
      assert.deepEqual(c.calls('settings.setDefaultTimer').slice(before), [{ seconds: Number(target.dataset.seconds) }], `${key}: exactly one call`);
      assert.equal(status.textContent, defaultTimerText(Number(target.dataset.seconds)), 'the main process\'s sentence');
      assert.equal((await d.call('chats.timer', { ref: '' })).defaultSeconds, Number(target.dataset.seconds), 'persisted through the production boundary');
      assert.deepEqual(tabs(), radios().map((_b, i) => (i === want ? 0 : -1)), 'still roving after the repaint');
    };
    assert.equal(at(), 6, 'the synced default (MSGR-7.4-IOS vector: 1 week) is checked');
    await step('ArrowRight', 7);
    await step('ArrowDown', 0); // wraps
    await step('End', 7);
    await step('ArrowLeft', 6);
    await step('ArrowUp', 5);
    await step('Home', 0);
    await step('ArrowLeft', 7); // wraps
    await step('ArrowRight', 0); // wraps
    const sends = c.calls('settings.setDefaultTimer').length, focus = c.view.focused();
    c.view.key(radios()[0], 'ArrowRight');
    await c.view.idle();
    assert.deepEqual([c.calls('settings.setDefaultTimer').length, c.view.focused(), at()], [sends, focus, 0], 'a script-made key moves and sends nothing');
    // The click path is unchanged and is the same update.
    radios()[3].dispatch('click', { isTrusted: true });
    await c.view.idle(); await d.f.settled('click default');
    assert.deepEqual(c.calls('settings.setDefaultTimer').slice(sends), [{ seconds: Number(radios()[3].dataset.seconds) }]);
  } finally { await d.cleanup(); }
});

test('MSGR-11.109 AC5: Tab and Shift+Tab leaving the menu close it without taking the key; arrows, Home, End, Escape and an outside click still work, each alone', async () => {
  const d = await disappearingFixture();
  try {
    const c = await timing(d), expanded = () => c.button.getAttribute('aria-expanded');
    await c.open(ALICE);
    for (const shiftKey of [false, true]) {
      c.button.dispatch('click', { isTrusted: true });
      const item = c.view.focused();
      assert.deepEqual([c.menu.hidden, expanded()], [false, 'true']);
      const event = press(item, 'Tab', { shiftKey });
      assert.deepEqual([c.menu.hidden, expanded(), event.defaultPrevented], [true, 'false', false], `${shiftKey ? 'Shift+' : ''}Tab closes, the platform moves focus on`);
      assert.notEqual(c.view.focused(), c.button, 'focus is not pulled back to the button');
    }
    c.button.dispatch('click', { isTrusted: true });
    const items = c.menu.children;
    c.view.key(c.view.focused(), 'Home'); assert.equal(c.view.focused(), items[0]);
    c.view.key(c.view.focused(), 'ArrowUp'); assert.equal(c.view.focused(), items[7], 'wraps up');
    c.view.key(c.view.focused(), 'ArrowDown'); assert.equal(c.view.focused(), items[0], 'wraps down');
    c.view.key(c.view.focused(), 'End'); assert.equal(c.view.focused(), items[7]);
    assert.equal(c.menu.hidden, false, 'moving keeps it open');
    c.view.key(c.view.focused(), 'Escape');
    assert.deepEqual([c.menu.hidden, c.view.focused(), expanded()], [true, c.button, 'false'], 'Escape: closed, focus on the button');
    c.button.dispatch('click', { isTrusted: true });
    c.view.by('details-title').dispatch('click');
    assert.deepEqual([c.menu.hidden, expanded()], [true, 'false'], 'an outside click closes it');
    assert.deepEqual(c.calls('chats.setTimer'), [], 'none of these sends anything');
  } finally { await d.cleanup(); }
});

test('MSGR-11.109 AC6: the rendered options and both announcements are disappearing.ts\'s own values through the live dispatcher; relayed values are rendered as given', async () => {
  const d = await disappearingFixture();
  try {
    const c = await timing(d), section = c.view.by('timers');
    await c.open(ALICE);
    await c.view.until(() => !section.hidden, 'the section shows', STALL_MS);
    c.button.dispatch('click', { isTrusted: true });
    const view = (list) => list.map((b) => [Number(b.dataset.seconds), b.textContent]);
    const canonical = timerPresets.map((s, i) => [s, presetLabels[i]]);
    assert.equal(canonical.length, 8);
    assert.deepEqual(view(c.menu.children), canonical, 'the header menu');
    assert.deepEqual(view(c.view.by('timers-options').children), canonical, 'the Settings radios');
    c.menu.children[0].dispatch('click', { isTrusted: true });
    await c.view.idle(); await d.f.settled('off');
    assert.deepEqual(c.view.announced.filter((a) => a.region === 'timer-live').map((a) => a.text), [systemRowText(0)]);
    c.view.by('timers-options').children[5].dispatch('click', { isTrusted: true });
    await c.view.idle(); await d.f.settled('default');
    assert.equal(c.view.by('timers-status').textContent, defaultTimerText(86400));
  } finally { await d.cleanup(); }
  // The renderer follows what the main process answers, not a table of its own: relayed values (here marked) render verbatim.
  const e = await disappearingFixture();
  try {
    const mark = async (channel, payload) => { const a = await e.call(channel, payload);
      return channel === 'chats.timer' ? { ...a, presetLabels: a.presetLabels.split('\n').map((l) => `[${l}]`).join('\n') }
        : channel === 'chats.setTimer' ? { ...a, announcement: `<${a.announcement}>` } : a; };
    const c = await timing(e, mark);
    await c.open(ALICE);
    c.button.dispatch('click', { isTrusted: true });
    assert.deepEqual(c.menu.children.map((b) => b.textContent), presetLabels.map((l) => `[${l}]`));
    c.menu.children[1].dispatch('click', { isTrusted: true });
    await c.view.idle(); await e.f.settled('marked');
    assert.deepEqual(c.view.announced.filter((a) => a.region === 'timer-live').map((a) => a.text), [`<${systemRowText(30)}>`]);
  } finally { await e.cleanup(); }
});

test('MSGR-11.109 AC7: Settings says the recipient\'s countdown starts on receipt (the sender\'s on send), never on read', async () => {
  const html = await read('src/renderer/index.html');
  const copy = html.match(/<p>For you the countdown starts[^<]*<\/p>/)?.[0] ?? '';
  assert.equal(copy, '<p>For you the countdown starts when you send; for them, when they receive it. Timers under 1 day are never backed up.</p>');
  assert.equal(html.includes('when they read it'), false);
});
