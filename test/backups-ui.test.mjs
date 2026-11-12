// MSGR-16.9-DESKTOP Settings > Secure backups through the SHIPPED index.html markup and the verbatim settings-sections.js
// (fixtures/settings/settings-ui.mjs over fixtures/settings/dom.mjs), the bridge being the production dispatcher over the
// production backups-boundary.ts with a controlled store / clock: AC1's phone-synced Status, Plan and Last backup with the
// section's measured data-state (ready / stale / unavailable, never a guessed success) and AC2's read-only section (no control;
// zero bridge calls from trusted AND script-made activations, measured, not inferred from element absence alone).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { backupStatusKey } from '../dist/main/account-sync-reducers.js';
import { backupsBoundary } from '../dist/main/backups-boundary.js';
import { backupCopy, staleAfterMs, timeLabel } from '../dist/main/backups.js';
import { loadSettingsUi } from './fixtures/settings/settings-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const T = 1_800_000_900_000, scripts = ['settings-nav.js', 'settings-sections.js'];
function phone({ state = 'on', plan = 'free', lastSuccessAt = T - 3_600_000, reportedAt = T, linked = true } = {}) {
  const clock = { now: T }, versions = { [backupStatusKey]: [reportedAt, JSON.stringify({ lastSuccessAt, plan, state })] };
  const store = { get: (ns, id) => (ns === 'profile' && id === 'account-state' ? { format: 'msgr-account-state/1', versions } : undefined) };
  const ctl = { linked };
  return { clock, ctl, versions, table: backupsBoundary({ store: () => store, linked: () => ctl.linked, now: () => clock.now }) };
}
const shown = (ui) => ({ state: ui.by('backups').getAttribute('data-state'), backup: ui.by('backups-state').getAttribute('data-backup'),
  status: ui.by('backups-state').textContent, plan: ui.by('backups-plan').textContent, last: ui.by('backups-last').textContent, note: ui.by('backups-status').textContent });
const backupCalls = (ui) => ui.calls.filter((c) => c.channel.startsWith('backups.'));

test('MSGR-16.9 AC1: Settings shows the phone-synced Status, Plan and Last backup (ready), read through ONE backups.status {}', async () => {
  const ui = await loadSettingsUi({ bridge: phone().table, scripts });
  await ui.idle('backups read');
  assert.deepEqual(shown(ui), { state: 'ready', backup: 'on', status: 'On', plan: backupCopy.plan.free, last: timeLabel(T - 3_600_000), note: backupCopy.ready });
  assert.deepEqual(backupCalls(ui), [{ channel: 'backups.status', payload: {} }]);
  assert.match(ui.by('backups').textContent, /Recovery key Kept on your phone/, 'the artboard\'s recovery-key row stays');
  assert.match(ui.by('backups-key').textContent, /never creates or holds a recovery key/);
});

test('MSGR-16.9 AC1: pending first backup and an Off phone show the phone\'s own words (Never / None), not a success', async () => {
  for (const [p, status, plan, last] of [[{ state: 'pendingFirstBackup', lastSuccessAt: null }, 'Pending first backup', backupCopy.plan.free, 'Never'],
    [{ state: 'off', plan: null, lastSuccessAt: null }, 'Off', 'None', 'Never']]) {
    const ui = await loadSettingsUi({ bridge: phone(p).table, scripts });
    await ui.idle(`backups read (${status})`);
    assert.deepEqual([shown(ui).state, shown(ui).status, shown(ui).plan, shown(ui).last], ['ready', status, plan, last]);
    assert.notEqual(shown(ui).backup, 'on', 'never marked as an On status');
  }
});

test('MSGR-16.9 AC1 stale: a status reported staleAfterMs ago is marked data-state="stale" with the report time, values kept, never the ready line', async () => {
  const p = phone();
  p.clock.now = T + staleAfterMs;
  const ui = await loadSettingsUi({ bridge: p.table, scripts });
  await ui.idle('stale read');
  assert.deepEqual(shown(ui), { state: 'stale', backup: 'on', status: 'On', plan: backupCopy.plan.free, last: timeLabel(T - 3_600_000), note: backupCopy.stale(timeLabel(T)) });
});

