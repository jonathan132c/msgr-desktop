// Signed per-OS installers (MSGR-16.17-DESKTOP). `npm run installer` on a native OS-floor host builds the app,
// stages it into the pinned Electron runtime, signs it with the operator's release identity, packages the OS
// installer, signs that, and VERIFIES both with the OS's own tools before it writes any evidence. No packaging
// dependency: every tool is the OS vendor's (codesign/hdiutil/notarytool/stapler/spctl, signtool/makensis,
// dpkg-deb/dpkg-sig). Credentials never enter the repo or argv: the environment names IDENTIFIERS only (a
// keychain identity, a notarytool keychain profile, a certificate-store thumbprint, a GPG key id), each
// shape-checked, so a pasted password or key is refused. Missing credentials or a foreign host yields
// status 'incomplete' with nothing executed; incomplete is never reported as passed. So does a build without a valid
// release update configuration (dist/release-config.json). Nothing here logs a value. MSGR-16.14-DESKTOP owns
// running this on each native host with the release identity; tests run it with simulated tools only.
// MSGR-16.14-DESKTOP adds PROVENANCE to a verified or simulated result (source commit, dist digest, Electron version, release-config digest
// and the packaged native module) and refuses to ship an app whose native libsignal prebuild is absent (`native-module-missing`, before any
// signing step). scripts/release-check.mjs re-derives the same facts from the bytes and the tree and never trusts the recorded ones.
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, cp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const productName = 'Messenger Desktop';
export const packageName = 'messenger-desktop';
/** Installer targets: one per OS-floor report name in test/probe/evidence.mjs osFloors. */
export const installerTargets = Object.freeze({
  'darwin-arm64': { floor: 'macOS 13+', format: 'dmg' }, 'darwin-x64': { floor: 'macOS 13+', format: 'dmg' },
  'win32-x64': { floor: 'Windows 10/11', format: 'exe' }, 'win32-arm64': { floor: 'Windows 10/11', format: 'exe' },
  'linux-x64': { floor: 'Debian/Ubuntu x64', format: 'deb' },
});
/** Operator-supplied identifiers per OS, with the shape each must have (identifiers, never secret material). */
export const signingEnv = Object.freeze({
  darwin: { MSGR_MAC_SIGN_IDENTITY: /^Developer ID Application: [^\n"]{1,120} \([A-Z0-9]{10}\)$/,
    MSGR_MAC_NOTARY_PROFILE: /^[A-Za-z0-9._-]{1,64}$/, MSGR_APP_ID: /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){2,}$/ },
  win32: { MSGR_WIN_CERT_SHA1: /^[0-9A-Fa-f]{40}$/, MSGR_WIN_TIMESTAMP_URL: /^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9._~/-]*)?$/ },
  linux: { MSGR_DEB_SIGN_KEYID: /^([0-9A-F]{16}|[0-9A-F]{40})$/, MSGR_DEB_MAINTAINER: /^[^<>\n]{1,80} <[^<>@\s]+@[^<>@\s]+>$/ },
});

const debArch = { x64: 'amd64', arm64: 'arm64' };
/**
 * The ordered, side-effect-free plan for one target. `host` is the running process platform-arch: installers are
 * built and verified only on their own native host. `release` is the build's update configuration verdict
 * (loadReleaseConfig of dist/release-config.json): an unconfigured build is refused, so no installer ships an
 * updater without the release trust root and feed. Steps are { op: 'stage'|'write'|'exec', ... }; every exec step
 * is a vendor tool with literal arguments (no shell).
 */
