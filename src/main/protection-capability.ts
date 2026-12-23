/**
 * Native protection and authentication capability policy (MSGR-12.2-DESKTOP), main process only. Pure and structural: no electron
 * import, no clock, no logging, frozen returns. It is the ONE vocabulary MSGR-14.14 / 15.12 / 16.2 / 16.3 consume to ask "may a
 * protected view be shown?" and "may this unlock proceed?", and it is conservative by construction:
 *  - a capability is `unknown` until an EXECUTED NATIVE observation for an identical host identity says otherwise; an API being
 *    present (screenshotProtectionAvailable, a systemPreferences method) is recorded as `apiPresent` and never counts;
 *  - an observation tagged `simulated` never changes a row (it is listed under `refused`);
 *  - even an observed row only becomes an `allow` with a certification record, and certifiedRecords() is EMPTY in this build:
 *    certification (attended, per OS) belongs to MSGR-16.14-DESKTOP, and release stays blocked until it exists;
 *  - credential storage (Keychain / DPAPI / Secret Service) is never fresh reauthentication.
 * No capability here crosses to the renderer; no password or secret appears in any type.
 */
export type ProtectionCapability = 'screenshot-exclusion' | 'recording-history' | 'view-once-window';
export type AuthCapability = 'reauth-password' | 'reauth-touch-id' | 'reauth-windows-hello' | 'reauth-linux' | 'credential-storage';
export type Capability = ProtectionCapability | AuthCapability;
export type CapabilityStatus = 'unknown' | 'unsupported' | 'observed';
export type ObservedResult = 'protected' | 'unprotected' | 'authenticated-path' | 'storage-only';
export type Source = 'native' | 'simulated';
export type Compositor = 'quartz' | 'dwm' | 'x11' | 'wayland' | 'unknown';
export type Os = 'darwin' | 'win32' | 'linux';
export type ReauthMethod = 'touch-id' | 'password' | 'windows-hello' | 'linux';
export type DenyReason = 'unknown' | 'unsupported' | 'unobserved' | 'unprotected' | 'host-mismatch' | 'simulated' | 'uncertified'
  | 'not-authentication' | 'cancelled' | 'failed' | 'unavailable' | 'stale';
export type Decision = Readonly<{ allow: true; reason: 'certified' } | { allow: false; reason: DenyReason }>;

export const protectionCapabilities: readonly ProtectionCapability[] = Object.freeze(['screenshot-exclusion', 'recording-history', 'view-once-window']);
export const authCapabilities: readonly AuthCapability[] = Object.freeze(['reauth-password', 'reauth-touch-id', 'reauth-windows-hello', 'reauth-linux', 'credential-storage']);
export const allCapabilities: readonly Capability[] = Object.freeze([...protectionCapabilities, ...authCapabilities]);
export const reportSchema = 'msgr-capability-report/1';
export const certificationOwner = 'MSGR-16.14-DESKTOP';
/** A reauthentication older than this, or from another session nonce, is stale (the unlock must ask again). */
export const reauthFreshMs = 60_000;

export interface Build { app: string; electron: string }
export interface Probe { id: string; schema: string; sourceDigest: string }
export interface HostIdentity { os: Os; osVersion: string; distro: string; arch: string; compositor: Compositor; build: Build; probe: Probe }
export interface ReauthResult { kind: 'authenticated' | 'cancelled' | 'failed' | 'unavailable'; method: ReauthMethod; source: Source; sessionNonce: string; at: number; requirement: string }
export interface StorageResult { kind: 'storage'; status: 'available' | 'locked' | 'missing' | 'unavailable'; source: Source }
export interface Observation { host: HostIdentity; capability: Capability; result: ObservedResult | null; source: Source; executed: boolean; apiPresent: boolean | null; evidence: string; reason: string }
export interface ReportRow { capability: Capability; status: CapabilityStatus; result: ObservedResult | null; apiPresent: boolean | null; evidence: string | null; reason: string; certified: false }
export interface ReportTarget { id: string; os: Os; host: HostIdentity; requirement: string; commands: readonly string[]; documentedBypasses: readonly string[]; executed: boolean; rows: readonly ReportRow[] }
export interface Refused { target: string; capability: string; reason: DenyReason | 'invalid-result' | 'conflict' }
export interface CapabilityReport {
  schema: typeof reportSchema; build: Build; probe: Probe; targets: readonly ReportTarget[]; refused: readonly Refused[];
  release: { blocked: true; owner: typeof certificationOwner; outstanding: readonly string[] };
}

