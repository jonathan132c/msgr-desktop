// MSGR-16.12-DESKTOP AC2: Settings > Help and About through the shipped markup, the verbatim about.js and the BUILD-GENERATED
// licenses.js (fixtures/settings/settings-ui.mjs), the bridge being the production dispatcher over the production about-boundary.ts
// and update-boundary.ts with controlled ports: the version, release notes only from a verified offer, the AGPL license list, and
// the license link opened only on a trusted activation; no bridge / a refused bridge never fabricates anything.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { aboutBoundary } from '../dist/main/about-boundary.js';
import { updateBoundary } from '../dist/main/update-boundary.js';
import { renderScript } from '../scripts/release-notes.mjs';
import { loadSettingsUi } from './fixtures/settings/settings-ui.mjs';

const about = ['about.js'], withLicenses = ['licenses.js', 'about.js'], withNotes = ['licenses.js', 'release-notes.js', 'about.js'];
function handlers({ version = '0.1.0', update = { state: 'idle', reason: '', offeredVersion: '', notes: '' } } = {}) {
  const opened = [];
  const table = { ...aboutBoundary({ version: () => version, open: async (url) => { opened.push(url); }, now: () => opened.length * 5000 }),
    ...updateBoundary({ snapshot: () => update, install: async () => update }) };
  return { table, opened };
}

test('MSGR-16.12 AC2: Help and About shows the app version about.status answers', async () => {
  const { table } = handlers({ version: '0.1.0' });
  const ui = await loadSettingsUi({ bridge: table, scripts: withLicenses });
  await ui.idle('about read');
  assert.equal(ui.by('about-version').textContent, '0.1.0');
  assert.equal(ui.by('about').getAttribute('data-state'), 'ready');
  assert.deepEqual(ui.calls.map((c) => c.channel).sort(), ['about.status', 'update.status']);
});

test('MSGR-16.12 AC2: release notes show only for a verified offer (update.status ready / installing); otherwise an honest none-to-show state', async () => {
  const verified = { state: 'ready', reason: '', offeredVersion: '0.2.0', notes: 'Faster search.\nFixes.' };
  for (const [name, update, shown, version] of [['verified ready', verified, 'Faster search.\nFixes.', 'Version 0.2.0'],
    ['installing', { ...verified, state: 'installing' }, 'Faster search.\nFixes.', 'Version 0.2.0'],
    ['idle', { state: 'idle', reason: '', offeredVersion: '', notes: '' }, null, ''], ['current', { state: 'current', reason: '', offeredVersion: '', notes: '' }, null, ''],
    ['failed verification', { state: 'failed', reason: 'verification', offeredVersion: '', notes: '' }, null, ''],
    ['unconfigured', { state: 'unconfigured', reason: '', offeredVersion: '', notes: '' }, null, '']]) {
    const ui = await loadSettingsUi({ bridge: handlers({ update }).table, scripts: about });
    await ui.idle(`about read (${name})`);
    const notes = ui.by('about-notes');
    if (shown !== null) {
      assert.equal(notes.textContent, shown, name); assert.equal(notes.getAttribute('data-state'), 'verified', name);
      assert.equal(ui.by('about-notes-version').textContent, version); assert.equal(ui.by('about-notes-version').hidden, false);
    } else {
      assert.equal(notes.textContent, 'No update is offered right now. Its release notes appear here when a verified update is offered.', name);
      assert.equal(notes.getAttribute('data-state'), 'unavailable', name); assert.equal(ui.by('about-notes-version').hidden, true, name);
    }
    assert.doesNotMatch(ui.by('about').textContent, /https?:\/\/|updateUrl/, `${name}: no URL in the section`);
  }
});

