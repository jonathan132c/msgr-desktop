// MSGR-16.9-DESKTOP: backups.status through the PRODUCTION dispatcher (security.ts dispatchCapability) over the production
// backups-boundary.ts / backups.ts and the production account-state reader (account-sync-reducers.ts), the stored record
// controlled per case: AC1's missing statuses each answer `unavailable` on their own (unlinked, no store, nothing synced, an
// off-schema value, an unreadable record), never a guessed success; AC2's read-only surface: the registry, preload and main.ts
// pins, whole-call refusals, the no-identifier scan, and NO channel that could create, upload, restore or schedule a backup or
// enter / export a recovery key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { backupStatusKey } from '../dist/main/account-sync-reducers.js';
import { backupsBoundary } from '../dist/main/backups-boundary.js';
import { backupCopy, staleAfterMs, timeLabel } from '../dist/main/backups.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';

const entry = 'file:///app/dist/renderer/index.html';
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const T = 1_800_000_900_000;
const value = (state, plan, lastSuccessAt) => JSON.stringify({ lastSuccessAt, plan, state });
/** A read-only store view holding exactly `versions` as the sealed profile/account-state record (or `raw` as the whole record). */
const storeOf = (versions, raw) => ({ get: (ns, id) => (ns === 'profile' && id === 'account-state' ? raw ?? (versions && { format: 'msgr-account-state/1', versions }) : undefined) });
function harness({ store = storeOf({}), linked = true, now = T } = {}) {
  let clock = now;
  const handlers = backupsBoundary({ store: () => store, linked: () => linked, now: () => clock });
  const call = (payload = {}, channel = 'backups.status') => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  return { handlers, call, advance: (ms) => { clock += ms; } };
}
const unavailable = { schemaVersion: 1, state: 'unavailable', backup: '', status: 'Unavailable', plan: 'Unavailable', lastBackup: 'Unavailable', note: backupCopy.missing };

test('MSGR-16.9 AC2: the registry holds backups.status {} -> {state, backup, status, plan, lastBackup, note}, every field required, strings only', () => {
  assert.deepEqual(capabilities['backups.status'], { request: {}, response: { schemaVersion: 'number', state: 'string', backup: 'string', status: 'string', plan: 'string',
    lastBackup: 'string', note: 'string' } });
  assert.deepEqual(Object.keys(harness().handlers), ['backups.status']);
  assert.equal(Object.isFrozen(harness().handlers), true);
});

test('MSGR-16.9 AC1: a converged status answers ready with the phone\'s words, through the dispatcher', async () => {
  const h = harness({ store: storeOf({ [backupStatusKey]: [T - 10, value('on', 'free', T - 3_600_000)] }) });
  assert.deepEqual(await h.call(), { schemaVersion: 1, state: 'ready', backup: 'on', status: 'On', plan: backupCopy.plan.free, lastBackup: timeLabel(T - 3_600_000),
    note: backupCopy.ready });
});

test('MSGR-16.9 AC1 missing: unlinked answers unavailable even with a stored status', async () => {
  assert.deepEqual(await harness({ linked: false, store: storeOf({ [backupStatusKey]: [T, value('on', 'free', T)] }) }).call(), unavailable);
});

test('MSGR-16.9 AC1 missing: no open store answers unavailable', async () => {
  assert.deepEqual(await harness({ store: null }).call(), unavailable);
});

test('MSGR-16.9 AC1 missing: a fresh linked store with no synced status answers unavailable (no record, and a record without the key)', async () => {
  assert.deepEqual(await harness({ store: storeOf(null) }).call(), unavailable);
  assert.deepEqual(await harness({ store: storeOf({ 'block:x': [T, '1'] }) }).call(), unavailable);
});

test('MSGR-16.9 AC1 missing: an off-schema stored value answers unavailable, never a guess (On without a success, extra field, bad JSON, future success, unknown state)', async () => {
  for (const bad of [value('on', 'free', null), JSON.stringify({ lastSuccessAt: T, plan: 'free', state: 'on', recoveryKey: 'x' }), '{', value('on', 'free', T + 1),
    value('enabled', 'free', T - 1), value('on', 'gold', T - 1), JSON.stringify({ plan: 'free', state: 'off' }), '"on"']) {
    assert.deepEqual(await harness({ store: storeOf({ [backupStatusKey]: [T, bad] }) }).call(), unavailable, bad);
  }
});

test('MSGR-16.9 AC1 missing: an unreadable account-state record answers unavailable (fail closed)', async () => {
  assert.deepEqual(await harness({ store: storeOf(null, { format: 'other', versions: {} }) }).call(), unavailable);
  assert.deepEqual(await harness({ store: storeOf(null, { format: 'msgr-account-state/1', versions: { [backupStatusKey]: ['soon', value('off', null, null)] } }) }).call(), unavailable);
});

test('MSGR-16.9 AC1 stale: the boundary\'s clock decides: ready at staleAfterMs - 1 ms, stale at exactly staleAfterMs', async () => {
  const h = harness({ store: storeOf({ [backupStatusKey]: [T, value('on', 'paid', T - 5)] }) });
  h.advance(staleAfterMs - 1);
  assert.equal((await h.call()).state, 'ready');
  h.advance(1);
  assert.deepEqual(await h.call(), { schemaVersion: 1, state: 'stale', backup: 'on', status: 'On', plan: backupCopy.plan.paid, lastBackup: timeLabel(T - 5),
    note: backupCopy.stale(timeLabel(T)) });
});