const bypasses = {
  darwin: ['ScreenCaptureKit-based capturers on newer macOS may ignore the window sharing flag', 'an external camera or phone pointed at the screen is never excluded',
    'macOS system screenshot shortcuts do not reach the app, so only content protection covers them'],
  win32: ['Windows before 10 version 2004 shows a black window (WDA_MONITOR) instead of excluding it', 'Windows Recall and activity history may capture the window',
    'a remote desktop session or hardware capture is not covered by the window flag'],
  linux: ['X11: any client may read the whole framebuffer, so exclusion does not exist', 'Wayland has no window-exclusion API and protection depends on the compositor',
    'a camera pointed at the screen is never excluded'],
} as const;
const command = (name: string) => `npm run ${name}`;
const attended = [command('protection:native-evidence'), command('auth:native-evidence'), command('protection:report')];
interface Spec { id: string; os: Os; osVersion: string; distro: string; arch: string; compositor: Compositor; requirement: string }
const linuxSpec = (distro: string, compositor: Compositor): Spec => ({ id: `${distro}-x64-${compositor}`, os: 'linux', osVersion: 'current', distro, arch: 'x64', compositor,
  requirement: `${distro === 'debian' ? 'Debian' : 'Ubuntu'} x64 with an ${compositor === 'x11' ? 'X11' : 'Wayland'} session, Secret Service (libsecret) running, an attended operator` });
const specs: readonly Spec[] = Object.freeze([
  { id: 'macos-13-plus', os: 'darwin', osVersion: '>=13', distro: '', arch: 'any', compositor: 'quartz', requirement: 'macOS 13 or later, Screen Recording permission for the observing process, Touch ID hardware and an operator for the attended auth probe' },
  { id: 'windows-10', os: 'win32', osVersion: '10.0 build >=19041', distro: '', arch: 'any', compositor: 'dwm', requirement: 'Windows 10 version 2004 or later with an attended operator' },
  { id: 'windows-11', os: 'win32', osVersion: '10.0 build >=22000', distro: '', arch: 'any', compositor: 'dwm', requirement: 'Windows 11 with an attended operator' },
  linuxSpec('debian', 'x11'), linuxSpec('debian', 'wayland'), linuxSpec('ubuntu', 'x11'), linuxSpec('ubuntu', 'wayland'),
]);
export const targetIds: readonly string[] = Object.freeze(specs.map((spec) => spec.id));

/** The target a host identity belongs to, else null (an unlisted OS, version, distribution, architecture or compositor). */
export function targetOf(host: HostIdentity): string | null {
  const [major = 0, , build = 0] = host.osVersion.split('.').map((part) => Number.parseInt(part, 10) || 0);
  if (host.os === 'darwin') return host.compositor === 'quartz' && major >= 13 ? 'macos-13-plus' : null;
  if (host.os === 'win32') return host.compositor !== 'dwm' || major !== 10 || build < 19041 ? null : build >= 22000 ? 'windows-11' : 'windows-10';
  if (host.os === 'linux' && host.arch === 'x64' && (host.distro === 'debian' || host.distro === 'ubuntu') && (host.compositor === 'x11' || host.compositor === 'wayland')) return `${host.distro}-x64-${host.compositor}`;
  return null;
}

/** Why a capability has no API in this build (Electron 45) or is not applicable on this OS; null = it may be observed. */
function unsupportedReason(os: Os, capability: Capability): string | null {
  if (capability === 'screenshot-exclusion') return os === 'linux' ? 'no-os-api' : null;
  if (capability === 'reauth-touch-id') return os === 'darwin' ? null : 'not-applicable';
  if (capability === 'reauth-password' || capability === 'reauth-windows-hello' || capability === 'reauth-linux') return 'electron-45-no-api';
  return null;
}
const row = (os: Os, capability: Capability): ReportRow => {
  const reason = unsupportedReason(os, capability);
  return { capability, status: reason ? 'unsupported' : 'unknown', result: null, apiPresent: null, evidence: null, reason: reason ?? 'not-observed', certified: false };
};
const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === 'object') { for (const inner of Object.values(value)) deepFreeze(inner); Object.freeze(value); }
  return value;
};

