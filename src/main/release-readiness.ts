import { baselineMatrix, certificationOwner, type Capability } from './protection-capability.js';
import { hostIds, performanceTargets, specConflict, type TargetId } from './performance-policy.js';

/**
 * The release-readiness manifest (MSGR-16.14-DESKTOP; pure, no electron import, no I/O, nothing logs, deep-frozen). It retains EVERY
 * attended obligation a desktop release needs before it may be published, as `msgr-release-readiness/1` rows: per installer target
 * the signing, notarization, clean install, update, uninstall, native crypto/storage load and updater trust/feed checks; per protection
 * target the capture / recording / view-once / reauthentication rows MSGR-12.2, 16.2, 16.3, 14.14 and 15.12 consume; one aggregate
 * accessibility row; one row per performance target and the unresolved 400 MB memory decision of MSGR-16.16.
 *
 * Every row names its owner (the MSGR operator), the exact commands that produce and verify it, the host it needs and the credential
 * IDENTIFIER names it needs (never a value), and carries status `incomplete`: this build never ran an attended check, so none may read
 * as passed. parseReadiness() refuses any other status. Nothing here authorizes anything: release-gate.ts decides, from authenticated
 * evidence, certification records and approvals that this module neither holds nor accepts.
 */
export const readinessSchema = 'msgr-release-readiness/1';
export const operatorOwner = 'MSGR operator';
export const certifiedBy = 'MSGR-16.14-DESKTOP';
/** The five installer targets (scripts/installer.mjs installerTargets: a test pins the equality). */
export const installerTargetIds = Object.freeze(['darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64', 'linux-x64'] as const);
export type InstallerTarget = (typeof installerTargetIds)[number];
export type SigningOs = 'darwin' | 'win32' | 'linux';
/** The signing identifier NAMES per OS (scripts/installer.mjs signingEnv keys: a test pins the equality). Never a value. */
export const signingIdentifiers: Readonly<Record<SigningOs, readonly string[]>> = Object.freeze({
  darwin: Object.freeze(['MSGR_MAC_SIGN_IDENTITY', 'MSGR_MAC_NOTARY_PROFILE', 'MSGR_APP_ID']),
  win32: Object.freeze(['MSGR_WIN_CERT_SHA1', 'MSGR_WIN_TIMESTAMP_URL']),
  linux: Object.freeze(['MSGR_DEB_SIGN_KEYID', 'MSGR_DEB_MAINTAINER']),
});
export const osOf = (target: string): SigningOs => (target.startsWith('darwin-') ? 'darwin' : target.startsWith('win32-') ? 'win32' : 'linux');

export const obligationKinds = Object.freeze(['sign', 'notarize', 'clean-install', 'update', 'uninstall', 'native-crypto-storage-load', 'updater-trust-feed',
  'protection', 'accessibility', 'performance', 'memory-decision'] as const);
export type ObligationKind = (typeof obligationKinds)[number];
export interface Obligation {
  readonly id: string; readonly kind: ObligationKind; readonly target: string; readonly consumer: string;
  readonly owner: typeof operatorOwner; readonly certifiedBy: typeof certifiedBy; readonly host: string; readonly credentials: readonly string[];
  readonly produce: string; readonly verify: string; readonly detail: string; readonly status: 'incomplete';
}
const fields = Object.freeze(['id', 'kind', 'target', 'consumer', 'owner', 'certifiedBy', 'host', 'credentials', 'produce', 'verify', 'detail', 'status']);

const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === 'object') { for (const inner of Object.values(value)) deepFreeze(inner); Object.freeze(value); }
  return value;
};

