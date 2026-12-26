import { createPublicKey, verify } from 'node:crypto';
import { installerTargetIds } from './release-readiness.js';
import { capabilities } from './security.js';
import { isTrustRoot, maxArtifactBytes, parseVersion } from './update-manifest.js';

/**
 * Release evidence and the independently configured release policy (MSGR-16.14-DESKTOP; pure: node:crypto only, no electron, no I/O, nothing
 * logs). `msgr-release-evidence/1` is what a native host's attended run produces for ONE installer target: the exact source commit, build
 * digest, version, target, artifact {file, size, sha256}, signer identifier, verifying tools, the release-config and signed update-manifest
 * digests, the packaged native module and the attended rows it covers. It is carried in an Ed25519 envelope
 * {evidence: base64(bytes), signature: base64(signature over exactly those bytes), issuer: <policy issuer id>}.
 *
 * The evidence can NEVER carry its own authority. The only trusted keys are the issuers of `msgr-release-policy/1`, which the operator
 * configures outside the evidence (release-check.mjs reads it from the file MSGR_RELEASE_POLICY names; unset means unconfigured). An envelope
 * or evidence holding a trust root, public key, issuer list, or an `approved` / `passed` / `certified` flag is refused as `self-authorizing`
 * BEFORE the signature is looked at; an unknown issuer is `untrusted-issuer`; a signature that does not verify under the POLICY's key for the
 * named issuer is `evidence-tampered`. A handwritten `passed` flag or a recording fake therefore carries no weight.
 */
export const evidenceFormat = 'msgr-release-evidence/1';
export const policyFormat = 'msgr-release-policy/1';
export const maxEvidenceBytes = 131072;
export const maxPolicyBytes = 16384;
export const evidenceEnvelopeFields = Object.freeze(['evidence', 'signature', 'issuer'] as const);
export const evidenceFields = Object.freeze(['format', 'source', 'commit', 'buildDigest', 'version', 'target', 'feedUrl', 'artifact', 'signer', 'verifiedBy',
  'releaseConfigSha256', 'updateManifestSha256', 'nativeModule', 'attended'] as const);
/** Names that give evidence authority over itself: refused wherever they appear (any depth, any case). */
export const selfAuthorizingNames = Object.freeze(['trustroot', 'publickey', 'issuerkey', 'issuers', 'trustedissuers', 'approved', 'passed', 'certified', 'certification', 'approval', 'authorized']);

export interface Issuer { readonly id: string; readonly role: 'release-evidence'; readonly publicKey: string }
export interface ReleasePolicy { readonly format: typeof policyFormat; readonly issuers: readonly Issuer[]; readonly targets: readonly string[] }
export interface AttendedRow { readonly id: string; readonly status: 'recorded' | 'incomplete'; readonly source: 'native' | 'simulated'; readonly evidence: string;
  readonly updateStatus: Readonly<Record<string, string | number>> | null; readonly updateInstall: Readonly<Record<string, string | number>> | null }
export interface ReleaseEvidence {
  readonly format: typeof evidenceFormat; readonly source: 'native' | 'simulated'; readonly commit: string; readonly buildDigest: string; readonly version: string; readonly target: string;
  readonly feedUrl: string; readonly artifact: { readonly file: string; readonly size: number; readonly sha256: string }; readonly signer: string; readonly verifiedBy: readonly string[];
  readonly releaseConfigSha256: string; readonly updateManifestSha256: string;
  readonly nativeModule: { readonly package: string; readonly version: string; readonly prebuild: string }; readonly attended: readonly AttendedRow[];
}
export type AuthVerdict = { ok: true; evidence: ReleaseEvidence } | { ok: false; reason: 'malformed' | 'self-authorizing' | 'untrusted-issuer' | 'evidence-tampered' };

