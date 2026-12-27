// MSGR-16.17-DESKTOP: the signed per-OS installer pipeline (scripts/installer.mjs). The plan and its runner are
// the production code `npm run installer` executes; here the vendor tools are replaced by a recording exec port,
// so the order (sign before package, verify last), the credential refusals and the evidence rule are pinned on
// every host. Real signing and OS verification need the native host and release identity: those stay incomplete.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { distDigest, installerPlan, installerTargets, nativeModuleFacts, runInstaller, signingEnv, systemPorts } from '../scripts/installer.mjs';
import { parseReleaseConfig, releaseConfigFormat } from '../dist/main/release-config.js';
import { feedUrl, trusted } from './fixtures/update/make-fixtures.mjs';
import { osFloors } from './probe/evidence.mjs';

const env = { MSGR_MAC_SIGN_IDENTITY: 'Developer ID Application: MSGR Test (ABCDE12345)', MSGR_MAC_NOTARY_PROFILE: 'msgr-notary',
  MSGR_APP_ID: 'org.example.msgr-desktop', MSGR_WIN_CERT_SHA1: 'a'.repeat(40), MSGR_WIN_TIMESTAMP_URL: 'https://timestamp.example/rfc3161',
  MSGR_DEB_SIGN_KEYID: '0123456789ABCDEF', MSGR_DEB_MAINTAINER: 'MSGR Release <release@example.invalid>' };
// A configured FIXTURE build (test signer, fixture feed) through the app's own parser: never a production default.
const release = parseReleaseConfig(Buffer.from(JSON.stringify({ format: releaseConfigFormat, trustRoot: trusted.trustRoot, feedUrl })));
const plan = (target, extra = {}) => installerPlan({ target, host: target, version: '1.2.3', env, release, ...extra });
const tools = (p) => p.steps.filter((s) => s.op === 'exec')
  .map((s) => `${s.tool} ${s.args[0]}${s.args[0] === 'notarytool' || s.args[0] === 'stapler' ? ` ${s.args[1]}` : ''}`);
const recorder = (fail = () => false) => { const calls = []; return { calls, ports: {
  exec: async (tool, args) => { calls.push(`${tool} ${args.join(' ')}`); return fail(tool, args) ? 1 : 0; },
  stage: async (s) => { calls.push(`stage ${s.to}`); }, write: async (p) => { calls.push(`write ${p}`); }, digest: async () => 'f'.repeat(64) } }; };