export function installerPlan({ target, host, version, env, release, out = 'out/installer', runtime = 'node_modules/electron/dist' }) {
  const spec = installerTargets[target];
  if (!spec) throw new Error(`no installer target ${target}`);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('version must be X.Y.Z');
  const [os, arch] = target.split('-');
  const missing = [];
  if (host !== target) missing.push(`native ${spec.floor} host (${target})`);
  if (release?.state !== 'configured') missing.push(`release update configuration (dist/release-config.json ${release?.reason ?? 'missing'}; set MSGR_RELEASE_CONFIG for the build)`);
  const id = {};
  for (const [name, shape] of Object.entries(signingEnv[os])) {
    const value = env[name];
    if (typeof value !== 'string' || !shape.test(value)) missing.push(name); else id[name] = value;
  }
  const artifact = join(out, `${packageName}-${version}-${target}.${spec.format}`);
  const base = { target, floor: spec.floor, version, artifact };
  if (missing.length > 0) return Object.freeze({ ...base, status: 'incomplete', missing, steps: [] });
  const exec = (tool, ...args) => ({ op: 'exec', tool, args });
  let steps;
  if (os === 'darwin') {
    const app = join(out, `${productName}.app`), plist = join(app, 'Contents/Info.plist');
    const entitlements = 'build/entitlements.mac.plist';
    steps = [{ op: 'stage', target, from: join(runtime, 'Electron.app'), to: app, appDir: join(app, 'Contents/Resources/app'),
      bundleIcon: join(app, 'Contents/Resources/AppIcon.icns') },
      ...[['CFBundleIdentifier', id.MSGR_APP_ID], ['CFBundleName', productName], ['CFBundleDisplayName', productName],
        ['CFBundleIconFile', 'AppIcon.icns'], ['NSMicrophoneUsageDescription', 'Messenger uses the microphone when you record a voice note.'],
        ['CFBundleShortVersionString', version], ['CFBundleVersion', version]].map(([k, v]) => exec('plutil', '-replace', k, '-string', v, plist)),
      exec('codesign', '--force', '--deep', '--options', 'runtime', '--timestamp', '--entitlements', entitlements, '--sign', id.MSGR_MAC_SIGN_IDENTITY, app),
      exec('hdiutil', 'create', '-volname', productName, '-srcfolder', app, '-ov', '-format', 'UDZO', artifact),
      exec('codesign', '--force', '--timestamp', '--sign', id.MSGR_MAC_SIGN_IDENTITY, artifact),
      exec('xcrun', 'notarytool', 'submit', artifact, '--keychain-profile', id.MSGR_MAC_NOTARY_PROFILE, '--wait'),
      exec('xcrun', 'stapler', 'staple', artifact),
      { ...exec('codesign', '--verify', '--deep', '--strict', '--verbose=2', app), verify: true },
      { ...exec('spctl', '--assess', '--type', 'execute', '--verbose', app), verify: true },
      { ...exec('xcrun', 'stapler', 'validate', artifact), verify: true }];
  } else if (os === 'win32') {
    const dir = join(out, productName), exe = join(dir, `${packageName}.exe`);
    const sign = (file) => exec('signtool', 'sign', '/sha1', id.MSGR_WIN_CERT_SHA1, '/fd', 'SHA256', '/tr', id.MSGR_WIN_TIMESTAMP_URL, '/td', 'SHA256', file);
    steps = [{ op: 'stage', target, from: runtime, to: dir, appDir: join(dir, 'resources/app'), rename: ['electron.exe', `${packageName}.exe`] },
      sign(exe),
      exec('makensis', `/DPRODUCT=${productName}`, `/DVERSION=${version}`, `/DSRC=${dir}`, `/DOUT=${artifact}`, `/DEXE=${packageName}.exe`, 'build/installer.nsi'),
      sign(artifact),
      { ...exec('signtool', 'verify', '/pa', '/all', '/v', exe), verify: true },
      { ...exec('signtool', 'verify', '/pa', '/all', '/v', artifact), verify: true }];
  } else {
    const root = join(out, 'deb'), opt = join(root, 'opt', packageName);
    steps = [{ op: 'stage', target, from: runtime, to: opt, appDir: join(opt, 'resources/app'), rename: ['electron', packageName] },
      { op: 'write', path: join(root, 'DEBIAN/control'), text: [`Package: ${packageName}`, `Version: ${version}`, `Architecture: ${debArch[arch]}`,
        `Maintainer: ${id.MSGR_DEB_MAINTAINER}`, 'Section: net', 'Priority: optional', `Description: ${productName}`,
        ' Linked-device MSGR desktop client.', ''].join('\n') },
      { op: 'write', path: join(root, `usr/share/applications/${packageName}.desktop`), text: ['[Desktop Entry]', 'Type=Application',
        `Name=${productName}`, `Exec=/opt/${packageName}/${packageName} %U`,
        `Icon=/opt/${packageName}/resources/app/dist/assets/app-icon-light.png`, 'Categories=Network;InstantMessaging;', ''].join('\n') },
      // Chromium's setuid sandbox helper must be root-owned 4755, or the renderer sandbox cannot start on Linux.
      { op: 'write', path: join(root, 'DEBIAN/postinst'), mode: 0o755, text: ['#!/bin/sh', 'set -e',
        `chmod 4755 /opt/${packageName}/chrome-sandbox`, ''].join('\n') },
      exec('dpkg-deb', '--build', '--root-owner-group', root, artifact),
      exec('dpkg-sig', '--sign', 'builder', '-k', id.MSGR_DEB_SIGN_KEYID, artifact),
      { ...exec('dpkg-sig', '--verify', artifact), verify: true }];
  }
  return Object.freeze({ ...base, status: 'ready', missing: [], signer: os === 'darwin' ? id.MSGR_MAC_SIGN_IDENTITY
    : os === 'win32' ? id.MSGR_WIN_CERT_SHA1 : id.MSGR_DEB_SIGN_KEYID, steps });
}