const utf8 = new TextDecoder('utf-8', { fatal: true });
const refuse = (): never => { throw new Error('release evidence refused'); };
const parseJson = (bytes: Uint8Array): unknown => { try { return JSON.parse(utf8.decode(bytes)); } catch { return undefined; } };
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) return refuse();
  const own = Reflect.ownKeys(value);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(value, k)) ? value : refuse();
}
function canonicalBase64(value: unknown): Buffer | null {
  if (typeof value !== 'string' || value === '') return null;
  const bytes = Buffer.from(value, 'base64');
  return bytes.toString('base64') === value ? bytes : null;
}
const pattern = (value: unknown, re: RegExp, max = 256): string => (typeof value === 'string' && value.length > 0 && value.length <= max && re.test(value) ? value : refuse());
const hex = (value: unknown, length: number): string => pattern(value, new RegExp(`^[0-9a-f]{${length}}$`), length);

/** True when `name` (any case) is one of the self-authorizing names, at any depth of `value` (bounded). */
export function selfAuthorizing(value: unknown, depth = 0): boolean {
  if (depth > 8 || typeof value !== 'object' || value === null) return false;
  for (const [key, inner] of Object.entries(value)) {
    if ((selfAuthorizingNames as readonly string[]).includes(key.toLowerCase()) || selfAuthorizing(inner, depth + 1)) return true;
  }
  return false;
}

/** Strict, fail-closed reader of the independently configured policy: exact fields, Ed25519 SPKI issuer keys, unique ids and keys, known targets. */
export function readPolicy(input: unknown): ReleasePolicy | null {
  try {
    let value = input;
    if (input instanceof Uint8Array) {
      if (input.length === 0 || input.length > maxPolicyBytes) return null;
      value = parseJson(input);
    }
    const p = exact(value, ['format', 'issuers', 'targets']);
    if (p.format !== policyFormat || !Array.isArray(p.issuers) || p.issuers.length < 1 || p.issuers.length > 8) return refuse();
    const issuers = p.issuers.map((raw): Issuer => {
      const i = exact(raw, ['id', 'role', 'publicKey']);
      if (i.role !== 'release-evidence' || !isTrustRoot(i.publicKey)) return refuse();
      return { id: pattern(i.id, /^[a-z0-9][a-z0-9-]{0,63}$/, 64), role: 'release-evidence', publicKey: i.publicKey };
    });
    if (new Set(issuers.map((i) => i.id)).size !== issuers.length || new Set(issuers.map((i) => i.publicKey.trim())).size !== issuers.length) return refuse();
    if (!Array.isArray(p.targets) || p.targets.length < 1 || p.targets.length > installerTargetIds.length || new Set(p.targets).size !== p.targets.length
      || !p.targets.every((t) => (installerTargetIds as readonly unknown[]).includes(t))) return refuse();
    return Object.freeze({ format: policyFormat, issuers: Object.freeze(issuers), targets: Object.freeze([...(p.targets as string[])]) });
  } catch { return null; }
}

