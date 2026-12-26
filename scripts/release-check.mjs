// `npm run release:check` (MSGR-16.14-DESKTOP): the executable release-check / publication gate. It binds installer signing and notarization, the clean
// install / update / uninstall record, the updater trust root and feed, and the native crypto/storage load to the EXACT source, build, version,
// platform and artifact digest, by re-deriving what it can from the bytes and the tree (the artifact's sha256 and size, the git commit, package.json's
// version, the dist/ digest, dist/release-config.json, the signing identifiers' shapes, the libsignal prebuild this commit installs (see systemCheckPorts.nativeModule),
// and the OS's own verification tools on a native host) and authenticating the producer's signed evidence ONLY against the independently configured release policy
// (MSGR_RELEASE_POLICY: a file of msgr-release-policy/1; unset = unconfigured). The decision is src/main/release-gate.ts releaseDecision().
// The whole-release check also reads the tag the publish step uploads to (MSGR_RELEASE_TAG) and resolves it with git in this checkout: a missing tag,
// one that is not v<package.json version> or one that does not resolve to HEAD is refused (tag-mismatch), so checked files reach only their own release.
//   node scripts/release-check.mjs --target <installer target> --artifact <file> [--evidence <signed evidence>] [--manifest <signed update manifest>]
//   node scripts/release-check.mjs --aggregate --artifacts <dir>     (<dir>/<target>/{messenger-desktop-*-<target>.<ext>, <target>-evidence.signed.json,
//                                                                      <target>-update-manifest.json}: every installer target, certification and approvals)
// Exit 0 = authentic (one target) or publishable (the whole release), 1 = refused or simulated, 2 = usage, 3 = incomplete. In this build the production
// certification records and threshold approvals are EMPTY, so an aggregate check can never exit 0. Only systemCheckPorts yield a non-simulated
// verdict: any other port set (the tests') is judged in `fixture` mode, reported SIMULATED and never exits 0. There is deliberately no flag or
// environment variable that injects records, approvals, ports or a mode. Output names reasons and identifier NAMES only, never an environment value.
// MSGR-16.16-DESKTOP: the performance policy is read from the same report scripts/perf-release-check.mjs reads (its decision, owner this ticket).
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, realpathSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestDir } from '../test/evidence-dir.mjs';
import { reportDigest, reportFile, retainedDir } from '../test/fixtures/perf/report-evidence.mjs';
import { releaseConfigFile, loadReleaseConfig } from '../dist/main/release-config.js';
import { releaseDecision } from '../dist/main/release-gate.js';
import { distDigest, fileDigest, gitCommit, installerTargets, nativeModuleFacts, signingEnv } from './installer.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const host = `${process.platform}-${process.arch}`;
const maxFileBytes = 1 << 20;
const usage = 'release-check: usage: release-check --target <target> --artifact <file> [--evidence <signed evidence>] [--manifest <signed update manifest>] | --aggregate --artifacts <dir>';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const osOf = (target) => target.split('-')[0];
const extensionOf = { darwin: 'dmg', win32: 'exe', linux: 'deb' };

/** The OS's own verification tools over the DISTRIBUTED artifact (never the staging tree); a tool that is not installed is `missing`. */
export const verifySteps = (target, artifact) => ({
  darwin: [['codesign', '--verify', '--strict', '--verbose=2', artifact], ['xcrun', 'stapler', 'validate', artifact],
    ['spctl', '--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose', artifact]],
  win32: [['signtool', 'verify', '/pa', '/all', '/v', artifact]],
  linux: [['dpkg-sig', '--verify', artifact]],
})[osOf(target)];
/**
 * MSGR-11.295-DESKTOP nit 4: the longest one OS verification tool (codesign, xcrun stapler, spctl, signtool, dpkg-sig) may run before it is killed. The worst
 * case is every darwin step timing out: 3 x 120 s, far under the release-check job's 60 minutes. Not configurable: no flag or environment variable.
 */