/** Every target with every capability `unknown` (or `unsupported` where this build has no OS API), nothing executed or certified. */
export function baselineMatrix(build: Build, probe: Probe): CapabilityReport {
  const targets = specs.map((spec): ReportTarget => ({ id: spec.id, os: spec.os, requirement: spec.requirement, commands: [...attended], documentedBypasses: [...bypasses[spec.os]], executed: false,
    host: { os: spec.os, osVersion: spec.osVersion, distro: spec.distro, arch: spec.arch, compositor: spec.compositor, build: { ...build }, probe: { ...probe } },
    rows: allCapabilities.map((capability) => row(spec.os, capability)) }));
  return deepFreeze({ schema: reportSchema, build: { ...build }, probe: { ...probe }, targets, refused: [], release: releaseOf(targets) });
}
const releaseOf = (targets: readonly ReportTarget[]): CapabilityReport['release'] => ({ blocked: true, owner: certificationOwner,
  outstanding: targets.flatMap((target) => target.rows.filter((r) => r.reason !== 'not-applicable').map((r) => `${target.id}:${r.capability}`)) });

const resultFits = (capability: Capability, result: ObservedResult) => capability === 'credential-storage' ? result === 'storage-only'
  : (authCapabilities as readonly string[]).includes(capability) ? result === 'authenticated-path' : result === 'protected' || result === 'unprotected';
const sameHost = (a: HostIdentity, b: HostIdentity) => JSON.stringify([a.os, a.osVersion, a.distro, a.arch, a.compositor, a.build, a.probe]) === JSON.stringify([b.os, b.osVersion, b.distro, b.arch, b.compositor, b.build, b.probe]);
const sameBuild = (host: HostIdentity, report: CapabilityReport) => host.build.app === report.build.app && host.build.electron === report.build.electron
  && host.probe.id === report.probe.id && host.probe.schema === report.probe.schema && host.probe.sourceDigest === report.probe.sourceDigest;

/**
 * Folds executed native observations into the baseline. A row becomes `observed` only from source `native`, executed, for a host identity
 * of the report's own build and probe that belongs to the target; everything else is listed under `refused` and changes nothing.
 * One executed host identity per target: a second, different one is refused as `host-mismatch`. An already-observed row is never overwritten:
 * a later observation of it is refused as `conflict`, and an `unprotected` verdict wins over `protected` in either order.
 */
export function buildCapabilityReport(baseline: CapabilityReport, observations: readonly Observation[]): CapabilityReport {
  const targets = baseline.targets.map((target) => ({ ...target, rows: target.rows.map((r) => ({ ...r })) }));
  const refused: Refused[] = [];
  for (const obs of observations) {
    const id = targetOf(obs.host), target = targets.find((t) => t.id === id);
    const no = (reason: Refused['reason']) => { refused.push({ target: id ?? 'unlisted', capability: String(obs.capability), reason }); };
    const found = target?.rows.find((r) => r.capability === obs.capability);
    if (obs.source !== 'native') no('simulated');
    else if (!target || !sameBuild(obs.host, baseline) || (target.executed && !sameHost(target.host, obs.host))) no('host-mismatch');
    else if (obs.executed !== true) no('unobserved');
    else if (!found) no('unknown');
    else if (found.status === 'unsupported') no('unsupported');
    else if (obs.result !== null && !resultFits(obs.capability, obs.result)) no('invalid-result');
    else if (found.status === 'observed') { // MSGR-11.286 nit 1: never last-writer-wins; only `unprotected` may replace `protected`, so either order ends fail closed
      no('conflict');
      if (found.result === 'protected' && obs.result === 'unprotected') Object.assign(found, { result: obs.result, apiPresent: obs.apiPresent, evidence: obs.evidence, reason: obs.reason });
    } else {
      target.executed = true; target.host = obs.host;
      Object.assign(found, { status: obs.result === null ? 'unknown' : 'observed', result: obs.result, apiPresent: obs.apiPresent, evidence: obs.evidence, reason: obs.reason });
    }
  }
  return deepFreeze({ schema: reportSchema, build: { ...baseline.build }, probe: { ...baseline.probe }, targets, refused, release: releaseOf(targets) });
}

