// MSGR-12.2-DESKTOP: fresh reauthentication versus credential storage (src/main/reauth-native.ts) and the unlock decision
// (src/main/protection-capability.ts), over production code with a fake systemPreferences / safeStorage and an injected clock and nonce.
// A fake that answers "success" is exactly what these tests must show can never become a certified native capability.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build, probe, macHost, linuxHost, nativeObservation, loadModule } from './fixtures/protection/hosts.mjs';
import { fakeSafeStorage } from './fixtures/fake-secret-store.mjs';

const cap = await loadModule('protection-capability'), reauth = await loadModule('reauth-native');
const need = () => { assert.ok(cap && reauth, 'src/main/protection-capability.ts and src/main/reauth-native.ts are built'); };
const nonce = 'session-nonce-0001', t0 = 1_000_000;
const fakePrefs = ({ can = true, prompt = async () => {} } = {}) => ({ canPromptTouchID: () => can, promptTouchID: prompt });
const adapter = (prefs, platform = 'darwin', now = () => t0) => reauth.electronReauth({ systemPreferences: prefs, platform, now });
const observedReport = () => cap.buildCapabilityReport(cap.baselineMatrix(build, probe), [nativeObservation(macHost(), 'reauth-touch-id', 'authenticated-path')]);
const certified = ['macos-13-plus:reauth-touch-id'];
const decide = (report, result, at = t0, records) => ({ ...cap.unlockDecision(report, macHost(), result, nonce, at, records) });

test('MSGR-12.2 AC2 storage is not authentication: an available OS secret store never unlocks, and the matrix lists them apart', async () => {
  need();
  const storage = await reauth.credentialStorageProbe(await import('../dist/main/secret-store.js').then((m) => m.electronSecretStore(fakeSafeStorage({ backend: 'gnome_libsecret' }), 'linux')));
  assert.deepEqual({ ...storage }, { kind: 'storage', status: 'available', source: 'native' });
  assert.deepEqual(decide(observedReport(), storage, t0, certified), { allow: false, reason: 'not-authentication' }, 'even with an observed, certified touch-id row');
  const words = cap.baselineMatrix(build, probe).targets[0].rows.map((r) => r.capability);
  for (const word of ['reauth-password', 'reauth-touch-id', 'reauth-windows-hello', 'reauth-linux', 'credential-storage']) assert.ok(words.includes(word), word);
  const unavailable = await reauth.credentialStorageProbe((await import('../dist/main/secret-store.js')).electronSecretStore(fakeSafeStorage({ backend: 'basic_text' }), 'linux'));
  assert.equal(unavailable.status, 'unavailable', 'the Linux basic_text backend is not a secret store');
  assert.equal((await reauth.credentialStorageProbe({ availability: async () => { throw new Error('x'); } })).status, 'unavailable');
});

test('MSGR-12.2 AC2 touch id: one OS prompt, an outcome word only, no password or secret anywhere in the result', async () => {
  need();
  const asked = [];
  const result = await adapter(fakePrefs({ prompt: async (reason) => { asked.push(reason); } })).authenticate('Unlock Messenger', nonce);
  assert.deepEqual(asked, ['Unlock Messenger']);
  assert.deepEqual({ ...result }, { kind: 'authenticated', method: 'touch-id', source: 'native', sessionNonce: nonce, at: t0, requirement: 'macos-touch-id-hardware-and-enrolled-finger' });
  assert.equal(Object.isFrozen(result), true);
  assert.deepEqual(Object.keys(result).filter((key) => /password|secret|credential|passphrase/i.test(key)), []);
  const view = Object.fromEntries(adapter(fakePrefs()).capabilities().map((c) => [c.capability, c.available]));
  assert.deepEqual(view, { 'reauth-password': false, 'reauth-touch-id': true, 'reauth-windows-hello': false, 'reauth-linux': false });
});

