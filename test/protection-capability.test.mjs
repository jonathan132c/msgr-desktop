// MSGR-12.2-DESKTOP: the native protection capability policy (src/main/protection-capability.ts), over production code with controlled
// inputs. Nothing here is a native observation: the tests prove the report's and decisions' RULES. The modules are reached through a
// guarded import so a tree without them fails on the assertion naming the missing module, not on a load error.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build, probe, macHost, win10Host, win11Host, linuxHost, targets, capabilityWords, nativeObservation, loadModule } from './fixtures/protection/hosts.mjs';

const cap = await loadModule('protection-capability');
const need = () => { assert.ok(cap, 'src/main/protection-capability.ts is built'); return cap; };
const baseline = () => need().baselineMatrix(build, probe);
const rowOf = (report, target, capability) => report.targets.find((t) => t.id === target).rows.find((r) => r.capability === capability);

test('MSGR-12.2 AC1 report: a versioned report keeps the three protection capabilities apart for every target', () => {
  const report = baseline();
  assert.equal(report.schema, 'msgr-capability-report/1');
  assert.deepEqual(report.targets.map((t) => t.id), targets, 'macOS 13+, Windows 10, Windows 11, Debian and Ubuntu x64, each X11 and Wayland');
  for (const target of report.targets) {
    assert.deepEqual(target.rows.map((r) => r.capability), capabilityWords);
    for (const word of ['screenshot-exclusion', 'recording-history', 'view-once-window']) assert.equal(target.rows.filter((r) => r.capability === word).length, 1);
    assert.equal(target.executed, false, 'nothing is executed in the baseline');
    assert.ok(target.commands.length > 0 && target.requirement.length > 0, 'exact commands and host requirements are retained for every target');
  }
  assert.throws(() => cap.parseCapabilityReport({ ...JSON.parse(JSON.stringify(report)), targets: [] }), /refused/);
});

test('MSGR-12.2 AC1 targets: a host identity belongs to a listed target or to none', () => {
  need();
  assert.equal(cap.targetOf(macHost()), 'macos-13-plus');
  assert.equal(cap.targetOf(macHost({ osVersion: '13.0' })), 'macos-13-plus');
  assert.equal(cap.targetOf(macHost({ osVersion: '12.7' })), null, 'macOS 12 is not a target');
  assert.equal(cap.targetOf(win10Host()), 'windows-10');
  assert.equal(cap.targetOf(win11Host()), 'windows-11');
  assert.equal(cap.targetOf(win10Host({ osVersion: '10.0.18363' })), null, 'before version 2004 is not a target');
  assert.equal(cap.targetOf(linuxHost('debian', 'x11')), 'debian-x64-x11');
  assert.equal(cap.targetOf(linuxHost('ubuntu', 'wayland')), 'ubuntu-x64-wayland');
  assert.equal(cap.targetOf(linuxHost('ubuntu', 'x11', { arch: 'arm64' })), null, 'x64 only');
  assert.equal(cap.targetOf(linuxHost('fedora', 'x11')), null);
  assert.equal(cap.targetOf(linuxHost('debian', 'unknown')), null);
});

test('MSGR-12.2 AC1 baseline: unknown, or unsupported where this build has no OS API; evidence null, never certified', () => {
  const report = baseline();
  assert.equal(rowOf(report, 'debian-x64-x11', 'screenshot-exclusion').status, 'unsupported', 'Linux has no exclusion API');
  for (const target of targets) {
    assert.equal(rowOf(report, target, 'reauth-windows-hello').status, 'unsupported', 'Electron 45 has no Windows Hello API');
    assert.equal(rowOf(report, target, 'reauth-password').status, 'unsupported');
    assert.equal(rowOf(report, target, 'reauth-linux').status, 'unsupported');
    assert.equal(rowOf(report, target, 'credential-storage').status, 'unknown');
    for (const row of report.targets.find((t) => t.id === target).rows) {
      assert.ok(['unknown', 'unsupported'].includes(row.status), `${target} ${row.capability} starts ${row.status}`);
      assert.equal(row.evidence, null); assert.equal(row.result, null); assert.equal(row.certified, false);
    }
  }
  assert.equal(rowOf(report, 'macos-13-plus', 'reauth-touch-id').status, 'unknown');
  assert.equal(Object.isFrozen(report) && Object.isFrozen(report.targets[0].rows[0]), true, 'returns are frozen');
});

