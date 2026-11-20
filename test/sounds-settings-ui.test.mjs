// MSGR-20.6-DESKTOP: Settings > Sounds through the production renderer. The shipped index.html settings page (fixtures/settings/
// dom.mjs) and the built dist/renderer/sounds-settings.js run verbatim in a vm context (fixtures/settings/settings-ui.mjs) over
// the harness's storage as window.localStorage (fixtures/sounds/sounds-ui.mjs memoryStorage(); the SAME object handed to a
// second load is the window reload). The checkbox state is MEASURED (its checked property), never inferred from markup.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadSettingsUi } from './fixtures/settings/settings-ui.mjs';
import { memoryStorage, throwingStorage } from './fixtures/sounds/sounds-ui.mjs';

const load = (storage) => loadSettingsUi({ scripts: ['settings-nav.js', 'sounds-settings.js'], storage });
/** The user's trusted change: the platform flips checked, then fires change. */
const change = (ui, on, { untrusted = false } = {}) => {
  const toggle = ui.by('sounds-toggle');
  toggle.checked = on;
  ui.dom.dispatch(toggle, 'change', { isTrusted: !untrusted });
};

test('MSGR-20.6 AC1 the Sounds row sits next to Linked devices: a Message sounds checkbox with its note, shown with Settings', async () => {
  const ui = await load(memoryStorage());
  const section = ui.by('sounds'), toggle = ui.by('sounds-toggle');
  assert.equal(section.parentNode, ui.by('devices').parentNode, 'a sibling of the Linked devices region');
  const siblings = section.parentNode.children;
  assert.equal(siblings.indexOf(section), siblings.indexOf(ui.by('devices')) + 1, 'directly after Linked devices');
  assert.deepEqual([toggle.localName, toggle.getAttribute('type'), toggle.parentNode.localName, toggle.parentNode.textContent],
    ['input', 'checkbox', 'label', 'Message sounds'], 'a checkbox labelled Message sounds');
  assert.equal(ui.by(toggle.getAttribute('aria-describedby')).textContent, 'Play a sound for messages you send and receive');
  assert.equal(ui.visible(toggle), true, 'shown in the settings view');
});

test('MSGR-20.6 AC1 a fresh profile shows the checkbox checked; unchecked, it stays unchecked after the window reloads', async () => {
  const storage = memoryStorage();
  const first = await load(storage);
  assert.equal(first.by('sounds-toggle').checked, true, 'fresh profile: on');
  assert.equal(storage.writes, 0, 'showing Settings writes nothing');
  change(first, false);
  assert.deepEqual(storage.entries(), { 'msgr-sounds': 'off' }, 'the trusted uncheck is stored at once');
  const reloaded = await load(storage);
  assert.equal(reloaded.by('sounds-toggle').checked, false, 'after the reload: still unchecked');
  change(reloaded, true);
  assert.deepEqual(storage.entries(), {}, 'checking it again removes the key');
  assert.equal((await load(storage)).by('sounds-toggle').checked, true, 'and a further reload shows it checked');
});

test('MSGR-20.6 AC1 a script-made change stores nothing; a refused storage still shows the default and never a false off', async () => {
  const storage = memoryStorage();
  const ui = await load(storage);
  change(ui, false, { untrusted: true });
  assert.equal(storage.writes, 0, 'an untrusted change writes nothing');
  assert.equal((await load(storage)).by('sounds-toggle').checked, true, 'so the reload still shows on');
  const refused = await load(throwingStorage());
  assert.equal(refused.by('sounds-toggle').checked, true, 'a throwing storage reads as the default: on');
  change(refused, false);
  assert.equal(refused.by('sounds-toggle').checked, true, 'a refused write shows what is stored (on), never an off sounds.js would not honor');
});

test('MSGR-20.6 the Sounds card shows only in the settings view: hidden on the link screen before linking and in the workspace', async () => {
  const ui = await loadSettingsUi({ scripts: ['settings-nav.js', 'sounds-settings.js'], storage: memoryStorage(), view: 'link' });
  const section = ui.by('sounds');
  assert.equal(section.hasAttribute('data-settings-only'), true, 'gated like the other Settings-only sections');
  assert.equal(ui.visible(section), false, 'the link screen (the default before linking) shows no Sounds card');
  ui.setView('settings');
  await ui.idle('the settings view applied');
  assert.equal(ui.visible(section), true, 'shown once Settings is the view');
  ui.setView('workspace');
  await ui.idle('the workspace view applied');
  assert.equal(ui.visible(section), false, 'hidden again outside Settings');
});

test('MSGR-20.6 a refused storage write is said in the Sounds status line; a stored change clears it', async () => {
  const refused = await load(throwingStorage());
  const status = refused.by('sounds-status');
  assert.deepEqual([status.getAttribute('role'), status.getAttribute('aria-live')], ['status', 'polite'], 'one always-present polite status region');
  assert.equal(status.textContent, '', 'nothing said before a change');
  change(refused, false);
  assert.equal(refused.by('sounds-toggle').checked, true, 'the box shows what is stored');
  assert.equal(status.textContent, 'Could not save this setting on this computer. Message sounds stay on.', 'the refused write is said');
  const storage = memoryStorage();
  const ok = await load(storage);
  change(ok, false);
  assert.equal(ok.by('sounds-status').textContent, '', 'a stored change says nothing');
  ok.by('sounds-status').textContent = 'stale';
  change(ok, true);
  assert.equal(ok.by('sounds-status').textContent, '', 'and clears an earlier failure line');
});

test('MSGR-20.6 AC3 sounds-settings.js holds only its one storage key: no bridge, network or logging; it is in the lint list', async () => {
  const source = await readFile(new URL('../src/renderer/sounds-settings.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /console\.|window\.msgr|invoke\(|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|innerHTML/);
  assert.deepEqual([...source.matchAll(/(\w+)\.textContent\s*=(?!=)/g)].map((m) => m[1]), ['status'], 'text written only to the #sounds-status line');
  assert.deepEqual([...source.matchAll(/localStorage\.(\w+)\(([^,)]*)/g)].map((m) => [m[1], m[2]]).sort(),
    [['getItem', 'key'], ['removeItem', 'key'], ['setItem', 'key']], 'only getItem / setItem / removeItem of its key');
  assert.match(source, /const key = 'msgr-sounds';/);
  const { scripts } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  for (const file of ['src/renderer/sounds-settings.js', 'test/sounds-settings-ui.test.mjs']) assert.match(scripts.lint, new RegExp(`node --check ${file.replace(/\./g, '\\.')}( |$)`), file);
});