test('MSGR-12.2 AC2 failures fail closed: cancelled, failed and unavailable are distinct and each is denied', async () => {
  need();
  const report = observedReport();
  const cases = [
    ['cancelled', adapter(fakePrefs({ prompt: async () => { throw new Error('Authentication canceled by user'); } }))],
    ['failed', adapter(fakePrefs({ prompt: async () => { throw new Error('Biometry is locked out'); } }))],
    ['unavailable', adapter(fakePrefs({ can: false }))], ['unavailable', adapter(null)], ['unavailable', adapter({})],
    ['unavailable', adapter({ canPromptTouchID: () => { throw new Error('x'); }, promptTouchID: async () => {} })],
  ];
  for (const [kind, subject] of cases) {
    const result = await subject.authenticate('Unlock Messenger', nonce);
    assert.equal(result.kind, kind);
    assert.deepEqual(decide(report, result, t0, certified), { allow: false, reason: kind }, `${kind} is denied`);
  }
  assert.equal((await adapter(fakePrefs({ can: false })).authenticate('Unlock Messenger', nonce)).requirement, 'macos-touch-id-hardware-and-enrolled-finger');
});

test('MSGR-12.2 AC2 platforms without an API: the macOS password, Windows Hello and Linux answer unavailable with a requirement word', async () => {
  need();
  for (const [platform, method] of [['win32', 'windows-hello'], ['linux', 'linux'], ['darwin', 'password']]) {
    const result = await adapter(fakePrefs(), platform).authenticate('Unlock Messenger', nonce, method);
    assert.equal(result.kind, 'unavailable'); assert.equal(result.method, method); assert.match(result.requirement, /electron-45/);
  }
  const defaults = await Promise.all(['win32', 'linux'].map((platform) => adapter(fakePrefs(), platform).authenticate('Unlock Messenger', nonce)));
  assert.deepEqual(defaults.map((r) => r.method), ['windows-hello', 'linux']);
  assert.equal((await adapter(fakePrefs(), 'win32').authenticate('Unlock Messenger', nonce, 'touch-id')).kind, 'unavailable', 'a Touch ID prompt is never attempted off macOS');
});

test('MSGR-12.2 AC2 unknown input: an unknown method word, a bad reason or a bad session throws, never maps to a lookalike', async () => {
  need();
  assert.throws(() => cap.authCapabilityOf('fingerprint'), /unknown reauthentication method/); assert.throws(() => cap.authCapabilityOf('constructor'), /unknown/);
  assert.equal(cap.authCapabilityOf('touch-id'), 'reauth-touch-id'); assert.equal(cap.authCapabilityOf('password'), 'reauth-password');
  const subject = adapter(fakePrefs());
  await assert.rejects(subject.authenticate('Unlock', nonce, 'fingerprint'), /unknown reauthentication method/);
  await assert.rejects(subject.authenticate('', nonce), /reason refused/); await assert.rejects(subject.authenticate('a\nb', nonce), /reason refused/);
  await assert.rejects(subject.authenticate('x'.repeat(201), nonce), /reason refused/); await assert.rejects(subject.authenticate('Unlock', 'short'), /session refused/);
  const odd = { kind: 'authenticated', method: 'fingerprint', source: 'native', sessionNonce: nonce, at: t0, requirement: 'x' };
  assert.deepEqual(decide(observedReport(), odd, t0, certified), { allow: false, reason: 'unknown' });
  assert.deepEqual(decide(observedReport(), { ...odd, kind: 'weird', method: 'touch-id' }, t0, certified), { allow: false, reason: 'unknown' });
  assert.deepEqual(decide(observedReport(), null), { allow: false, reason: 'unknown' }); assert.deepEqual(decide(observedReport(), undefined), { allow: false, reason: 'unknown' });
});

test('MSGR-12.2 AC2 stale: another session nonce, a result older than the freshness window or from the future is denied', async () => {
  need();
  const result = await adapter(fakePrefs()).authenticate('Unlock Messenger', nonce);
  const report = observedReport();
  assert.deepEqual(decide(report, result, t0 + cap.reauthFreshMs), { allow: false, reason: 'uncertified' }, 'exactly at the window is still fresh (and still uncertified)');
  assert.deepEqual(decide(report, result, t0 + cap.reauthFreshMs + 1, certified), { allow: false, reason: 'stale' });
  assert.deepEqual(decide(report, result, t0 - 1, certified), { allow: false, reason: 'stale' }, 'a result from the future');
  assert.deepEqual(decide(report, { ...result, sessionNonce: 'another-session-nonce' }, t0, certified), { allow: false, reason: 'stale' });
  assert.deepEqual(decide(report, result, Number.NaN, certified), { allow: false, reason: 'stale' });
});