test('every OS-floor launch report name has an installer target with the same floor', () => {
  for (const { floor, reports } of osFloors) {
    for (const report of reports) assert.equal(installerTargets[report.replace(/\.json$/, '')]?.floor, floor, report);
  }
  assert.deepEqual(Object.keys(installerTargets).sort(), osFloors.flatMap((f) => f.reports).map((r) => r.replace(/\.json$/, '')).sort());
});
test('macOS: hardened-runtime sign, dmg, sign, notarize, staple, then codesign/spctl/stapler verification', () => {
  const p = plan('darwin-arm64');
  assert.equal(p.status, 'ready'); assert.equal(p.artifact, 'out/installer/messenger-desktop-1.2.3-darwin-arm64.dmg');
  assert.equal(p.steps[0].bundleIcon, join('out', 'installer', 'Messenger Desktop.app', 'Contents', 'Resources', 'AppIcon.icns'));
  assert.ok(p.steps.some((s) => s.tool === 'plutil' && s.args.includes('CFBundleIconFile') && s.args.includes('AppIcon.icns')));
  assert.deepEqual(tools(p).filter((t) => !t.startsWith('plutil')), ['codesign --force', 'hdiutil create', 'codesign --force',
    'xcrun notarytool submit', 'xcrun stapler staple', 'codesign --verify', 'spctl --assess', 'xcrun stapler validate']);
  const appSign = p.steps.find((s) => s.tool === 'codesign');
  for (const arg of ['--options', 'runtime', '--timestamp', 'build/entitlements.mac.plist', env.MSGR_MAC_SIGN_IDENTITY]) assert.ok(appSign.args.includes(arg), arg);
  assert.ok(p.steps.some((step) => step.tool === 'plutil' && step.args.includes('NSMicrophoneUsageDescription')));
  assert.deepEqual(p.steps.filter((s) => s.verify).map((s) => s.tool), ['codesign', 'spctl', 'xcrun']);
});
test('Windows: signtool signs the app, makensis packages, signtool signs and verifies (/pa) both', () => {
  const p = plan('win32-x64');
  assert.deepEqual(tools(p), ['signtool sign', 'makensis /DPRODUCT=Messenger Desktop', 'signtool sign', 'signtool verify', 'signtool verify']);
  for (const s of p.steps.filter((x) => x.tool === 'signtool' && x.args[0] === 'sign')) {
    assert.deepEqual(s.args.slice(0, 9), ['sign', '/sha1', env.MSGR_WIN_CERT_SHA1, '/fd', 'SHA256', '/tr', env.MSGR_WIN_TIMESTAMP_URL, '/td', 'SHA256']);
  }
  assert.ok(p.steps.filter((s) => s.verify).every((s) => s.args.includes('/pa')));
});
test('Debian/Ubuntu: dpkg-deb builds amd64, dpkg-sig signs with the key id, then verifies', () => {
  const p = plan('linux-x64');
  assert.deepEqual(tools(p), ['dpkg-deb --build', 'dpkg-sig --sign', 'dpkg-sig --verify']);
  assert.match(p.steps.find((s) => s.op === 'write' && s.path.endsWith('control')).text, /^Package: messenger-desktop\nVersion: 1\.2\.3\nArchitecture: amd64\n/);
  const postinst = p.steps.find((s) => s.op === 'write' && s.path.endsWith('DEBIAN/postinst'));
  assert.equal(postinst.mode, 0o755); assert.match(postinst.text, /\nchmod 4755 \/opt\/messenger-desktop\/chrome-sandbox\n/);
  assert.ok(p.steps.indexOf(postinst) < p.steps.findIndex((s) => s.tool === 'dpkg-deb'), 'maintainer script written before the build');
});
test('missing, malformed or secret-shaped credentials leave the target incomplete with nothing to execute', () => {
  const pastedSecret = 'correct horse battery staple, the release password';
  for (const [os, target] of [['darwin', 'darwin-x64'], ['win32', 'win32-arm64'], ['linux', 'linux-x64']]) {
    const names = Object.keys(signingEnv[os]);
    assert.deepEqual(installerPlan({ target, host: target, version: '1.2.3', env: {}, release }).missing, names);
    const p = installerPlan({ target, host: target, version: '1.2.3', release, env: Object.fromEntries(names.map((n) => [n, pastedSecret])) });
    assert.equal(p.status, 'incomplete'); assert.deepEqual(p.steps, []); assert.deepEqual(p.missing, names);
    assert.ok(!JSON.stringify(p).includes(pastedSecret), 'a refused value is never echoed');
  }
});
test('an installer is built only on its own native host', () => {
  const p = installerPlan({ target: 'win32-x64', host: 'darwin-arm64', version: '1.2.3', env, release });
  assert.equal(p.status, 'incomplete'); assert.deepEqual(p.missing, ['native Windows 10/11 host (win32-x64)']); assert.deepEqual(p.steps, []);
  assert.throws(() => installerPlan({ target: 'linux-arm64', host: 'linux-arm64', version: '1.2.3', env, release }), /no installer target/);
});
test('the release command refuses an unconfigured or invalid update configuration and executes nothing', async () => {
  for (const [verdict, reason] of [[undefined, 'missing'], [{ state: 'unconfigured', reason: 'missing' }, 'missing'],
    [parseReleaseConfig(Buffer.from('{"format":"msgr-release-config/1"}')), 'invalid']]) {
    for (const target of Object.keys(installerTargets)) {
      const p = installerPlan({ target, host: target, version: '1.2.3', env, release: verdict });
      assert.equal(p.status, 'incomplete', target); assert.deepEqual(p.steps, []);
      assert.deepEqual(p.missing, [`release update configuration (dist/release-config.json ${reason}; set MSGR_RELEASE_CONFIG for the build)`]);
    }
  }
  const none = recorder();
  assert.equal((await runInstaller(installerPlan({ target: 'linux-x64', host: 'linux-x64', version: '1.2.3', env }), none.ports)).status, 'incomplete');
  assert.deepEqual(none.calls, []);
});
test('the runner reports simulated (never verified) success through fixture tools, only after every step exits 0', async () => {
  const ok = recorder();
  const result = await runInstaller(plan('linux-x64'), ok.ports);
  assert.deepEqual(result, { status: 'simulated', simulated: true, target: 'linux-x64', floor: 'Debian/Ubuntu x64', version: '1.2.3',
    artifact: 'out/installer/messenger-desktop-1.2.3-linux-x64.deb', sha256: 'f'.repeat(64), signer: env.MSGR_DEB_SIGN_KEYID, verifiedBy: ['dpkg-sig'] });
  assert.equal(ok.calls.at(-1), 'dpkg-sig --verify out/installer/messenger-desktop-1.2.3-linux-x64.deb');
  const bad = recorder((tool, args) => tool === 'spctl' && args[0] === '--assess');
  const failed = await runInstaller(plan('darwin-arm64'), bad.ports);
  assert.deepEqual({ status: failed.status, tool: failed.tool, verify: failed.verify }, { status: 'failed', tool: 'spctl', verify: true });
  assert.equal('sha256' in failed, false, 'a failed verification produces no digest evidence');
  assert.equal(bad.calls.some((c) => c.startsWith('xcrun stapler validate')), false, 'the run stops at the failed step');
  const none = recorder();
  assert.deepEqual(await runInstaller(installerPlan({ target: 'linux-x64', host: 'linux-x64', version: '1.2.3', env: {}, release }), none.ports),
    { status: 'incomplete', target: 'linux-x64', missing: Object.keys(signingEnv.linux) });
  assert.deepEqual(none.calls, [], 'an incomplete plan executes nothing');
});
test('the production runner and staging ports lay out the Debian package; a failed tool leaves no evidence', async () => {
  // Production stage/write/digest ports (they copy this checkout's built dist/, package.json and LICENSE) into a
  // temporary out dir with a stand-in Electron runtime; only the vendor tools are simulated.
  const dir = await mkdtemp(join(tmpdir(), 'msgr-installer-'));
  try {
    const runtime = join(dir, 'runtime'); await mkdir(runtime);
    await writeFile(join(runtime, 'electron'), 'runtime'); await writeFile(join(runtime, 'chrome-sandbox'), 'sandbox');
    const p = plan('linux-x64', { out: join(dir, 'out'), runtime });
    const tools = [];
    const exec = async (tool, args) => {
      tools.push(`${tool} ${args[0]}`);
      if (tool === 'dpkg-deb') await writeFile(args.at(-1), 'simulated deb');
      return 0;
    };
    const result = await runInstaller(p, { ...systemPorts, exec });
    assert.equal(result.status, 'simulated'); assert.equal(result.simulated, true);
    // MSGR-16.14-DESKTOP: the production ports record what was packaged (re-derived by scripts/release-check.mjs, never trusted from here).
    assert.match(result.provenance.buildDigest, /^[0-9a-f]{64}$/); assert.equal(result.provenance.buildDigest, await distDigest('dist'));
    assert.ok(result.provenance.commit === null || /^[0-9a-f]{40}$/.test(result.provenance.commit));
    assert.equal(result.provenance.electron, JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).devDependencies.electron);
    assert.deepEqual(result.provenance.nativeModule, { package: '@signalapp/libsignal-client', version: JSON.parse(await readFile(new URL('../node_modules/@signalapp/libsignal-client/package.json', import.meta.url), 'utf8')).version,
      prebuild: 'prebuilds/linux-x64/@signalapp+libsignal-client.node' });
    assert.deepEqual(tools, ['dpkg-deb --build', 'dpkg-sig --sign', 'dpkg-sig --verify']);
    const opt = join(dir, 'out/deb/opt/messenger-desktop');
    for (const file of ['messenger-desktop', 'chrome-sandbox', 'resources/app/package.json', 'resources/app/LICENSE',
      'resources/app/dist/main/main.js', 'resources/app/dist/main/release-config.js', 'resources/app/dist/renderer/index.html',
      'resources/app/dist/preload/preload.cjs', 'resources/app/dist/assets/app-icon-light.png',
      'resources/app/dist/assets/app-icon-dark.png',
      // MSGR-12.6-DESKTOP: the main process loads the pinned native libsignal module, so the app ships it and its prebuild.
      'resources/app/node_modules/@signalapp/libsignal-client/package.json',
      'resources/app/node_modules/@signalapp/libsignal-client/dist/index.js',
      'resources/app/node_modules/node-gyp-build/package.json']) assert.ok((await stat(join(opt, file))).isFile(), file);
    await assert.rejects(stat(join(opt, 'resources/app/node_modules/electron')), 'devDependencies never ship inside the app');
    await assert.rejects(stat(join(opt, 'electron')), 'the runtime binary is renamed to the product');
    const launcher = await readFile(join(dir, 'out/deb/usr/share/applications/messenger-desktop.desktop'), 'utf8');
    assert.ok(launcher.includes('\nIcon=/opt/messenger-desktop/resources/app/dist/assets/app-icon-light.png\n'));
    assert.match(await readFile(join(dir, 'out/deb/DEBIAN/control'), 'utf8'), /^Package: messenger-desktop\nVersion: 1\.2\.3\nArchitecture: amd64\n/);
    assert.equal((await stat(join(dir, 'out/deb/DEBIAN/postinst'))).mode & 0o777, 0o755);
    const failing = await runInstaller(plan('linux-x64', { out: join(dir, 'out2'), runtime }),
      { ...systemPorts, exec: async (tool) => (tool === 'dpkg-sig' ? 2 : 0) });
    assert.deepEqual({ status: failing.status, tool: failing.tool }, { status: 'failed', tool: 'dpkg-sig' });
    assert.equal('sha256' in failing, false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('MSGR-16.14: an app staged without the target\'s libsignal prebuild fails native-module-missing before any signing step', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-installer-native-'));
  try {
    const runtime = join(dir, 'runtime'); await mkdir(runtime);
    await writeFile(join(runtime, 'electron'), 'runtime'); await writeFile(join(runtime, 'chrome-sandbox'), 'sandbox');
    const executed = [];
    const exec = async (tool) => { executed.push(tool); return 0; };
    // The same production staging, asked for a target whose prebuild the installed package does not carry.
    const stage = (step) => systemPorts.stage({ ...step, target: 'plan9-x64' });
    const result = await runInstaller(plan('linux-x64', { out: join(dir, 'out'), runtime }), { ...systemPorts, exec, stage });
    assert.deepEqual(result, { status: 'failed', target: 'linux-x64', step: 0, tool: 'native-module', verify: false, reason: 'native-module-missing' });
    assert.deepEqual(executed, [], 'nothing was signed, packaged or verified');
    // A stage failure that is not this one still propagates (never swallowed into a result).
    await assert.rejects(runInstaller(plan('linux-x64', { out: join(dir, 'out2'), runtime }), { ...systemPorts, exec, stage: async () => { throw new Error('disk full'); } }), /disk full/);
  } finally { await rm(dir, { recursive: true, force: true }); }
  for (const target of Object.keys(installerTargets)) {
    const facts = await nativeModuleFacts(target);
    assert.equal(facts.package, '@signalapp/libsignal-client', target);
    assert.match(facts.prebuild, new RegExp(`^prebuilds/${target}/[^/]+\\.node$`));
    for (const step of plan(target).steps.filter((s) => s.op === 'stage')) assert.equal(step.target, target, 'every stage step names its target');
  }
  assert.equal(await nativeModuleFacts('plan9-x64'), null);
});
test('MSGR-16.14: the dist digest is over the built bytes (CRLF-insensitive for text), and the operator\'s release-config.json is digested apart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-dist-digest-'));
  try {
    const dist = join(dir, 'dist'); await mkdir(join(dist, 'main'), { recursive: true });
    await writeFile(join(dist, 'main', 'a.js'), 'one\ntwo\n'); await writeFile(join(dist, 'logo.png'), Buffer.from([1, 2, 3, 13, 10, 4]));
    const base = await distDigest(dist);
    assert.match(base, /^[0-9a-f]{64}$/);
    await writeFile(join(dist, 'release-config.json'), '{"format":"msgr-release-config/1"}');
    assert.equal(await distDigest(dist), base, 'the release configuration is not part of the build digest');
    await writeFile(join(dist, 'main', 'a.js'), 'one\r\ntwo\r\n');
    assert.equal(await distDigest(dist), base, 'a Windows checkout and a Linux one agree on text');
    await writeFile(join(dist, 'logo.png'), Buffer.from([1, 2, 3, 10, 4]));
    assert.notEqual(await distDigest(dist), base, 'binary bytes are never normalized');
    await writeFile(join(dist, 'logo.png'), Buffer.from([1, 2, 3, 13, 10, 4])); await writeFile(join(dist, 'main', 'a.js'), 'one\ntwo!\n');
    assert.notEqual(await distDigest(dist), base, 'a changed source byte is a different build');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('the NSIS script and entitlements the plan names exist; entitlements grant JIT and audio input', async () => {
  const nsi = await readFile(new URL('../build/installer.nsi', import.meta.url), 'utf8');
  for (const define of ['PRODUCT', 'VERSION', 'SRC', 'OUT', 'EXE']) assert.match(nsi, new RegExp(`!ifndef ${define}\\n`));
  assert.match(nsi, /RequestExecutionLevel user/);
  assert.ok(nsi.includes('\nIcon "app-icon.ico"\n'));
  assert.ok(nsi.includes('"" "$INSTDIR\\app-icon.ico"'));
  // Uninstall removes a whole tree only because the install folder is fixed: no directory page lets a user point it elsewhere.
  assert.match(nsi, /\nInstallDir "\$LOCALAPPDATA\\Programs\\\$\{PRODUCT\}"\n/);
  assert.doesNotMatch(nsi, /^\s*Page\s+directory\b/mi, 'the install folder is not user-selectable');
  const entitlements = await readFile(new URL('../build/entitlements.mac.plist', import.meta.url), 'utf8');
  assert.deepEqual([...entitlements.matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]),
    ['com.apple.security.cs.allow-jit', 'com.apple.security.device.audio-input']);
});
test('the per-OS signed-installer contract rows stay incomplete until the operator verifies on the native host', async () => {
  const contract = await readFile(new URL('../contracts/msgr-16-17-desktop.yaml', import.meta.url), 'utf8');
  assert.match(contract, /\n  pipeline: scripts\/installer\.mjs\n/);
  for (const floor of ['macOS 13\\+', 'Windows 10/11', 'Debian/Ubuntu x64']) {
    assert.match(contract, new RegExp(`- item: signed installer, ${floor}[^\\n]*\\n  status: incomplete\\n`));
  }
});