test('MSGR-12.2 AC1 never from a window flag: an API being present is recorded and never counts as an observation', async () => {
  const report = need().buildCapabilityReport(baseline(), [nativeObservation(macHost(), 'screenshot-exclusion', null, { apiPresent: true, reason: 'screen-permission-denied' })]);
  const row = rowOf(report, 'macos-13-plus', 'screenshot-exclusion');
  assert.equal(row.status, 'unknown'); assert.equal(row.apiPresent, true); assert.equal(row.result, null);
  const { screenshotProtectionAvailable } = await import('../dist/main/screenshot-protection.js');
  assert.equal(screenshotProtectionAvailable('darwin'), true, 'the window flag is available on macOS');
  const decision = cap.protectedDisplayDecision(report, macHost(), ['screenshot-exclusion']);
  assert.deepEqual({ ...decision }, { allow: false, reason: 'unknown' }, 'so protected display stays withheld');
});

test('MSGR-12.2 AC1 never from a simulated adapter: a simulated observation changes no row and is listed under refused', () => {
  const report = need().buildCapabilityReport(baseline(), [nativeObservation(macHost(), 'screenshot-exclusion', 'protected', { source: 'simulated' })]);
  assert.equal(rowOf(report, 'macos-13-plus', 'screenshot-exclusion').status, 'unknown');
  assert.equal(report.targets[0].executed, false);
  assert.deepEqual(report.refused.map((r) => [r.target, r.capability, r.reason]), [['macos-13-plus', 'screenshot-exclusion', 'simulated']]);
});

test('MSGR-12.2 AC1 identical host identity: another build, probe, unlisted host or second host is refused as host-mismatch', () => {
  const refusals = (obs) => need().buildCapabilityReport(baseline(), [obs]).refused.map((r) => r.reason);
  assert.deepEqual(refusals(nativeObservation(macHost({ build: { app: '0.1.0', electron: '44.0.0' } }), 'screenshot-exclusion', 'protected')), ['host-mismatch']);
  assert.deepEqual(refusals(nativeObservation(macHost({ probe: { ...probe, sourceDigest: 'b'.repeat(64) } }), 'screenshot-exclusion', 'protected')), ['host-mismatch']);
  assert.deepEqual(refusals(nativeObservation(macHost({ osVersion: '12.0' }), 'screenshot-exclusion', 'protected')), ['host-mismatch'], 'an unlisted host');
  const two = cap.buildCapabilityReport(baseline(), [nativeObservation(macHost(), 'screenshot-exclusion', 'protected'), nativeObservation(macHost({ arch: 'x64' }), 'recording-history', null)]);
  assert.deepEqual(two.refused.map((r) => r.reason), ['host-mismatch'], 'one executed host identity per target');
});

test('MSGR-12.2 AC1 observations: only an executed native result of the right kind marks a row observed; other targets stay unexecuted', () => {
  const report = need().buildCapabilityReport(baseline(), [
    nativeObservation(macHost(), 'screenshot-exclusion', 'protected'), nativeObservation(macHost(), 'recording-history', null, { reason: 'requires-attended-recorder' }),
    nativeObservation(macHost(), 'credential-storage', 'storage-only'), nativeObservation(macHost(), 'view-once-window', 'authenticated-path'),
    nativeObservation(macHost(), 'reauth-touch-id', 'authenticated-path', { executed: false }), nativeObservation(macHost(), 'reauth-windows-hello', 'authenticated-path'),
  ]);
  const mac = report.targets[0];
  assert.equal(mac.executed, true); assert.deepEqual(mac.host, macHost());
  assert.equal(rowOf(report, 'macos-13-plus', 'screenshot-exclusion').status, 'observed');
  assert.equal(rowOf(report, 'macos-13-plus', 'screenshot-exclusion').evidence, 'test/fixtures/protection/retained/0123456789abcdef/native-fixture.json');
  assert.equal(rowOf(report, 'macos-13-plus', 'recording-history').status, 'unknown', 'an executed probe without a verdict stays unknown');
  assert.equal(rowOf(report, 'macos-13-plus', 'recording-history').reason, 'requires-attended-recorder');
  assert.equal(rowOf(report, 'macos-13-plus', 'credential-storage').result, 'storage-only');
  assert.deepEqual(report.refused.map((r) => `${r.capability}:${r.reason}`), ['view-once-window:invalid-result', 'reauth-touch-id:unobserved', 'reauth-windows-hello:unsupported']);
  for (const other of report.targets.slice(1)) assert.equal(other.executed, false, `${other.id} is incomplete, never passed`);
});

test('MSGR-12.2 AC1 bypasses: each OS lists its documented bypasses', () => {
  const report = baseline();
  const text = (id) => report.targets.find((t) => t.id === id).documentedBypasses.join('\n');
  assert.match(text('macos-13-plus'), /ScreenCaptureKit/); assert.match(text('macos-13-plus'), /external camera|camera/);
  assert.match(text('windows-10'), /before 10 version 2004.*black/); assert.match(text('windows-11'), /Recall/); assert.match(text('windows-11'), /remote desktop/);
  assert.match(text('debian-x64-x11'), /X11.*framebuffer/); assert.match(text('ubuntu-x64-wayland'), /Wayland.*compositor/);
});