test('MSGR-12.2 AC2 simulated: a successful fake prompt is never certified, and a simulated result is refused outright', async () => {
  need();
  const result = await adapter(fakePrefs()).authenticate('Unlock Messenger', nonce);
  assert.equal(result.kind, 'authenticated');
  assert.deepEqual(decide(cap.baselineMatrix(build, probe), result), { allow: false, reason: 'unknown' }, 'the baseline has no observed row');
  assert.deepEqual(decide(observedReport(), result), { allow: false, reason: 'uncertified' }, 'an observed row without a certification record');
  assert.deepEqual(decide(observedReport(), { ...result, source: 'simulated' }, t0, certified), { allow: false, reason: 'simulated' });
  const simulatedRow = cap.buildCapabilityReport(cap.baselineMatrix(build, probe), [nativeObservation(macHost(), 'reauth-touch-id', 'authenticated-path', { source: 'simulated' })]);
  assert.deepEqual(decide(simulatedRow, result, t0, certified), { allow: false, reason: 'unknown' }, 'a simulated observation never made the row observed');
  assert.deepEqual([...cap.certifiedRecords()], [], 'and no certification record exists in this build');
  assert.deepEqual(decide(observedReport(), result, t0, certified), { allow: true, reason: 'certified' }, 'only a record for exactly that target and capability can allow');
});

test('MSGR-12.2 AC3 unlock: denied for missing capability evidence, an unsupported row, another host or an unobserved row', async () => {
  need();
  const result = await adapter(fakePrefs()).authenticate('Unlock Messenger', nonce);
  assert.deepEqual({ ...cap.unlockDecision(cap.baselineMatrix(build, probe), linuxHost('ubuntu', 'x11'), result, nonce, t0, ['ubuntu-x64-x11:reauth-touch-id']) },
    { allow: false, reason: 'unsupported' }, 'touch id is not applicable on Linux');
  assert.deepEqual({ ...cap.unlockDecision(observedReport(), macHost({ osVersion: '12.0' }), result, nonce, t0, certified) }, { allow: false, reason: 'host-mismatch' });
  const storageOnly = cap.buildCapabilityReport(cap.baselineMatrix(build, probe), [nativeObservation(macHost(), 'reauth-touch-id', null, { reason: 'attended-required' })]);
  assert.deepEqual(decide(storageOnly, result, t0, certified), { allow: false, reason: 'unknown' }, 'an executed probe with no verdict is still unknown');
});

test('MSGR-12.2 AC2 no password in the renderer: no capability field names one, and the new modules take, return and log none', async () => {
  need();
  const { capabilities } = await import('../dist/main/security.js');
  const names = [];
  const walk = (value) => { if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) { names.push(key); walk(inner); } };
  walk(capabilities);
  assert.ok(names.length > 100, 'the scan saw the registry');
  assert.deepEqual(names.filter((name) => /password|passphrase|credential|secret/i.test(name)), []);
  const source = await readFile(new URL('../src/main/reauth-native.ts', import.meta.url), 'utf8');
  const signature = source.match(/authenticate\(([^)]*)\)/g) ?? [];
  assert.ok(signature.length >= 2); assert.deepEqual(signature.filter((s) => /password|secret|credential|passphrase/i.test(s)), []);
  for (const file of ['reauth-native.ts', 'protection-capability.ts']) {
    const text = await readFile(new URL(`../src/main/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text.replace(/\/\*[\s\S]*?\*\//g, ''), /console\.|\blog\(|process\.stdout|process\.stderr|from 'electron'/, `${file} logs nothing and imports no electron`);
  }
});