/**
 * The installed runtime dependency closure (MSGR-12.6-DESKTOP: the pinned native libsignal module the main process
 * loads, plus what it requires): every package.json `dependencies` entry and, transitively, theirs, as node_modules
 * paths. devDependencies (Electron, TypeScript) never ship inside the app. A declared dependency that is not installed
 * throws, so an installer can never ship an app whose main process would fail to load its native module.
 */
export async function runtimeModules(root = '.') {
  const seen = new Set(), queue = Object.keys(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).dependencies ?? {});
  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    let manifest;
    try { manifest = JSON.parse(await readFile(join(root, 'node_modules', name, 'package.json'), 'utf8')); } catch {
      throw new Error(`runtime dependency not installed: ${name}`);
    }
    queue.push(...Object.keys(manifest.dependencies ?? {}));
  }
  return [...seen].sort().map((name) => join('node_modules', name));
}

/** The pinned native crypto/storage module the main process loads (MSGR-12.6-DESKTOP); every installer must package its prebuild for the target. */
export const nativePackage = '@signalapp/libsignal-client';
/**
 * The native module as packaged under `base`/node_modules, re-derived from the files: its package name, installed version and the prebuild's path
 * relative to the package (`prebuilds/<target>/<file>.node`). Null when the package or that target's prebuild is absent.
 */
export async function nativeModuleFacts(target, base = '.') {
  const dir = join(base, 'node_modules', nativePackage);
  try {
    const { version } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    const files = (await readdir(join(dir, 'prebuilds', target))).filter((name) => name.endsWith('.node')).sort();
    return files.length > 0 && typeof version === 'string' ? { package: nativePackage, version, prebuild: `prebuilds/${target}/${files[0]}` } : null;
  } catch { return null; }
}
const textFile = /\.(?:c?js|mjs|json|html|css|md|txt|svg)$/;
/**
 * sha256 over every file of the built `dist/` (sorted, path then bytes; a text file with CRLF line ends read as LF, so a Windows checkout and a
 * Linux one agree) except the operator's release-config.json, which is digested apart.
 */
export async function distDigest(dist = 'dist') {
  const hash = createHash('sha256');
  const walk = async (dir) => {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const path = join(dir, entry.name), shown = relative(dist, path).split('\\').join('/');
      if (entry.isDirectory()) await walk(path);
      else if (shown !== 'release-config.json') {
        const bytes = await readFile(path);
        hash.update(shown).update('\0').update(textFile.test(shown) ? Buffer.from(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1') : bytes).update('\0');
      }
    }
  };
  await walk(dist);
  return hash.digest('hex');
}
/** sha256 of one file, or null when it cannot be read. */
export const fileDigest = async (path) => { try { return createHash('sha256').update(await readFile(path)).digest('hex'); } catch { return null; } };
/** The HEAD commit of the checkout (40 hex), or null outside a git work tree. */
export function gitCommit(cwd = '.') {
  try { const out = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); return /^[0-9a-f]{40}$/.test(out) ? out : null; } catch { return null; }
}