const floorOf = (target: string): string => (target.startsWith('darwin-') ? 'macOS 13+' : target.startsWith('win32-') ? 'Windows 10/11' : 'Debian/Ubuntu x64');
const nativeHost = (target: string): string => `a native ${floorOf(target)} ${target} host (the installer is built and verified only on its own host)`;
const artifact = (target: string): string => `out/installer/messenger-desktop-<version>-${target}.${target.startsWith('darwin-') ? 'dmg' : target.startsWith('win32-') ? 'exe' : 'deb'}`;
const produceInstaller = (target: string): string => `MSGR_RELEASE_CONFIG=<operator msgr-release-config/1 file> npm run installer -- ${target}`;
const releaseCheck = (target: string): string => `node scripts/release-check.mjs --target ${target} --artifact ${artifact(target)} --evidence <signed evidence ${target}> --manifest <signed update manifest ${target}>`;
/** Where each installer row's attended variants differ: Windows 10 vs 11, Debian vs Ubuntu. */
const variantsOf = (target: string): readonly string[] => (target.startsWith('win32-') ? ['windows-10', 'windows-11'] : target.startsWith('linux-') ? ['debian', 'ubuntu'] : ['']);

const verifySign = (target: string): string => target.startsWith('darwin-')
  ? 'codesign --verify --deep --strict --verbose=2 "out/installer/Messenger Desktop.app" && spctl --assess --type execute --verbose "out/installer/Messenger Desktop.app"'
  : target.startsWith('win32-')
    ? `signtool verify /pa /all /v "out/installer/Messenger Desktop/messenger-desktop.exe" && signtool verify /pa /all /v ${artifact(target)}`
    : `dpkg-sig --verify ${artifact(target)}`;
const cleanInstall = (target: string): [string, string] => target.startsWith('darwin-')
  ? [`hdiutil attach ${artifact(target)} && cp -R "/Volumes/Messenger Desktop/Messenger Desktop.app" /Applications/`,
    'spctl --assess --type execute --verbose "/Applications/Messenger Desktop.app" && open "/Applications/Messenger Desktop.app" (attended: the link screen shows)']
  : target.startsWith('win32-')
    ? [`run ${artifact(target)} as a standard user on a clean Windows install (per-user install under %LOCALAPPDATA%\\Programs\\Messenger Desktop)`,
      'signtool verify /pa /all /v "%LOCALAPPDATA%\\Programs\\Messenger Desktop\\messenger-desktop.exe" (attended: the link screen shows)']
    : [`sudo apt install ./${artifact(target)}`,
      'dpkg -s messenger-desktop && stat -c %a /opt/messenger-desktop/chrome-sandbox (must print 4755) (attended: the link screen shows)'];
const uninstall = (target: string): [string, string] => target.startsWith('darwin-')
  ? ['move "/Applications/Messenger Desktop.app" to the Trash', 'test ! -e "/Applications/Messenger Desktop.app" (attended: no Messenger process remains)']
  : target.startsWith('win32-')
    ? ['run "%LOCALAPPDATA%\\Programs\\Messenger Desktop\\Uninstall.exe" (the NSIS uninstaller of build/installer.nsi)',
      'the install folder and its Start Menu entry are gone (attended: no Messenger process remains)']
    : ['sudo apt remove messenger-desktop', 'dpkg -s messenger-desktop reports not installed and /opt/messenger-desktop is gone'];

