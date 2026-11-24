// MSGR-16.1-DESKTOP AC2 through the production UI: the verbatim ui.js + chats.js + privacy.js in one vm context
// (fixtures/chats/chats-ui.mjs `privacy: true`), answered through the production dispatcher by the REAL privacy service over the
// real message path (fixtures/privacy/state.mjs). Measured, not presence-only: aria-checked / the shown values follow the
// CONVERGED state (incl. a change synced from the phone, never a value assumed after a click), the exact privacy.set calls
// (none for a synthetic event), focus after each keyboard step, and what the screen-reader model ANNOUNCES (#privacy-live:
// once per state change, never on an unchanged re-read). Each wait is on its own signal (the bridge going idle, the timers).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { phone, privacyFixture } from './fixtures/privacy/state.mjs';

const STALL_MS = 20_000;
async function screen(p) {
  const view = await loadChatsUi((channel, payload) => p.call(channel, JSON.parse(JSON.stringify(payload))), { privacy: true });
  assert.ok(view.privacyLoaded, 'privacy.js ran');
  const section = view.by('privacy');
  await view.until(() => Number(section.dataset.reads ?? 0) >= 1, 'the first answer painted', STALL_MS);
  await view.idle();
  const calls = () => view.calls.filter((c) => c.channel === 'privacy.set').map((c) => JSON.parse(c.payload));
  const said = () => view.announced.filter((a) => a.region === 'privacy-live').map((a) => a.text);
  /** One poll: every armed timer fires its own callback (privacy.js's re-read among them), then the bridge settles. */
  const poll = async () => { await view.until(() => view.timers.length > 0, 'a timer armed', STALL_MS); view.tick(); await view.idle(); };
  const shown = () => ({ rr: view.by('privacy-rr').getAttribute('aria-checked'), ti: view.by('privacy-ti').getAttribute('aria-checked'),
    number: view.by('privacy-number-value').textContent, find: view.by('privacy-find-value').textContent });
  return { view, section, calls, said, poll, shown };
}