test('MSGR-16.9 AC2: a malformed payload or a non-integer clock refuses the whole call', async () => {
  for (const payload of [{ verbose: true }, { state: 'on' }, null, [], 'x']) await assert.rejects(harness().call(payload), /capability refused/, JSON.stringify(payload));
  for (const now of [Number.NaN, 1.5, Infinity]) await assert.rejects(harness({ now }).call(), /capability refused/, String(now));
});

test('MSGR-16.9 AC2: no identifier, key, epoch or archive detail can cross: closed field names and every answer is words only', async () => {
  for (const field of [...Object.keys(capabilities['backups.status'].request), ...Object.keys(capabilities['backups.status'].response)]) {
    assert.doesNotMatch(field, /aci|device|password|token|key|secret|identity|credential|url|archive|recovery|id$/i, field);
  }
  const answers = JSON.stringify([await harness({ store: storeOf({ [backupStatusKey]: [T, value('on', 'free', T - 1)] }) }).call(), await harness().call()]);
  assert.doesNotMatch(answers, new RegExp(`${T}|${T - 1}|[0-9a-f]{8}-[0-9a-f]{4}`), 'no epoch or uuid in any answer');
  const source = await read('src/main/backups-boundary.ts');
  assert.deepEqual([...source.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]), ['./backups.js', './security.js', './sync.js'], 'imports only the policy and types');
  assert.doesNotMatch(source + await read('src/main/backups.ts'), /\.put\(|emit\(|link-native|identity-adapter|httpsAuthed|console\.|createDiagnosticLog/, 'no write, send or log path');
});

test('MSGR-16.9 AC2: the ONLY backup channel is the read-only backups.status; no capability creates, uploads, restores or schedules a backup or touches a recovery key or plan purchase', () => {
  const channels = Object.keys(capabilities);
  assert.deepEqual(channels.filter((c) => /backup/i.test(c)), ['backups.status']);
  assert.deepEqual(channels.filter((c) => /recover|archive|restore|schedule|purchase|tier|subscri|backupKey|export/i.test(c)), []);
  for (const [channel, spec] of Object.entries(capabilities)) {
    for (const field of Object.keys(spec.request)) assert.doesNotMatch(field, /recover|archive|backup|schedule|tier|plan/i, `${channel} takes no backup input`);
  }
  assert.deepEqual(capabilities['backups.status'].request, {}, 'backups.status takes nothing');
});

test('MSGR-16.9 AC2: main.ts serves backups.status over the open store, the link state and Date.now; the preload bridges exactly it', async () => {
  const main = await read('src/main/main.ts');
  assert.match(main, /\.\.\.backupsBoundary\(\{ store: \(\) => openStore, linked: \(\) => link\.context\(\)\.state === 'ready-for-initial-sync', now: Date\.now \}\)/);
  assert.equal([...main.matchAll(/backupsBoundary\(/g)].length, 1, 'composed once');
  const preload = await read('src/preload/preload.cjs');
  assert.match(preload, /'about\.openLink', 'backups\.status',\n {2}'appearance\.status', 'appearance\.set', 'voice\.play', 'voice\.pause', 'voice\.setSpeed', 'voice\.stop', 'voice\.status',\n {2}'voice\.recordStatus', 'voice\.recordList', 'voice\.recordDevice', 'voice\.recordChoose',\n {2}'voice\.recordStart', 'voice\.recordStop', 'voice\.recordCancel', 'voice\.recordSend',\n {2}'stories\.status', 'stories\.list', 'stories\.setEnabled', 'stories\.post', 'stories\.postMedia', 'stories\.ownMedia',\n {2}'stories\.customLists', 'stories\.customList', 'stories\.listCandidates', 'stories\.listCandidate', 'stories\.createList', 'stories\.groupAudiences', 'stories\.groupAudience',\n {2}'privacy\.status', 'privacy\.set', 'notify\.next', 'profiles\.view',\n {2}'profiles\.editView', 'profiles\.editSave', 'profiles\.pickPicture',\n {2}'groups\.create', 'groups\.info', 'groups\.pickPicture', 'groups\.edit',\n {2}'groups\.members', 'groups\.setRole', 'groups\.remove', 'groups\.setPermission', 'groups\.leave', 'groups\.disband',\n {2}'groups\.addCandidates', 'groups\.addMembers',\n {2}'call\.status', 'call\.place', 'call\.accept', 'call\.end', 'call\.mute', 'call\.peer',\n {2}'calls\.devices', 'calls\.device', 'calls\.allow', 'calls\.choose'\]\);/); // MSGR-16.5-DESKTOP appended appearance.* after it, then MSGR-14.24-DESKTOP voice.*, then MSGR-23.4-DESKTOP's stories trio MSGR-16.1-DESKTOP then privacy.*.
  assert.deepEqual([...preload.matchAll(/'(backup[^']*|[^']*\.(?:restore|archive|recover)[^']*)'/gi)].map((m) => m[1]), ['backups.status']);
});