// ---- strict parser -------------------------------------------------------------------------------------------------------------------
const refuse = (): never => { throw new Error('capability report refused'); };
const record = (value: unknown, keys: readonly string[]): Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return refuse();
  const have = Object.keys(value as object);
  return have.length === keys.length && keys.every((key) => have.includes(key)) ? value as Record<string, unknown> : refuse();
};
const text = (value: unknown, pattern: RegExp, max = 300): string => typeof value === 'string' && value.length > 0 && value.length <= max && pattern.test(value) ? value : refuse();
const word = /^[a-z0-9][a-z0-9.-]*$/, line = /^[^\u0000-\u001f]+$/, pathText = /^(?!\/)(?!.*\.\.)[A-Za-z0-9._\-/]+$/;
const oneOf = <T extends string>(value: unknown, set: readonly T[]): T => (set as readonly unknown[]).includes(value) ? value as T : refuse();
const list = (value: unknown, each: (item: unknown) => string, max: number): string[] => Array.isArray(value) && value.length <= max ? value.map(each) : refuse();
const parseHost = (value: unknown): HostIdentity => {
  const h = record(value, ['os', 'osVersion', 'distro', 'arch', 'compositor', 'build', 'probe']), b = record(h.build, ['app', 'electron']), p = record(h.probe, ['id', 'schema', 'sourceDigest']);
  return { os: oneOf(h.os, ['darwin', 'win32', 'linux']), osVersion: text(h.osVersion, line, 64), distro: typeof h.distro === 'string' && /^[a-z]{0,16}$/.test(h.distro) ? h.distro : refuse(),
    arch: text(h.arch, word, 16), compositor: oneOf(h.compositor, ['quartz', 'dwm', 'x11', 'wayland', 'unknown']),
    build: { app: text(b.app, line, 64), electron: text(b.electron, line, 64) }, probe: { id: text(p.id, word, 64), schema: text(p.schema, line, 64), sourceDigest: text(p.sourceDigest, /^[0-9a-f]{64}$/, 64) } };
};
const parseRow = (value: unknown, executed: boolean): ReportRow => {
  const r = record(value, ['capability', 'status', 'result', 'apiPresent', 'evidence', 'reason', 'certified']);
  const out: ReportRow = { capability: oneOf(r.capability, allCapabilities), status: oneOf(r.status, ['unknown', 'unsupported', 'observed']),
    result: r.result === null ? null : oneOf<ObservedResult>(r.result, ['protected', 'unprotected', 'authenticated-path', 'storage-only']),
    apiPresent: r.apiPresent === null || typeof r.apiPresent === 'boolean' ? r.apiPresent : refuse(), evidence: r.evidence === null ? null : text(r.evidence, pathText, 200),
    reason: text(r.reason, word, 64), certified: r.certified === false ? false : refuse() };
  if (out.status === 'observed' ? out.result === null || out.evidence === null || !executed || !resultFits(out.capability, out.result) : out.result !== null) refuse();
  if (!executed && out.evidence !== null) refuse();
  return out;
};
/** Strict, fail-closed reader of a retained report: exact fields, closed words, consistent rows; anything else throws. */
export function parseCapabilityReport(input: unknown): CapabilityReport {
  let value = input;
  if (typeof input === 'string') { try { value = JSON.parse(input); } catch { refuse(); } }
  const r = record(value, ['schema', 'build', 'probe', 'targets', 'refused', 'release']);
  if (r.schema !== reportSchema) refuse();
  const b = record(r.build, ['app', 'electron']), p = record(r.probe, ['id', 'schema', 'sourceDigest']);
  if (!Array.isArray(r.targets) || r.targets.length !== targetIds.length) refuse();
  const targets = (r.targets as unknown[]).map((raw, index): ReportTarget => {
    const t = record(raw, ['id', 'os', 'host', 'requirement', 'commands', 'documentedBypasses', 'executed', 'rows']);
    const executed = typeof t.executed === 'boolean' ? t.executed : refuse();
    if (t.id !== targetIds[index] || !Array.isArray(t.rows) || t.rows.length !== allCapabilities.length) refuse();
    const rows = (t.rows as unknown[]).map((raw2) => parseRow(raw2, executed));
    if (rows.some((r2, i) => r2.capability !== allCapabilities[i])) refuse();
    return { id: t.id as string, os: oneOf(t.os, ['darwin', 'win32', 'linux']), host: parseHost(t.host), requirement: text(t.requirement, line), executed, rows,
      commands: list(t.commands, (c) => text(c, line, 200), 8), documentedBypasses: list(t.documentedBypasses, (c) => text(c, line, 300), 8) };
  });
  const refused = (Array.isArray(r.refused) ? r.refused : refuse() as never).map((raw: unknown): Refused => { const x = record(raw, ['target', 'capability', 'reason']);
    return { target: text(x.target, word, 64), capability: text(x.capability, word, 64), reason: oneOf(x.reason, ['simulated', 'host-mismatch', 'unobserved', 'unknown', 'unsupported', 'invalid-result', 'conflict']) }; });
  const rel = record(r.release, ['blocked', 'owner', 'outstanding']);
  if (rel.blocked !== true || rel.owner !== certificationOwner) refuse();
  const report: CapabilityReport = { schema: reportSchema, build: { app: text(b.app, line, 64), electron: text(b.electron, line, 64) },
    probe: { id: text(p.id, word, 64), schema: text(p.schema, line, 64), sourceDigest: text(p.sourceDigest, /^[0-9a-f]{64}$/, 64) }, targets, refused,
    release: { blocked: true, owner: certificationOwner, outstanding: list(rel.outstanding, (o) => text(o, /^[a-z0-9-]+:[a-z-]+$/, 80), 200) } };
  if (JSON.stringify(report.release.outstanding) !== JSON.stringify(releaseOf(targets).outstanding)) refuse();
  return deepFreeze(report);
}