/** Production ports: vendor tools via execFile (no shell), the built app copied into the runtime, real files. */
export const systemPorts = Object.freeze({
  exec: (tool, args) => new Promise((resolve) => { execFile(tool, args, { windowsHide: true }, (error) => resolve(error ? 1 : 0)); }),
  stage: async ({ from, to, appDir, rename: names, bundleIcon, target }) => {
    await rm(to, { recursive: true, force: true }); await cp(from, to, { recursive: true, verbatimSymlinks: true });
    if (names) await rename(join(to, names[0]), join(to, names[1]));
    if (bundleIcon) await cp('build/app-icon.icns', bundleIcon);
    await mkdir(appDir, { recursive: true });
    await cp('dist', join(appDir, 'dist'), { recursive: true }); await cp('package.json', join(appDir, 'package.json'));
    for (const module of await runtimeModules()) await cp(module, join(appDir, module), { recursive: true });
    await cp('LICENSE', join(appDir, 'LICENSE')); // AGPL-3.0-only: every distributed installer carries the license
    // Re-derived from the STAGED app, before any signing step: an app without this target's libsignal prebuild would fail to load its native module.
    if (target && !(await nativeModuleFacts(target, appDir))) throw Object.assign(new Error('the native module prebuild is absent from the staged app'), { code: 'native-module-missing' });
  },
  write: async (path, text, mode = 0o644) => { await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, text); await chmod(path, mode); },
  digest: async (path) => createHash('sha256').update(await readFile(path)).digest('hex'),
  /** What this build packaged (MSGR-16.14-DESKTOP): recorded beside the evidence and re-derived, never trusted, by scripts/release-check.mjs. */
  provenance: async (plan) => ({ commit: gitCommit(), buildDigest: await distDigest(), electron: JSON.parse(await readFile('package.json', 'utf8')).devDependencies?.electron ?? null,
    releaseConfigSha256: await fileDigest(join('dist', 'release-config.json')), nativeModule: await nativeModuleFacts(plan.target) }),
});

/**
 * Runs a ready plan. Evidence (platform/version/digest/signer) is returned only when EVERY step, including each
 * OS verification step, exited 0; a failed step stops the run and yields 'failed' naming that step's tool. Only
 * the production vendor-tool ports (systemPorts) can yield 'verified'; any other exec port (a test fixture) yields
 * 'simulated' with `simulated: true`, which is never a signed release and is never written as evidence.
 */
export async function runInstaller(plan, ports = systemPorts) {
  if (plan.status !== 'ready') return { status: plan.status, target: plan.target, missing: plan.missing };
  for (const [index, step] of plan.steps.entries()) {
    if (step.op === 'stage') {
      try { await ports.stage(step); } catch (error) {
        if (error?.code === 'native-module-missing') return { status: 'failed', target: plan.target, step: index, tool: 'native-module', verify: false, reason: 'native-module-missing' };
        throw error;
      }
    } else if (step.op === 'write') await ports.write(step.path, step.text, step.mode);
    else if ((await ports.exec(step.tool, step.args)) !== 0) return { status: 'failed', target: plan.target, step: index, tool: step.tool, verify: step.verify === true };
  }
  const native = ports === systemPorts;
  return { status: native ? 'verified' : 'simulated', ...(native ? {} : { simulated: true }), target: plan.target, floor: plan.floor,
    version: plan.version, artifact: plan.artifact, sha256: await ports.digest(plan.artifact), signer: plan.signer,
    verifiedBy: plan.steps.filter((s) => s.verify).map((s) => s.tool), ...(ports.provenance ? { provenance: await ports.provenance(plan) } : {}) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { version } = JSON.parse(await readFile(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
  const host = `${process.platform}-${process.arch}`;
  const target = process.argv[2] ?? host;
  // The app's own loader: the installer refuses exactly what the packaged updater would treat as unconfigured.
  const { loadReleaseConfig, releaseConfigFile } = await import('../dist/main/release-config.js');
  const release = loadReleaseConfig(fileURLToPath(new URL(`../dist/${releaseConfigFile}`, import.meta.url)));
  const result = await runInstaller(installerPlan({ target, host, version, env: process.env, release }));
  if (result.status === 'verified') {
    await writeFile(join('out/installer', `${target}-evidence.json`), JSON.stringify(result, null, 2) + '\n');
  }
  // Names only (missing env names, the failing tool), never an env value.
  console.log(JSON.stringify(result.status === 'verified' ? { status: result.status, target, sha256: result.sha256 } : result));
  process.exit(result.status === 'verified' ? 0 : result.status === 'incomplete' ? 3 : 1);
}