test('MSGR-16.12 AC2: the installed version\'s release notes show in every update state, from the build-generated release-notes.js', async () => {
  const doc = JSON.parse(await readFile(new URL('../release-notes.json', import.meta.url), 'utf8'));
  const installed = doc.releases.find((r) => r.version === '0.1.0');
  assert.ok(installed, 'release-notes.json carries the package version');
  for (const update of [{ state: 'idle', reason: '', offeredVersion: '', notes: '' }, { state: 'current', reason: '', offeredVersion: '', notes: '' },
    { state: 'unconfigured', reason: '', offeredVersion: '', notes: '' }, { state: 'ready', reason: '', offeredVersion: '0.2.0', notes: 'Faster search.' }]) {
    const ui = await loadSettingsUi({ bridge: handlers({ update }).table, scripts: withNotes });
    await ui.idle(`about read (${update.state})`);
    const notes = ui.by('about-release-notes');
    assert.ok(notes, 'the section has an installed-release notes node');
    assert.equal(notes.textContent, installed.notes, update.state);
    assert.equal(notes.getAttribute('data-state'), 'ready', update.state);
    assert.equal(ui.by('about-release-version').textContent, 'Version 0.1.0', update.state);
    assert.equal(ui.by('about-release-version').hidden, false, update.state);
  }
});

test('MSGR-16.12 AC2: release notes for another version than the running one are never shown as this version\'s', async () => {
  const ui = await loadSettingsUi({ bridge: handlers({ version: '0.1.1' }).table, scripts: withNotes });
  await ui.idle('about read');
  assert.equal(ui.by('about-release-notes').textContent, 'The release notes for this version are unavailable in this build.');
  assert.equal(ui.by('about-release-notes').getAttribute('data-state'), 'unavailable');
  assert.equal(ui.by('about-release-version').hidden, true);
});

test('MSGR-11.171 AC2: a hyphenated pre-release build (1.2.0-rc-1) shows its version and keeps the installed notes the build step stamped', async () => {
  const stamped = renderScript({ version: '1.2.0-rc-1', notes: 'Release candidate notes.' });
  const ui = await loadSettingsUi({ bridge: handlers({ version: '1.2.0-rc-1' }).table, scripts: withNotes, generated: { 'release-notes.js': stamped } });
  await ui.idle('about read (1.2.0-rc-1)');
  assert.equal(ui.by('about-version').textContent, '1.2.0-rc-1', 'Version: 1.2.0-rc-1, not Unavailable');
  assert.equal(ui.by('about').getAttribute('data-state'), 'ready');
  const notes = ui.by('about-release-notes');
  assert.equal(notes.getAttribute('data-state'), 'ready', 'the installed notes are not withdrawn');
  assert.equal(notes.getAttribute('data-version'), '1.2.0-rc-1');
  assert.equal(notes.textContent, 'Release candidate notes.');
  assert.equal(ui.by('about-release-version').textContent, 'Version 1.2.0-rc-1');
  assert.equal(ui.by('about-release-version').hidden, false);
});

test('MSGR-11.171 AC2: a version outside the shared grammar is still refused: Unavailable, and the stamped notes are withdrawn', async () => {
  const stamped = renderScript({ version: '1.2.0-rc-1', notes: 'Release candidate notes.' });
  for (const version of ['1.2.0-rc_1', '1.2.0-rc 1', 'v1.2.0-rc-1']) {
    const ui = await loadSettingsUi({ bridge: handlers({ version }).table, scripts: withNotes, generated: { 'release-notes.js': stamped } });
    await ui.idle(`about read (${version})`);
    assert.equal(ui.by('about-version').textContent, 'Unavailable', version);
    assert.equal(ui.by('about').getAttribute('data-state'), 'unavailable', version);
    assert.equal(ui.by('about-release-notes').getAttribute('data-state'), 'unavailable', version);
    assert.equal(ui.by('about-release-version').hidden, true, version);
  }
});

test('MSGR-16.12 AC2: without the generated release notes the section says they are unavailable, never an empty success', async () => {
  const ui = await loadSettingsUi({ bridge: handlers().table, scripts: withLicenses });
  await ui.idle('about read');
  assert.equal(ui.by('about-release-notes').textContent, 'The release notes for this version are unavailable in this build.');
  assert.equal(ui.by('about-release-notes').getAttribute('data-state'), 'unavailable');
  assert.equal(ui.by('about-release-version').hidden, true);
});

