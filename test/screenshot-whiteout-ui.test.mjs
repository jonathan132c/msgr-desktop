// MSGR-33.12-DESKTOP AC2 (renderer): the production src/renderer/screenshot-lock.js verbatim over the fake DOM (fixtures/screenshot-policy/ui.mjs)
// with a scripted bridge answering screenshots.status shielded true / false. The white cover shows while a PROTECTED chat is open and the window
// is blurred or a screenshot key is held, ends only on an explicit event (focus, key up) or an answer / selection saying the chat is not
// protected (never on a timer), and never shows for an unprotected chat. The fake DOM does no layout: this proves presence, DOM order, hidden
// state and the CSSOM top it sets; the cover's painted box and colour in a live window are a named gap (docs/manual-tests.md, attended).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadScreenshotUi } from './fixtures/screenshot-policy/ui.mjs';

const REF = 'a'.repeat(32), OTHER = 'b'.repeat(32), PREVIEW = 'c'.repeat(32);
const status = (extra = {}) => ({ schemaVersion: 1, found: true, kind: 'direct', required: false, settable: true, locked: false, lockTitle: '', lockBody: '', banner: '', revision: 1, shielded: false, ...extra });
/** A page whose bridge answers `current.value` (a function of the request when it is one). */
const page = (current, options) => loadScreenshotUi(async (channel, payload) => {
  if (channel !== 'screenshots.status') return { schemaVersion: 1, done: false, state: 'unavailable', note: '' };
  return typeof current.value === 'function' ? current.value(payload) : current.value;
}, options);
const sections = (ui) => [ui.conversation, ...ui.columns.children.filter((c) => c !== ui.conversation)];
const coversOf = (section) => section.children.filter((c) => c.className === 'screenshot-whiteout');
const allCovers = (ui) => sections(ui).flatMap(coversOf);
const states = (ui) => allCovers(ui).map((c) => c.dataset.state);
const PRINT = { key: 'PrintScreen', code: 'PrintScreen' };
const shortcut = (code) => ({ key: code === 'KeyS' ? 's' : code.slice(-1), code, metaKey: true, shiftKey: true });
const SHORTCUTS = ['Digit3', 'Digit4', 'Digit5', 'KeyS'];

test('MSGR-33.12 AC2 (2a, 2b): a protected chat blurs to a white cover and the window\'s focus removes it', async () => {
  const current = { value: status({ shielded: true }) }, ui = await page(current);
  assert.notEqual(ui.source, '', 'screenshot-lock.js exists');
  await ui.choose(REF);
  assert.deepEqual(states(ui), ['none'], 'focused: no cover'); assert.equal(ui.columns.dataset.whiteout, 'off');
  await ui.blur();
  const [cover] = allCovers(ui);
  assert.equal(cover.dataset.state, 'shown'); assert.equal(cover.hidden, false); assert.equal(ui.columns.dataset.whiteout, 'on');
  assert.equal(cover.getAttribute('aria-hidden'), 'true'); assert.equal(cover.tagName, 'DIV');
  await ui.focus();
  assert.equal(cover.dataset.state, 'none'); assert.equal(cover.hidden, true); assert.equal(ui.columns.dataset.whiteout, 'off');
});

test('MSGR-33.12 AC2 (2c, 2d): a PrintScreen keydown shows the cover and its keyup removes it', async () => {
  const ui = await page({ value: status({ shielded: true }) });
  await ui.choose(REF);
  await ui.key('keydown', PRINT);
  assert.deepEqual(states(ui), ['shown']);
  await ui.key('keyup', PRINT);
  assert.deepEqual(states(ui), ['none']);
  await ui.key('keydown', { key: '', code: 'PrintScreen' }); assert.deepEqual(states(ui), ['shown']);
  await ui.key('keyup', { key: '', code: 'PrintScreen' }); assert.deepEqual(states(ui), ['none']);
});

test('MSGR-33.12 AC2 (2e): Meta+Shift+3 / 4 / 5 / S show the cover and their keyup (or a modifier\'s) removes it; other chords and bare keys do not', async () => {
  const ui = await page({ value: status({ shielded: true }) });
  await ui.choose(REF);
  for (const code of SHORTCUTS) {
    await ui.key('keydown', shortcut(code)); assert.deepEqual(states(ui), ['shown'], `${code} down`);
    await ui.key('keyup', shortcut(code)); assert.deepEqual(states(ui), ['none'], `${code} up`);
    await ui.key('keydown', shortcut(code)); assert.deepEqual(states(ui), ['shown']);
    await ui.key('keyup', { key: 'Meta', code: 'MetaLeft', shiftKey: true }); assert.deepEqual(states(ui), ['none'], `${code}: releasing Meta ends it`);
  }
  for (const init of [{ key: 's', code: 'KeyS' }, { key: '3', code: 'Digit3' }, { key: 'a', code: 'KeyA', metaKey: true, shiftKey: true }, { key: '3', code: 'Digit3', metaKey: true }, { key: 'Shift', code: 'ShiftLeft', shiftKey: true }]) {
    await ui.key('keydown', init); assert.deepEqual(states(ui), ['none'], JSON.stringify(init));
  }
});