test('MSGR-12.2 AC3 matrix: every row is exactly {capability, status in unknown|unsupported|observed, result, apiPresent, evidence, reason, certified}; the parser is strict', () => {
  const report = need().buildCapabilityReport(baseline(), [nativeObservation(macHost(), 'screenshot-exclusion', 'unprotected')]);
  const json = JSON.stringify(report);
  assert.deepEqual(JSON.parse(JSON.stringify(cap.parseCapabilityReport(json))), JSON.parse(json), 'a report round-trips');
  assert.deepEqual(cap.parseCapabilityReport(json).targets[0].host, macHost(), 'OS, compositor, build and probe identity travel with the target');
  const copy = () => JSON.parse(json);
  const mutate = (change) => { const value = copy(); change(value); return value; };
  const refused = [
    ['an unknown field', (v) => { v.extra = 1; }], ['an unknown row field', (v) => { v.targets[0].rows[0].note = 'x'; }],
    ['a merged capability word', (v) => { v.targets[0].rows[0].capability = 'screenshot-and-recording'; }],
    ['a status word of another set', (v) => { v.targets[0].rows[0].status = 'certified'; }], ['a certified row', (v) => { v.targets[0].rows[0].certified = true; }],
    ['an observed row with no result', (v) => { v.targets[0].rows[0].result = null; }], ['an observed row with no evidence', (v) => { v.targets[0].rows[0].evidence = null; }],
    ['an observed row of an unexecuted target', (v) => { v.targets[1].rows[0].status = 'observed'; v.targets[1].rows[0].result = 'protected'; v.targets[1].rows[0].evidence = 'a/b.json'; }],
    ['evidence on an unexecuted target', (v) => { v.targets[1].rows[0].evidence = 'a/b.json'; }], ['an absolute evidence path', (v) => { v.targets[0].rows[0].evidence = '/etc/passwd'; }],
    ['a traversing evidence path', (v) => { v.targets[0].rows[0].evidence = '../x.json'; }], ['a missing host field', (v) => { delete v.targets[0].host.compositor; }],
    ['an unlisted compositor', (v) => { v.targets[0].host.compositor = 'mir'; }], ['a result of the wrong kind', (v) => { v.targets[0].rows[0].result = 'storage-only'; }],
    ['an unblocked release', (v) => { v.release.blocked = false; }], ['another release owner', (v) => { v.release.owner = 'someone'; }],
    ['a shortened outstanding list', (v) => { v.release.outstanding.pop(); }], ['another schema version', (v) => { v.schema = 'msgr-capability-report/2'; }],
    ['a reordered target', (v) => { v.targets.reverse(); }], ['a dropped row', (v) => { v.targets[0].rows.pop(); }],
  ];
  for (const [name, change] of refused) assert.throws(() => cap.parseCapabilityReport(mutate(change)), /capability report refused/, name);
  assert.throws(() => cap.parseCapabilityReport('{'), /refused/); assert.throws(() => cap.parseCapabilityReport(null), /refused/);
});

test('MSGR-12.2 AC3 baseline withholds: protected display is denied over the baseline and every non-certified row, for the right reason', () => {
  const base = baseline();
  const decide = (report, host, required = ['screenshot-exclusion']) => ({ ...need().protectedDisplayDecision(report, host, required) });
  for (const host of [macHost(), win10Host(), win11Host(), linuxHost('debian', 'x11'), linuxHost('ubuntu', 'wayland')]) {
    for (const capability of ['screenshot-exclusion', 'recording-history', 'view-once-window']) assert.equal(decide(base, host, [capability]).allow, false, `${host.os} ${capability}`);
  }
  assert.deepEqual(decide(base, macHost()), { allow: false, reason: 'unknown' });
  assert.deepEqual(decide(base, linuxHost('debian', 'x11')), { allow: false, reason: 'unsupported' });
  assert.deepEqual(decide(base, macHost({ osVersion: '12.0' })), { allow: false, reason: 'host-mismatch' });
  assert.deepEqual(decide(base, macHost(), []), { allow: false, reason: 'unknown' }, 'asking for nothing grants nothing');
  const protectedMac = cap.buildCapabilityReport(base, [nativeObservation(macHost(), 'screenshot-exclusion', 'protected')]);
  assert.deepEqual(decide(protectedMac, macHost()), { allow: false, reason: 'uncertified' }, 'observed protected is still not certified');
  assert.deepEqual(decide(protectedMac, macHost({ osVersion: '15.5' })), { allow: false, reason: 'host-mismatch' }, 'another OS version is not the observed host');
  assert.deepEqual(decide(protectedMac, macHost(), ['view-once-window', 'screenshot-exclusion']), { allow: false, reason: 'unknown' }, 'every required protection must hold');
  const unprotectedMac = cap.buildCapabilityReport(base, [nativeObservation(macHost(), 'screenshot-exclusion', 'unprotected')]);
  assert.deepEqual(decide(unprotectedMac, macHost()), { allow: false, reason: 'unprotected' });
  assert.deepEqual(decide(protectedMac, macHost(), ['screen-capture']), { allow: false, reason: 'unknown' }, 'a made-up capability word is never allowed');
});