test('MSGR-16.12 AC2: the open-source licenses list this app and its runtime closure, the AGPL ones included, from the generated script', async () => {
  const ui = await loadSettingsUi({ bridge: handlers().table, scripts: withLicenses });
  await ui.idle('about read');
  const list = ui.by('about-licenses');
  assert.equal(list.getAttribute('data-state'), 'ready');
  const rows = list.children.map((li) => li.textContent);
  assert.equal(rows[0], 'msgr-desktop 0.1.0: AGPL-3.0-only', 'the app first');
  assert.ok(rows.includes('@signalapp/libsignal-client 0.105.0: AGPL-3.0-only'), 'the AGPL runtime dependency');
  assert.ok(rows.includes('node-gyp-build 4.8.4: MIT') && rows.includes('type-fest 4.41.0: (MIT OR CC0-1.0)'), 'its own dependencies');
  assert.ok(rows.every((r) => !/electron|typescript|@types/.test(r)), 'no devDependency');
  assert.ok(list.children.every((li) => li.localName === 'li'));
  assert.match(ui.by('about').textContent, /AGPL-3\.0-only/);
  assert.equal(ui.by('about-status').textContent, '');
});

test('MSGR-16.12 AC2: without the generated list the section says it is unavailable, never an empty success', async () => {
  const ui = await loadSettingsUi({ bridge: handlers().table, scripts: about });
  await ui.idle('about read');
  assert.deepEqual(ui.by('about-licenses').children, []);
  assert.equal(ui.by('about-status').textContent, 'The open-source license list is unavailable in this build.');
});

test('MSGR-16.12 AC2: no bridge or a refused bridge shows Unavailable, never a made-up version or notes, and offers no link', async () => {
  for (const bridge of ['none', 'reject']) {
    const ui = await loadSettingsUi({ bridge, scripts: withLicenses });
    await ui.idle(`about read (${bridge})`);
    assert.equal(ui.by('about-version').textContent, 'Unavailable', bridge);
    assert.equal(ui.by('about').getAttribute('data-state'), 'unavailable', bridge);
    assert.equal(ui.by('about-notes').textContent, 'Release notes are unavailable.', bridge);
    if (bridge === 'none') assert.equal(ui.by('about-license-open').disabled, true, 'no bridge: the link stays disabled');
  }
});

test('MSGR-16.12 AC2: only a trusted activation sends ONE about.openLink {link: license}; the main process opens the fixed URL; the answer is said', async () => {
  const { table, opened } = handlers();
  const ui = await loadSettingsUi({ bridge: table, scripts: withLicenses });
  await ui.idle('about read');
  const button = ui.by('about-license-open');
  assert.equal(button.disabled, false);
  ui.click(button, { untrusted: true });
  await ui.idle('script-made click');
  assert.deepEqual(ui.calls.filter((c) => c.channel === 'about.openLink'), [], 'a script-made click sends nothing');
  ui.click(button);
  assert.equal(button.disabled, true, 'busy while the open is asked');
  await ui.idle('trusted open');
  assert.deepEqual(ui.calls.filter((c) => c.channel === 'about.openLink').map((c) => c.payload), [{ link: 'license' }]);
  assert.deepEqual(opened, ['https://www.gnu.org/licenses/agpl-3.0.html']);
  assert.equal(ui.by('about-status').textContent, 'The license opened in your browser.');
  assert.equal(button.disabled, false);
});

test('MSGR-16.12 AC2: Help and About is read again each time Settings opens', async () => {
  const ui = await loadSettingsUi({ bridge: handlers().table, scripts: about, view: 'workspace' });
  await ui.idle('initial read');
  const first = ui.calls.length;
  ui.setView('settings'); await ui.idle('settings opened');
  assert.equal(ui.calls.length, first + 2, 'about.status and update.status asked again');
});