test('MSGR-16.1 AC2 the screen shows the EFFECTIVE synced state once synced, and announces nothing on the first paint or an unchanged re-read', async () => {
  const p = await privacyFixture();
  try {
    const s = await screen(p);
    assert.deepEqual([s.view.by('privacy-synced').hidden, s.view.by('privacy-unsynced').hidden, s.section.dataset.state], [false, true, 'synced']);
    assert.deepEqual(s.shown(), { rr: 'false', ti: 'true', number: 'My contacts', find: 'Nobody' });
    await s.poll(); await s.poll();
    assert.deepEqual(s.said(), [], 'nothing changed, nothing said');
    assert.deepEqual(s.calls(), []);
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC2 a switch: a synthetic click sends nothing; a trusted activation sends ONE privacy.set, aria-checked follows the answer, said ONCE', async () => {
  const p = await privacyFixture();
  try {
    const s = await screen(p), rr = s.view.by('privacy-rr');
    rr.click();
    await s.view.idle();
    assert.deepEqual([s.calls(), rr.getAttribute('aria-checked')], [[], 'false'], 'an untrusted event writes nothing');
    rr.dispatch('click', { isTrusted: true });
    await s.view.idle(); await p.settled('set from the UI');
    assert.deepEqual(s.calls(), [{ setting: 'readReceipts', value: 'on' }]);
    assert.equal(rr.getAttribute('aria-checked'), 'true');
    assert.equal((await p.status()).readReceipts, true, 'the effective state the screen shows');
    await s.poll(); await s.poll();
    assert.deepEqual(s.said(), ['Read receipts on'], 'one announcement, not repeated by re-reads');
  } finally { await p.cleanup(); }
});

for (const key of ['Enter', ' ']) test(`MSGR-16.1 AC2 native switch keyboard activation (${JSON.stringify(key)}) makes exactly one write; synthetic keys make none`, async () => {
  const p = await privacyFixture();
  try {
    const s = await screen(p), rr = s.view.by('privacy-rr');
    s.view.activateButton(rr, key, false); await s.view.idle();
    assert.deepEqual(s.calls(), [], 'synthetic keyboard events cannot write');
    s.view.activateButton(rr, key); await s.view.idle(); await p.settled('keyboard switch');
    assert.deepEqual(s.calls(), [{ setting: 'readReceipts', value: 'on' }]);
    assert.equal(rr.getAttribute('aria-checked'), 'true');
    assert.deepEqual(s.said(), ['Read receipts on']);
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC2 becoming visible refreshes immediately and unchanged polls do not rewrite the live region', async () => {
  const p = await privacyFixture();
  try {
    const s = await screen(p), live = s.view.by('privacy-live');
    s.view.setHidden(true);
    await p.phoneChanges([phone.privacy(p.f.h.clock.now + 1, { readReceipts: true })]);
    s.view.setHidden(false); await s.view.idle();
    assert.equal(s.shown().rr, 'true', 'visibility refresh does not wait for the poll timer');
    const text = live.textContent, announcements = s.said();
    await s.poll(); await s.poll();
    assert.equal(live.textContent, text);
    assert.deepEqual(s.said(), announcements, 'no repeated write/announcement for an unchanged effective state');
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC2 a change made on the phone flips aria-checked and the shown value here on the next re-read, said once', async () => {
  const p = await privacyFixture();
  try {
    const s = await screen(p);
    const T = p.f.h.clock.now;
    await p.f.h.phoneSends([phone.privacy(T + 1, { readReceipts: true, typingIndicators: false }), phone.number(T + 2, { numberVisibility: 'everyone', findByNumber: 'everyone' })]);
    await p.settled('phone changes');
    assert.deepEqual(s.shown(), { rr: 'false', ti: 'true', number: 'My contacts', find: 'Nobody' }, 'not before the re-read');
    await s.poll();
    assert.deepEqual(s.shown(), { rr: 'true', ti: 'false', number: 'Everyone', find: 'Everyone' });
    await s.poll();
    assert.deepEqual(s.said(), ['Read receipts on. Typing indicators off. Who can see my number: Everyone. Who can find me by number: Everyone']);
    assert.deepEqual(s.calls(), [], 'the screen sent nothing back');
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC2 a number row by keyboard: opens on a trusted activation with focus on the current choice, arrows rove, Escape returns focus sending nothing, a trusted choice sends ONE privacy.set', async () => {
  const p = await privacyFixture();
  try {
    const s = await screen(p), row = s.view.by('privacy-number'), options = s.view.by('privacy-number-options');
    assert.deepEqual(options.children.map((o) => [o.textContent, o.getAttribute('role'), o.getAttribute('aria-checked')]),
      [['Everyone', 'radio', 'false'], ['My contacts', 'radio', 'true'], ['Nobody', 'radio', 'false']]);
    row.click();
    assert.equal(options.hidden, true, 'a synthetic activation opens nothing');
    assert.equal(s.view.privacyDisplay(options), 'none', 'shipped CSS hides the collapsed grid');
    s.view.activateButton(row, 'Enter');
    assert.deepEqual([options.hidden, row.getAttribute('aria-expanded'), s.view.focused()], [false, 'true', options.children[1]]);
    assert.equal(s.view.privacyDisplay(options), 'grid', 'expanded choices render using the timer layout');
    s.view.key(options.children[1], 'ArrowDown');
    assert.equal(s.view.focused(), options.children[2]);
    assert.deepEqual(options.children.map((o) => o.tabIndex), [-1, -1, 0], 'roving tabindex');
    s.view.key(options.children[2], 'Escape');
    assert.deepEqual([options.hidden, row.getAttribute('aria-expanded'), s.view.focused()], [true, 'false', row]);
    assert.equal(s.view.privacyDisplay(options), 'none', 'Escape removes the grid from layout');
    row.dispatch('click', { isTrusted: true });
    options.children[0].click();
    await s.view.idle();
    assert.deepEqual(s.calls(), [], 'a synthetic choice sends nothing');
    s.view.activateButton(options.children[0], ' ');
    await s.view.idle(); await p.settled('number set from the UI');
    assert.deepEqual(s.calls(), [{ setting: 'numberVisibility', value: 'everyone' }]);
    assert.deepEqual([options.hidden, s.view.focused(), s.shown().number], [true, row, 'Everyone']);
    assert.equal(s.view.privacyDisplay(options), 'none', 'selection collapses the grid');
    assert.deepEqual(s.said(), ['Who can see my number: Everyone']);
    // Choosing the value already in force sends nothing.
    row.dispatch('click', { isTrusted: true });
    options.children[0].dispatch('click', { isTrusted: true });
    await s.view.idle();
    assert.equal(s.calls().length, 1);
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC2 both number choosers: shipped CSS hides collapsed choices outside workspace, including after Escape and switching rows', async () => {
  const p = await privacyFixture();
  try {
    const s = await screen(p), css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
    const withoutHideRule = css.replace(/\.privacy-options\[hidden\]\s*\{[^}]*\}/g, '');
    const pairs = ['privacy-number', 'privacy-find'].map((id) => [s.view.by(id), s.view.by(`${id}-options`)]);
    for (const [row, options] of pairs) {
      assert.equal(s.view.workspace.contains(options), false, 'workspace hidden rules cannot hide these Settings controls');
      assert.deepEqual([options.hidden, row.getAttribute('aria-expanded'), s.view.privacyDisplay(options)], [true, 'false', 'none']);
      assert.equal(s.view.privacyDisplay(options, withoutHideRule), 'grid', 'negative control: the inherited author grid overrides the UA hidden default');
      s.view.activateButton(row, 'Enter');
      assert.deepEqual([row.getAttribute('aria-expanded'), s.view.privacyDisplay(options)], ['true', 'grid']);
      s.view.key(s.view.focused(), 'Escape');
      assert.deepEqual([row.getAttribute('aria-expanded'), s.view.privacyDisplay(options), s.view.focused()], ['false', 'none', row]);
    }
    s.view.activateButton(pairs[0][0], 'Enter');
    s.view.activateButton(pairs[1][0], 'Enter');
    assert.deepEqual(pairs.map(([row, options]) => [row.getAttribute('aria-expanded'), s.view.privacyDisplay(options)]),
      [['false', 'none'], ['true', 'grid']], 'opening the second row removes the first grid from layout');
    assert.deepEqual(s.calls(), [], 'opening, switching and Escape never change a setting');
  } finally { await p.cleanup(); }
});
