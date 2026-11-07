// MSGR-14.9-DESKTOP through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js + timer.js in one vm
// context (fixtures/chats/chats-ui.mjs `timer: true`, via fixtures/search/search-ui.mjs), answered through the production
// dispatcher by the REAL disappearing service over the real message path (fixtures/disappearing/state.mjs). Measured, not
// presence-only: the exact chats.setTimer / settings.setDefaultTimer calls (none for a synthetic click), focus after each step,
// aria-expanded / aria-checked, the one live-region announcement, the system row COUNTED in the DOM, and an expired row's very
// node leaving #transcript on the re-derive. Each wait is on its own signal (the bridge going idle, the controlled timers).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALICE, disappearingFixture } from './fixtures/disappearing/state.mjs';
import { sweepIntervalMs } from '../dist/main/disappearing.js';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';

const STALL_MS = 20_000;
const textOf = (n) => (n.dataset.kind === 'system' ? n.children[0] : (n.className === 'msg-own' ? n : n.children[0]).children[0]).textContent;

async function timing(d) {
  const view = await loadSearchUi({ call: d.call }, { timer: true });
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