test('MSGR-33.12 AC2 (2f): an unprotected chat never shows the cover, whatever blurs or is pressed', async () => {
  const ui = await page({ value: status({ shielded: false }) });
  await ui.choose(REF);
  let shown = 0;
  const check = () => { shown += states(ui).filter((s) => s === 'shown').length + allCovers(ui).filter((c) => c.hidden === false).length; assert.equal(ui.columns.dataset.whiteout, 'off'); };
  await ui.blur(); check();
  await ui.key('keydown', PRINT); check(); await ui.key('keyup', PRINT); check();
  for (const code of SHORTCUTS) { await ui.key('keydown', shortcut(code)); check(); await ui.key('keyup', shortcut(code)); check(); }
  await ui.focus(); check();
  assert.equal(shown, 0, 'the cover was never shown');
});

test('MSGR-33.12 AC2: a LOCKED chat (Linux; locked, never shielded) shows its card and no cover on blur or PrintScreen', async () => {
  const ui = await page({ value: status({ locked: true, lockTitle: 'This computer can\'t block screenshots', lockBody: 'Mara only shares this chat with devices that block screenshots.', shielded: false }) });
  await ui.choose(REF);
  await ui.blur(); await ui.key('keydown', PRINT);
  assert.equal(ui.by('screenshot-lock-card').hidden, false); assert.deepEqual(states(ui).filter((s) => s === 'shown'), []);
});

test('MSGR-33.12 AC2 (2g): the cover is created once per open column, sits after the header in DOM order, starts below the header and never covers it', async () => {
  const ui = await page({ value: status({ shielded: true }) });
  await ui.choose(REF);
  const head = ui.by('conversation-head');
  for (let i = 0; i < 3; i++) { await ui.blur(); await ui.focus(); }
  await ui.blur();
  const covers = coversOf(ui.conversation);
  assert.equal(covers.length, 1, 'created once, never duplicated');
  const at = ui.conversation.children.indexOf(covers[0]);
  assert.ok(at > ui.conversation.children.indexOf(head), 'after the header in document order');
  for (const id of ['transcript', 'screenshot-banner', 'composer']) assert.ok(ui.conversation.children.indexOf(ui.by(id)) >= 0 && ui.by(id).parentNode === covers[0].parentNode, `${id} shares the covered column`);
  assert.equal(covers[0].style.top, `${head.offsetTop + head.offsetHeight}px`, 'its top is the header\'s bottom edge');
  assert.equal(head.hidden, false); assert.equal(covers[0].parentNode, ui.conversation); assert.notEqual(covers[0], head);
  assert.equal(covers[0].textContent, '', 'it holds no content');
  for (const id of ['transcript', 'composer']) assert.equal(ui.by(id).hidden, false, `${id} is never hidden or moved by the cover`);
});

test('MSGR-33.12 AC2 (2h): the cover ends only on an explicit event, never on a timer; a poll that still says protected keeps it', async () => {
  const ui = await page({ value: status({ shielded: true }) });
  await ui.choose(REF);
  const armed = ui.armed();
  await ui.blur();
  assert.equal(ui.armed(), armed, 'showing the cover arms no timer');
  for (let i = 0; i < 5; i++) { await ui.tick(); assert.deepEqual(states(ui), ['shown'], `poll ${i + 1}`); }
  await ui.key('keydown', PRINT); await ui.focus();            // focus is an explicit end of both the blur and a held key
  assert.deepEqual(states(ui), ['none']);
  await ui.key('keyup', PRINT); assert.deepEqual(states(ui), ['none']);
});

test('MSGR-33.12 AC2 (2i): switching to an unprotected chat while blurred removes the cover at once, before main answers', async () => {
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  const ui = await page({ value: async (payload) => { if (payload.ref === OTHER) await gate; return status({ shielded: payload.ref === REF }); } });
  await ui.choose(REF); await ui.blur();
  assert.deepEqual(states(ui), ['shown']);
  const row = ui.select(OTHER); await row.dispatch('click');   // the click only; main has not answered yet
  assert.deepEqual(states(ui), ['none'], 'gone at the click');
  release(); await ui.settle();
  assert.deepEqual(states(ui), ['none']); assert.equal(ui.columns.dataset.whiteout, 'off');
  await ui.choose(REF);                                         // back to the protected chat: the answer brings it back
  assert.deepEqual(states(ui), ['shown']);
});