test('MSGR-16.9 AC1 missing: no bridge, a refused call and an unlinked computer each show the markup\'s unavailable state', async () => {
  for (const [name, bridge] of [['no bridge', 'none'], ['refused', 'reject'], ['unlinked', phone({ linked: false }).table]]) {
    const ui = await loadSettingsUi({ bridge, scripts });
    await ui.idle(`backups read (${name})`);
    assert.deepEqual(shown(ui), { state: 'unavailable', backup: '', status: 'Unavailable', plan: 'Unavailable', last: 'Unavailable',
      note: backupCopy.missing }, name);
  }
});

test('MSGR-16.9 AC1: opening Settings re-reads the status; a later refusal falls back to unavailable, never leaving the old success shown', async () => {
  const p = phone(), table = { ...p.table };
  const ui = await loadSettingsUi({ bridge: table, scripts, view: 'workspace' });
  await ui.idle('first read');
  assert.equal(shown(ui).state, 'ready');
  p.clock.now = T + staleAfterMs;
  ui.setView('settings'); await ui.idle('settings opened');
  assert.equal(shown(ui).state, 'stale', 're-read on opening Settings');
  delete table['backups.status'];
  ui.setView('workspace'); await ui.idle('left'); ui.setView('settings'); await ui.idle('reopened with the channel refused');
  assert.deepEqual(shown(ui), { state: 'unavailable', backup: '', status: 'Unavailable', plan: 'Unavailable', last: 'Unavailable', note: backupCopy.missing });
  assert.equal(backupCalls(ui).length, 3, 'one read per load / opening');
});

test('MSGR-16.9 AC2: the section has NO control, and every trusted and script-made click or key in it sends nothing and changes nothing', async () => {
  const ui = await loadSettingsUi({ bridge: phone().table, scripts });
  await ui.idle('loaded');
  const section = ui.by('backups');
  assert.deepEqual(ui.all(section).filter((n) => ['button', 'input', 'select', 'textarea', 'a', 'form', 'label'].includes(n.localName)).map((n) => n.localName), [],
    'no recovery-key input, export, archive, restore, schedule or plan control');
  assert.deepEqual(ui.all(section).filter((n) => n.getAttribute('tabindex') !== null || n.getAttribute('contenteditable') !== null || n.getAttribute('role') === 'button'), []);
  const calls = ui.calls.length, before = JSON.stringify(shown(ui));
  for (const node of ui.all(section)) {
    for (const untrusted of [false, true]) { ui.click(node, { untrusted }); ui.key(node, 'Enter', { untrusted }); ui.key(node, ' ', { untrusted }); }
  }
  await ui.idle('after the activations');
  assert.equal(ui.calls.length, calls, 'zero bridge calls from any activation');
  assert.equal(JSON.stringify(shown(ui)), before);
});

test('MSGR-16.9 AC2: settings-sections.js asks only backups.status for the section and writes text only (no markup, no listener on the section)', async () => {
  const script = await read('src/renderer/settings-sections.js');
  assert.deepEqual([...new Set([...script.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]))].sort(), ['backups.status', 'sync.status']);
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML/);
  const block = script.slice(script.indexOf("getElementById('backups')"), script.indexOf('})();'));
  assert.doesNotMatch(block, /addEventListener|isTrusted/, 'the backups block reacts to nothing but its own reads');
});

test('MSGR-16.9 AC1: the markup is DesktopSettings.dc.html\'s Secure backups card (Status, Plan, Recovery key) plus the named Last backup row; only a READY On is drawn in the accent (settings.css)', async () => {
  const html = await read('src/renderer/index.html'), at = html.indexOf('<section id="backups"');
  const section = html.slice(at, html.indexOf('</section>', at));
  assert.deepEqual([...section.matchAll(/<div class="settings-row"><span>([^<]+)<\/span>/g)].map((m) => m[1]), ['Status', 'Plan', 'Last backup', 'Recovery key']);
  assert.match(section, /Backups are made and managed on your phone\. This computer shows their status only\./, 'the artboard\'s lede, verbatim');
  assert.match(html.slice(html.lastIndexOf('<!--', at), at), /MSGR-16\.9-DESKTOP[\s\S]*Named gap: the artboard has no Last backup row/);
  const css = (await read('src/renderer/settings.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.settings-section\[data-state="ready"\] \.backups-state\[data-backup="on"\] \{ color: var\(--color-accent\); \}/);
  assert.deepEqual([...css.matchAll(/([^{}]*backups[^{}]*)\{/g)].map((m) => m[1].trim()), ['.settings-section[data-state="ready"] .backups-state[data-backup="on"]'],
    'no other backups rule: stale / unavailable stay the muted settings value');
});