export const verifyStepTimeoutMs = 120_000;
// MSGR-11.295-DESKTOP nit 4: stdio is ignored (no pipe an orphaned grandchild, e.g. xcrun -> stapler, could hold open) and the result is read on 'exit', not
// 'close'. A timed-out tool is SIGKILLed and reads 1 = 'failed', never 'unavailable': 'unavailable' raises no reason in the aggregate scope
// (release-gate.ts:95), so a hung dpkg-sig on the ubuntu aggregate runner must not read as a pass-through.
// The kill timer is our own, cleared on 'error' as well as 'exit': spawn()'s `timeout` option clears its timer only on 'exit', which Node 22 never emits
// for a tool that is not installed (ENOENT), so that timer held the CLI's event loop open for the whole bound after the verdict was printed.
const run = (tool, args, timeoutMs) => new Promise((resolve) => {
  let child, timer, settled = false;
  const settle = (value) => { clearTimeout(timer); if (!settled) { settled = true; resolve(value); } };
  try { child = spawn(tool, args, { windowsHide: true, stdio: 'ignore' }); } catch { resolve(1); return; }
  timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { settle(1); } }, timeoutMs);
  child.on('error', (error) => settle(error.code === 'ENOENT' ? 'missing' : 1));
  child.on('exit', (code, signal) => settle(code === 0 && signal === null ? 0 : 1));
});
async function nativeVerify(target, artifact, timeoutMs = verifyStepTimeoutMs) {
  if (host !== target) return 'unavailable'; // a foreign host cannot verify: incomplete, never verified
  for (const [tool, ...args] of verifySteps(target, artifact)) {
    const result = await run(tool, args, timeoutMs);
    if (result === 'missing') return 'unavailable';
    if (result !== 0) return 'failed';
  }
  return 'verified';
}
async function artifactFacts(path) {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size < 1) return null;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    return { file: basename(path), size: info.size, sha256: hash.digest('hex') };
  } catch { return null; }
}
/** The commit a release tag names in this checkout (refs/tags/<tag> peeled, no shell), or null: only a v<semver> name ever reaches git. */
function tagCommit(cwd, tag) {
  if (typeof tag !== 'string' || !/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) return null;
  try {
    const out = execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return /^[0-9a-f]{40}$/.test(out) ? out : null;
  } catch { return null; }
}
async function boundedBytes(path) {
  try { const info = await stat(path); return info.isFile() && info.size > 0 && info.size <= maxFileBytes ? new Uint8Array(await readFile(path)) : null; } catch { return null; }
}

/** The production ports: every one reads the real tree, files and tools. A test supplies its own and is judged in fixture mode. */
export const systemCheckPorts = Object.freeze({
  commit: async () => gitCommit(root),
  version: async () => JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version ?? null,
  buildDigest: async () => distDigest(join(root, 'dist')).catch(() => null),
  release: async () => { const path = join(root, 'dist', releaseConfigFile); return { release: loadReleaseConfig(path), sha256: await fileDigest(path) }; },
  policy: async () => {
    const path = process.env.MSGR_RELEASE_POLICY;
    if (!path) return null;
    return (await boundedBytes(path)) ?? new Uint8Array(0); // set but unreadable: a malformed policy, never an unset one
  },
  tag: async () => process.env.MSGR_RELEASE_TAG || null,
  tagCommit: async (tag) => tagCommit(root, tag),
  signingMissing: (target) => Object.entries(signingEnv[osOf(target)]).filter(([name, shape]) => !(typeof process.env[name] === 'string' && shape.test(process.env[name]))).map(([name]) => name),
  listDir: async (dir) => (await readdir(dir).catch(() => [])).sort(),
  readBytes: boundedBytes,
  artifact: artifactFacts,
  // MSGR-11.295-DESKTOP nit 1 DECLINED: this re-derives the libsignal prebuild that THIS commit's lockfile installs (npm ci --ignore-scripts, at the commit the
  // stale-source check binds), the same tree installer.mjs stage() copies into the app (refusing native-module-missing before signing when the staged app lacks
  // it) and provenance() records. Reading the published artifact would mean unpacking a dmg / NSIS exe / deb with per-OS tools (hdiutil attach, 7-Zip, dpkg-deb)
  // that this check does not run: behavior beyond the nit. The artifact's own bytes are bound to the trusted evidence by sha256 (wrong-digest) and its payload by
  // the OS signature tools (codesign, signtool, dpkg-sig); loading the module from the INSTALLED artifact is the attended native-crypto-storage-load row.
  nativeModule: async (target) => nativeModuleFacts(target, root),
  verify: nativeVerify,
  performance: async () => {
    const digest = await reportDigest();
    const report = await readFile(new URL(reportFile, digestDir(retainedDir, digest)), 'utf8').catch(() => null);
    return { report, digest };
  },
});