test('MSGR-33.12 AC2: an answer that says the chat is no longer protected removes the cover; an unreadable answer keeps the last state', async () => {
  const current = { value: status({ shielded: true }) }, ui = await page(current);
  await ui.choose(REF); await ui.blur();
  current.value = { garbage: true }; await ui.tick();
  assert.deepEqual(states(ui), ['shown'], 'an unreadable answer never invents an unprotected chat');
  current.value = { ...status(), shielded: undefined }; await ui.tick();
  assert.deepEqual(states(ui), ['shown'], 'an answer without the REQUIRED shielded flag is unreadable');
  current.value = status({ shielded: false }); await ui.tick();
  assert.deepEqual(states(ui), ['none']);
});

test('MSGR-33.12 AC2: the report carries {ref, open} (the other columns\' chats, at most three, never the selected one) and every open column gets its own cover', async () => {
  const seen = [], ui = await page({ value: (payload) => { seen.push(payload); return status({ shielded: true }); } });
  ui.openColumns([PREVIEW, OTHER, REF, PREVIEW, 'd'.repeat(32), 'e'.repeat(32)]);
  await ui.choose(REF);
  assert.deepEqual(seen.at(-1), { ref: REF, open: [PREVIEW, OTHER, 'd'.repeat(32)].join(' ') }, 'distinct, not the selected chat, three at most');
  ui.openColumns([PREVIEW]); await ui.tick();
  assert.deepEqual(seen.at(-1), { ref: REF, open: PREVIEW });
  await ui.blur();
  assert.equal(allCovers(ui).length, 2); assert.deepEqual(states(ui), ['shown', 'shown']);
  for (const section of sections(ui)) assert.equal(coversOf(section).length, 1);
  const preview = ui.columns.children.find((c) => c !== ui.conversation);
  assert.equal(coversOf(preview)[0].style.top, '56px'); assert.ok(preview.children.indexOf(coversOf(preview)[0]) > 0, 'after its header');
  ui.openColumns([]); await ui.tick();
  assert.deepEqual(seen.at(-1), { ref: REF, open: '' }); assert.deepEqual(states(ui), ['shown']);
});

test('MSGR-33.12 AC2: with no chat selected the report is still sent once while protection was on (so main turns it off), then nothing more', async () => {
  const seen = [], ui = await page({ value: (payload) => { seen.push(payload); return payload.ref === '' ? status({ found: false, kind: '', settable: false, shielded: false }) : status({ shielded: true }); } });
  await ui.choose(REF); await ui.blur();
  for (const row of ui.rows.children) row.setAttribute('aria-selected', 'false');
  await ui.tick();
  assert.deepEqual(seen.at(-1), { ref: '', open: '' }); assert.deepEqual(states(ui), ['none']);
  const n = seen.length; await ui.tick(); await ui.tick();
  assert.equal(seen.length, n, 'nothing shown and nothing protected: no more reports');
});

test('MSGR-33.12 AC2: a window that starts blurred covers a protected chat as soon as main says so, and a plain focus removes it', async () => {
  const ui = await page({ value: status({ shielded: true }) }, { focused: false });
  await ui.choose(REF);
  assert.deepEqual(states(ui), ['shown']);
  await ui.focus(); assert.deepEqual(states(ui), ['none']);
});

test('MSGR-33.12 AC2: the cover is opaque white over the column below its header, reuses no content, and the script adds no global and no new channel', async () => {
  const css = await readFile(new URL('../src/renderer/screenshot-lock.css', import.meta.url), 'utf8'), js = await readFile(new URL('../src/renderer/screenshot-lock.js', import.meta.url), 'utf8');
  const rule = css.match(/\.screenshot-whiteout\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(rule, /position:\s*absolute/); assert.match(rule, /background:\s*var\(--light-color-surface\)/); assert.match(rule, /opacity:\s*1\b/); assert.match(rule, /pointer-events:\s*none/);
  assert.match(css, /\.columns > \.column\s*\{\s*position:\s*relative/);
  assert.deepEqual([...js.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]).sort(), ['screenshots.set', 'screenshots.status']);
  assert.equal(/\bwindow\.[A-Za-z_]+\s*=[^=]/.test(js), false, 'no global assigned');
});

test('MSGR-33.12 review 2: the full-window image viewer (fixed, outside #columns, painted over the column covers) is hidden while a cover is on', async () => {
  const css = await readFile(new URL('../src/renderer/screenshot-lock.css', import.meta.url), 'utf8');
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8'), ws = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  // The premise: #viewer is a fixed full-window overlay that comes after #columns, so a column's cover cannot sit above it.
  assert.match(ws, /\.viewer\s*\{[^}]*position:\s*fixed/); assert.ok(html.indexOf('id="viewer"') > html.indexOf('id="columns"'));
  const rule = css.match(/body:has\(#columns\[data-whiteout="on"\]\)\s+#viewer\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(rule, /visibility:\s*hidden/, 'the viewer is hidden while #columns says the cover is on');
});