test('MSGR-12.2 AC3 certification: no record exists in this build, and an allow needs one for exactly that target and capability', () => {
  need();
  assert.deepEqual([...cap.certifiedRecords()], []); assert.equal(Object.isFrozen(cap.certifiedRecords()), true);
  assert.throws(() => cap.certifiedRecords().push('macos-13-plus:screenshot-exclusion'), TypeError);
  const report = cap.buildCapabilityReport(baseline(), [nativeObservation(macHost(), 'screenshot-exclusion', 'protected')]);
  assert.equal(cap.protectedDisplayDecision(report, macHost(), ['screenshot-exclusion']).allow, false);
  assert.equal(cap.protectedDisplayDecision(report, macHost(), ['screenshot-exclusion'], ['macos-13-plus:view-once-window']).allow, false, 'a record of another capability is not this one');
  assert.deepEqual({ ...cap.protectedDisplayDecision(report, macHost(), ['screenshot-exclusion'], ['macos-13-plus:screenshot-exclusion']) }, { allow: true, reason: 'certified' });
});

test('MSGR-12.2 AC3 release: blocked, owned by MSGR-16.14-DESKTOP, listing every target and capability not certified', () => {
  need();
  const resultFor = (c) => c === 'reauth-touch-id' ? 'authenticated-path' : c === 'credential-storage' ? 'storage-only' : 'protected';
  const everything = cap.buildCapabilityReport(baseline(), capabilityWords.filter((c) => c === 'reauth-touch-id' || !c.startsWith('reauth')).map((c) => nativeObservation(macHost(), c, resultFor(c))));
  for (const report of [baseline(), everything]) {
    assert.equal(report.release.blocked, true); assert.equal(report.release.owner, 'MSGR-16.14-DESKTOP');
    assert.ok(report.release.outstanding.includes('windows-11:screenshot-exclusion') && report.release.outstanding.includes('ubuntu-x64-wayland:credential-storage'));
    assert.ok(report.release.outstanding.includes('macos-13-plus:screenshot-exclusion'), 'an observed row is outstanding until certified');
    assert.ok(!report.release.outstanding.includes('windows-10:reauth-touch-id'), 'a not-applicable row is not outstanding');
  }
});

test('MSGR-12.2 R1 control: screenshotProtectionAvailable still answers by platform alone (MSGR-33.12 behaviour is unchanged)', async () => {
  const { screenshotProtectionAvailable } = await import('../dist/main/screenshot-protection.js');
  assert.deepEqual(['darwin', 'win32', 'linux', 'freebsd'].map((p) => screenshotProtectionAvailable(p)), [true, true, false, false]);
});

test('MSGR-12.2 R2 control: the secret store still refuses the Linux basic_text and unknown backends', async () => {
  const { electronSecretStore } = await import('../dist/main/secret-store.js');
  const { fakeSafeStorage } = await import('./fixtures/fake-secret-store.mjs');
  for (const backend of ['basic_text', 'unknown']) assert.equal(await electronSecretStore(fakeSafeStorage({ backend }), 'linux').availability(), 'unavailable');
  assert.equal(await electronSecretStore(fakeSafeStorage({ backend: 'gnome_libsecret' }), 'linux').availability(), 'available');
});

test('MSGR-12.2 R3 control: the window media protection module keeps its public functions', async () => {
  const media = await import('../dist/main/media-protection.js');
  for (const name of ['bindWindow', 'bindScreenLock']) assert.equal(typeof media[name], 'function', name);
});

test('MSGR-12.2 R4 control: no new renderer capability exists for protection or reauthentication', async () => {
  const { capabilities } = await import('../dist/main/security.js');
  // The regex runs UNMODIFIED over every channel and the exact match list is pinned (no name is carved out): the one allowed match is
  // lock.unlock, owned by MSGR-16.2-DESKTOP, which asks main for ONE OS prompt. A second match, a rename or its removal all fail here.
  assert.deepEqual(Object.keys(capabilities).filter((channel) => /protection|reauth|capab|unlock/i.test(channel)), ['lock.unlock']);
  // It takes NO request field and answers only closed words, so no result, nonce or credential is ever renderer-held (test/app-lock-capability.test.mjs).
  assert.deepEqual(Object.keys(capabilities['lock.unlock'].request), []);
  assert.deepEqual(Object.keys(capabilities['lock.unlock'].response).sort(), ['note', 'reason', 'schemaVersion', 'state']);
});