// ---- decisions -----------------------------------------------------------------------------------------------------------------------
/** The certification records MSGR-16.14-DESKTOP will own (`<target>:<capability>`). Empty in this build: nothing is certified, so nothing is allowed. */
const noCertifications: readonly string[] = Object.freeze([]);
export const certifiedRecords = (): readonly string[] => noCertifications;
const deny = (reason: DenyReason): Decision => Object.freeze({ allow: false, reason });
const methodCapability: Record<ReauthMethod, AuthCapability> = { 'touch-id': 'reauth-touch-id', password: 'reauth-password', 'windows-hello': 'reauth-windows-hello', linux: 'reauth-linux' };
/** The capability row a reauthentication method answers to; an unknown word throws (it is never mapped to a lookalike). */
export function authCapabilityOf(method: string): AuthCapability {
  if (!Object.hasOwn(methodCapability, method)) throw new Error('unknown reauthentication method');
  return methodCapability[method as ReauthMethod];
}

/** The one row decision: what the report says about `capability` on `host`, then certification. */
function rowDecision(report: CapabilityReport, host: HostIdentity, capability: Capability, want: ObservedResult, records: readonly string[]): Decision {
  const id = targetOf(host), target = report.targets.find((t) => t.id === id);
  const found = target?.rows.find((r) => r.capability === capability);
  if (!target || !found) return deny('host-mismatch');
  if (found.status === 'unsupported') return deny('unsupported');
  if (found.status !== 'observed' || !target.executed) return deny('unknown');
  if (found.result === 'unprotected') return deny('unprotected');
  if (found.result !== want) return deny('unobserved');
  if (!sameHost(target.host, host)) return deny('host-mismatch');
  return records.includes(`${target.id}:${capability}`) ? Object.freeze({ allow: true, reason: 'certified' }) : deny('uncertified');
}

/** May a protected view be shown on `host`? Every required protection must be observed protected AND certified; otherwise it is withheld. */
export function protectedDisplayDecision(report: CapabilityReport, host: HostIdentity, required: readonly ProtectionCapability[], records: readonly string[] = certifiedRecords()): Decision {
  if (required.length === 0) return deny('unknown');
  for (const capability of required) {
    if (!(protectionCapabilities as readonly string[]).includes(capability)) return deny('unknown');
    const decision = rowDecision(report, host, capability, 'protected', records);
    if (!decision.allow) return decision;
  }
  return Object.freeze({ allow: true, reason: 'certified' });
}

/** May this unlock proceed? Needs a fresh, same-session, native reauthentication AND an observed, certified capability for its method. */
export function unlockDecision(report: CapabilityReport, host: HostIdentity, result: ReauthResult | StorageResult | null | undefined, sessionNonce: string, now: number,
  records: readonly string[] = certifiedRecords()): Decision {
  if (!result) return deny('unknown');
  if (result.kind === 'storage') return deny('not-authentication');
  if (result.source !== 'native') return deny('simulated');
  if (result.kind !== 'authenticated') { const kind = result.kind as string; return kind === 'cancelled' || kind === 'failed' || kind === 'unavailable' ? deny(kind) : deny('unknown'); }
  let capability: AuthCapability;
  try { capability = authCapabilityOf(result.method); } catch { return deny('unknown'); }
  if (result.sessionNonce !== sessionNonce || !Number.isFinite(now) || !Number.isFinite(result.at) || result.at > now || now - result.at > reauthFreshMs) return deny('stale');
  return rowDecision(report, host, capability, 'authenticated-path', records);
}

/**
 * Could ANY unlock through `method` ever be allowed on `host`? (MSGR-16.2-DESKTOP, the app lock's "may I arm" question.) The same row decision
 * unlockDecision() ends with, asked before any result exists: it needs an observed `authenticated-path` row for this host AND a certification
 * record, and invents no result. An unknown method is denied `unknown`, never mapped to a lookalike.
 */
export function unlockPathDecision(report: CapabilityReport, host: HostIdentity, method: string, records: readonly string[] = certifiedRecords()): Decision {
  let capability: AuthCapability;
  try { capability = authCapabilityOf(method); } catch { return deny('unknown'); }
  return rowDecision(report, host, capability, 'authenticated-path', records);
}