function parse(argv) {
  const known = new Set(['--target', '--artifact', '--evidence', '--manifest', '--artifacts']);
  const args = { aggregate: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--aggregate') { args.aggregate = true; continue; }
    if (!known.has(flag) || typeof argv[i + 1] !== 'string' || argv[i + 1].startsWith('--') || Object.hasOwn(args, flag.slice(2))) return null;
    args[flag.slice(2)] = argv[++i];
  }
  if (args.aggregate) return Object.keys(args).length === 2 && args.artifacts ? args : null;
  return args.target && Object.hasOwn(installerTargets, args.target) && args.artifact && !args.artifacts ? args : null;
}

async function inputFor(ports, target, files) {
  const artifact = files.artifact ? await ports.artifact(files.artifact) : null;
  const manifest = files.manifest ? await ports.readBytes(files.manifest) : null;
  return { target, evidence: files.evidence ? await ports.readBytes(files.evidence) : null, artifact, manifest, manifestSha256: manifest ? sha256(manifest) : null,
    verification: artifact ? await ports.verify(target, files.artifact) : 'unavailable', nativeModule: await ports.nativeModule(target), signingMissing: await ports.signingMissing(target) };
}
async function aggregateFiles(ports, dir, target) {
  const at = join(dir, target), names = await ports.listDir(at);
  const found = names.filter((name) => new RegExp(`^messenger-desktop-.+-${target}\\.${extensionOf[osOf(target)]}$`).test(name));
  return { artifact: found.length === 1 ? join(at, found[0]) : null, evidence: join(at, `${target}-evidence.signed.json`), manifest: join(at, `${target}-update-manifest.json`) };
}

/** Runs the check; returns { code, lines, verdict } (the caller prints), so a test drives it without a process. */
export async function releaseCheck(argv, ports = systemCheckPorts) {
  const args = parse(argv);
  if (!args) return { code: 2, lines: [usage], verdict: null };
  const production = ports === systemCheckPorts;
  const [commit, version, buildDigest, config, policy] = await Promise.all([ports.commit(), ports.version(), ports.buildDigest(), ports.release(), ports.policy()]);
  const targets = [];
  for (const target of args.aggregate ? Object.keys(installerTargets) : [args.target]) {
    targets.push(await inputFor(ports, target, args.aggregate ? await aggregateFiles(ports, args.artifacts, target)
      : { artifact: args.artifact, evidence: args.evidence ?? null, manifest: args.manifest ?? null }));
  }
  const perf = args.aggregate ? await ports.performance() : null;
  const tag = args.aggregate ? await ports.tag() : null, tagged = tag ? await ports.tagCommit(tag) : null;
  const verdict = releaseDecision({ mode: production ? 'production' : 'fixture', scope: args.aggregate ? 'release' : 'target', policy,
    rederived: { commit, version, buildDigest, release: config.release, releaseConfigSha256: config.sha256, tag, tagCommit: tagged }, targets, perfReport: perf?.report ?? null, perfDigest: perf?.digest });
  const ok = production && (verdict.status === 'publishable' || verdict.status === 'authentic');
  const code = ok ? 0 : verdict.status === 'incomplete' ? 3 : 1;
  const shown = verdict.outstanding.slice(0, 40);
  const lines = [`release-check: ${verdict.status.toUpperCase()}${verdict.status === 'simulated' ? ' (simulated: never a release)' : ''} (owner ${verdict.owner})`,
    `reasons: ${verdict.reasons.length ? verdict.reasons.join(', ') : 'none'}`, `outstanding: ${verdict.outstanding.length}`, ...shown.map((item) => `  - ${item}`),
    ...(verdict.outstanding.length > shown.length ? [`  ... ${verdict.outstanding.length - shown.length} more`] : []),
    ...(ok ? targets.filter((t) => t.artifact).map((t) => `sha256 ${t.artifact.sha256}  ${t.target}/${t.artifact.file}`) : [])];
  return { code, lines, verdict };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const { code, lines } = await releaseCheck(process.argv.slice(2));
  (code === 2 ? process.stderr : process.stdout).write(`${lines.join('\n')}\n`);
  process.exitCode = code;
}