const installerRows = (): Obligation[] => {
  const rows: Obligation[] = [];
  const add = (target: string, kind: ObligationKind, variant: string, produce: string, verify: string, detail = ''): void => {
    const os = osOf(target);
    rows.push({ id: `${target}:${kind}${variant ? `@${variant}` : ''}`, kind, target, consumer: 'MSGR-16.17-DESKTOP', owner: operatorOwner, certifiedBy,
      host: variant ? `${nativeHost(target)}, ${variant}` : nativeHost(target), credentials: [...signingIdentifiers[os]], produce, verify, detail, status: 'incomplete' });
  };
  for (const target of installerTargetIds) {
    add(target, 'sign', '', produceInstaller(target), verifySign(target), 'actual signing is release-blocking: nothing was signed by this build');
    if (target.startsWith('darwin-')) {
      add(target, 'notarize', '', produceInstaller(target), `xcrun stapler validate ${artifact(target)}`, 'xcrun notarytool submit ... --keychain-profile "$MSGR_MAC_NOTARY_PROFILE" --wait, then xcrun stapler staple (run by the installer plan)');
    }
    for (const variant of variantsOf(target)) {
      const [install, verifyInstall] = cleanInstall(target), [remove, verifyRemove] = uninstall(target);
      add(target, 'clean-install', variant, install, verifyInstall);
      add(target, 'update', variant, `${produceInstaller(target)} for version N and N+1, publish N+1's signed manifest at the release feed, launch N`,
        `${releaseCheck(target)} (attended: Settings shows the signed offer N+1, update.status state ready, then update.install replaces the app)`);
      add(target, 'uninstall', variant, remove, verifyRemove);
    }
    add(target, 'native-crypto-storage-load', '', 'npm run probe (on this host: the pinned @signalapp/libsignal-client prebuild loads and the encrypted device store opens)',
      `the launch probe's ${target} report (judged by test/probe-evidence.test.mjs) holds every required check passed, and resources/app/node_modules/@signalapp/libsignal-client/prebuilds/${target}/*.node is inside the installed app`);
    add(target, 'updater-trust-feed', '', `MSGR_RELEASE_CONFIG=<operator msgr-release-config/1 file> npm run build, then ${produceInstaller(target)}`,
      releaseCheck(target), 'the build-time trust root and https feed are the operator\'s; the signed manifest must verify against that trust root and name this artifact\'s digest');
  }
  return rows;
};

const consumerOf = (capability: Capability): string => capability === 'screenshot-exclusion' ? 'MSGR-16.3-DESKTOP, MSGR-15.12-DESKTOP' : capability === 'recording-history' ? 'MSGR-16.3-DESKTOP'
  : capability === 'view-once-window' ? 'MSGR-14.14-DESKTOP' : 'MSGR-16.2-DESKTOP';
const protectionRows = (): Obligation[] => {
  const baseline = baselineMatrix({ app: '0.0.0', electron: '0.0.0' }, { id: 'readiness', schema: 'readiness', sourceDigest: '0'.repeat(64) });
  return baseline.targets.flatMap((target) => target.rows.filter((row) => row.reason !== 'not-applicable').map((row): Obligation => ({
    id: `${target.id}:${row.capability}`, kind: 'protection', target: target.id, consumer: `MSGR-12.2-DESKTOP, ${consumerOf(row.capability)}`, owner: operatorOwner, certifiedBy: certificationOwner,
    host: target.requirement, credentials: [], produce: row.capability.startsWith('reauth-') || row.capability === 'credential-storage' ? 'npm run auth:native-evidence' : 'npm run protection:native-evidence',
    verify: `npm run protection:report (the row is observed on this host), then a certification record ${target.id}:${row.capability} by the operator`,
    detail: `baseline ${row.status} (${row.reason}); documented bypasses: ${target.documentedBypasses.join('; ')}; no weaker exception without operator approval`, status: 'incomplete' })));
};

const perfProduce: Readonly<Record<TargetId, string>> = Object.freeze({ startup: 'npm run bench:startup', chatOpenPaint: 'npm run bench:transcript', scrolling: 'npm run bench:transcript && npm run bench:memory',
  search: 'npm run bench:search', delivery: 'npm run messages:evidence', memory: 'npm run bench:memory' });