/** An update.status / update.install answer, re-derived against security.ts's own response spec for that capability (exact fields and types). */
function updateAnswer(value: unknown, channel: 'update.status' | 'update.install'): Readonly<Record<string, string | number>> | null {
  if (value === null) return null;
  const spec = capabilities[channel].response as Readonly<Record<string, string>>;
  const answer = exact(value, Object.keys(spec));
  for (const [key, type] of Object.entries(spec)) if (typeof answer[key] !== type) return refuse();
  if (answer.schemaVersion !== 1) return refuse();
  return Object.freeze({ ...(answer as Record<string, string | number>) });
}
function readAttended(raw: unknown): AttendedRow {
  const a = exact(raw, ['id', 'status', 'source', 'evidence', 'updateStatus', 'updateInstall']);
  if ((a.status !== 'recorded' && a.status !== 'incomplete') || (a.source !== 'native' && a.source !== 'simulated')) return refuse();
  const id = pattern(a.id, /^[A-Za-z0-9:@._-]{1,160}$/, 160);
  const updateStatus = updateAnswer(a.updateStatus, 'update.status'), updateInstall = updateAnswer(a.updateInstall, 'update.install');
  if ((updateStatus !== null || updateInstall !== null) && !/:update(@|$)/.test(id)) return refuse();
  return { id, status: a.status, source: a.source, evidence: hex(a.evidence, 64), updateStatus, updateInstall };
}
/** Strict reader of the evidence bytes: exact fields, exact shapes, anything else is refused whole. */
export function readEvidence(bytes: Uint8Array): ReleaseEvidence | null {
  try {
    const e = exact(parseJson(bytes), evidenceFields);
    if (e.format !== evidenceFormat || (e.source !== 'native' && e.source !== 'simulated')) return refuse();
    const version = pattern(e.version, /^[0-9.]+$/, 32);
    if (parseVersion(version) === null || !(installerTargetIds as readonly unknown[]).includes(e.target)) return refuse();
    const art = exact(e.artifact, ['file', 'size', 'sha256']);
    if (typeof art.size !== 'number' || !Number.isSafeInteger(art.size) || art.size < 1 || art.size > maxArtifactBytes) return refuse();
    const mod = exact(e.nativeModule, ['package', 'version', 'prebuild']);
    if (!Array.isArray(e.verifiedBy) || e.verifiedBy.length < 1 || e.verifiedBy.length > 8 || !Array.isArray(e.attended) || e.attended.length > 400) return refuse();
    const attended = e.attended.map(readAttended);
    if (new Set(attended.map((a) => a.id)).size !== attended.length) return refuse();
    return Object.freeze({ format: evidenceFormat, source: e.source, commit: hex(e.commit, 40), buildDigest: hex(e.buildDigest, 64), version, target: e.target as string,
      feedUrl: pattern(e.feedUrl, /^https:\/\/[^\s"<>\\]+$/, 2048),
      artifact: Object.freeze({ file: pattern(art.file, /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, 128), size: art.size, sha256: hex(art.sha256, 64) }),
      signer: pattern(e.signer, /^[^\u0000-\u001f"]{1,200}$/, 200), verifiedBy: Object.freeze(e.verifiedBy.map((t) => pattern(t, /^[A-Za-z0-9._-]{1,32}$/, 32))),
      releaseConfigSha256: hex(e.releaseConfigSha256, 64), updateManifestSha256: hex(e.updateManifestSha256, 64),
      nativeModule: Object.freeze({ package: pattern(mod.package, /^@?[a-z0-9][a-z0-9._/-]{0,100}$/, 101), version: pattern(mod.version, /^[0-9][0-9A-Za-z.+-]{0,40}$/, 41),
        prebuild: pattern(mod.prebuild, /^(?!\/)(?!.*\.\.)[A-Za-z0-9@+._/-]{1,200}$/, 200) }), attended: Object.freeze(attended) });
  } catch { return null; }
}

/**
 * Authenticates one evidence envelope against the POLICY alone. Order: the envelope's shape, then `self-authorizing` (before any key is
 * consulted), then the issuer's membership in the policy (`untrusted-issuer`), then the Ed25519 signature under that issuer's policy key
 * (`evidence-tampered`), then the strict evidence fields (`malformed`). Nothing the evidence says is used to decide whom to trust.
 */
export function authenticateEvidence(bytes: Uint8Array, policy: ReleasePolicy): AuthVerdict {
  const bad = (reason: 'malformed' | 'self-authorizing' | 'untrusted-issuer' | 'evidence-tampered'): AuthVerdict => ({ ok: false, reason });
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > maxEvidenceBytes) return bad('malformed');
  const outer = parseJson(bytes);
  if (!isRecord(outer)) return bad('malformed');
  if (selfAuthorizing(outer)) return bad('self-authorizing');
  let evidenceBytes: Buffer | null = null, signature: Buffer | null = null;
  try {
    exact(outer, evidenceEnvelopeFields);
    evidenceBytes = canonicalBase64(outer.evidence); signature = canonicalBase64(outer.signature);
  } catch { return bad('malformed'); }
  if (!evidenceBytes || !signature || signature.length !== 64 || typeof outer.issuer !== 'string') return bad('malformed');
  const inner = parseJson(evidenceBytes);
  if (inner === undefined) return bad('malformed');
  if (selfAuthorizing(inner)) return bad('self-authorizing');
  const issuer = policy.issuers.find((i) => i.id === outer.issuer);
  if (!issuer) return bad('untrusted-issuer');
  let signed = false;
  try { signed = verify(null, evidenceBytes, createPublicKey({ key: issuer.publicKey, format: 'pem' }), signature); } catch { signed = false; }
  if (!signed) return bad('evidence-tampered');
  const evidence = readEvidence(evidenceBytes);
  return evidence ? { ok: true, evidence } : bad('malformed');
}