const performanceRows = (): Obligation[] => [
  ...performanceTargets.map((t): Obligation => ({ id: `performance:${t.id}`, kind: 'performance', target: t.id, consumer: 'MSGR-16.16-DESKTOP', owner: operatorOwner, certifiedBy,
    host: `every required host (${hostIds.join(', ')}) running the target-host workload of performance-policy.ts, on a reference machine engineering names`, credentials: [],
    produce: perfProduce[t.id], verify: 'npm run perf:report && npm run perf:release-check (no threshold-unapproved, evidence or host reason may remain)',
    detail: `${t.label}: ${t.comparison} ${t.threshold} ${t.unit}, a PROPOSAL until engineering approves this exact threshold`, status: 'incomplete' })),
  { id: 'performance:memory-conflict', kind: 'memory-decision', target: 'memory', consumer: 'MSGR-16.16-DESKTOP', owner: operatorOwner, certifiedBy,
    host: 'engineering (a decision, not a host run)', credentials: [], produce: 'an engineering approval record for the memory budget naming its unit (MB | MiB) and its classification (hard-limit | proposal)',
    verify: 'npm run perf:release-check no longer lists conflict:memory',
    detail: `${specConflict.where.map((w) => `line ${w.line}: "${w.quote}"`).join(' | ')} | ${specConflict.unit}`, status: 'incomplete' },
];
const accessibilityRow = (): Obligation => ({ id: 'accessibility:aggregate', kind: 'accessibility', target: 'all', consumer: certifiedBy, owner: operatorOwner, certifiedBy,
  host: 'every native host: macOS 13+ (VoiceOver), Windows 10/11 (Narrator), Debian/Ubuntu (Orca)', credentials: [],
  produce: 'node --test test/workspace-a11y-ui.test.mjs test/workspace-a11y-layout.test.mjs test/workspace-a11y-motion.test.mjs test/workspace-a11y-contrast.test.mjs, then the attended screen-reader pass of every board screen',
  verify: 'the operator records the aggregate result per host (the local suites are not a screen-reader run)', detail: 'aggregate across every screen; per-ticket accessibility evidence is not a release certification', status: 'incomplete' });

/** Every obligation, in a fixed order, deep-frozen. All `incomplete`: an attended check is never claimed by this build. */
export function releaseObligations(): readonly Obligation[] {
  return deepFreeze([...installerRows(), ...protectionRows(), accessibilityRow(), ...performanceRows()]);
}
let cached: readonly Obligation[] | null = null;
/** The manifest, built once. */
export const obligations = (): readonly Obligation[] => (cached ??= releaseObligations());

const refuse = (): never => { throw new Error('release readiness refused'); };
const text = (value: unknown, max = 1200): string => (typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u001f]/.test(value) ? value : refuse());
/** Strict, fail-closed reader of a readiness manifest: exact fields, closed words, unique ids, owner and status fixed. A `passed` row is refused. */
export function parseReadiness(input: unknown): readonly Obligation[] {
  let value = input;
  if (typeof input === 'string') { try { value = JSON.parse(input); } catch { refuse(); } }
  if (!Array.isArray(value) || value.length === 0 || value.length > 400) return refuse();
  const seen = new Set<string>();
  return deepFreeze((value as unknown[]).map((raw): Obligation => {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return refuse();
    const row = raw as Record<string, unknown>, keys = Object.keys(row);
    if (keys.length !== fields.length || !fields.every((k) => keys.includes(k))) return refuse();
    if (row.status !== 'incomplete' || row.owner !== operatorOwner || row.certifiedBy !== certifiedBy) return refuse();
    if (!(obligationKinds as readonly unknown[]).includes(row.kind)) return refuse();
    const id = text(row.id, 160);
    if (seen.has(id)) return refuse();
    seen.add(id);
    if (!Array.isArray(row.credentials) || !row.credentials.every((c) => typeof c === 'string' && /^MSGR_[A-Z0-9_]+$/.test(c))) return refuse();
    return { id, kind: row.kind as ObligationKind, target: text(row.target, 80), consumer: text(row.consumer, 160), owner: operatorOwner, certifiedBy,
      host: text(row.host), credentials: [...(row.credentials as string[])], produce: text(row.produce), verify: text(row.verify), detail: typeof row.detail === 'string' && row.detail.length <= 1600 ? row.detail : refuse(), status: 'incomplete' };
  }));
}
