import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';

/**
 * The signed update metadata format (MSGR-16.17-DESKTOP), single owner of `msgr-update-manifest/1`. Pure: no
 * Electron, no I/O, no logging, no key-bearing import. The envelope is JSON {manifest: base64(manifest bytes),
 * signature: base64(Ed25519 signature over exactly those bytes)}; the signature is checked against the pinned
 * release trust root (an SPKI PEM public key) BEFORE the manifest bytes are parsed, and every field is then
 * checked exactly (no extra, missing or mistyped field). Anything else fails closed as `{ ok: false }`.
 */
export const manifestFormat = 'msgr-update-manifest/1';
export const maxEnvelopeBytes = 65536;
export const maxArtifactBytes = 2 ** 31;
export const maxNotesLength = 8192;
/** The exact serialized field names, in order: the envelope, the signed manifest and its artifact object. */
export const envelopeFields = Object.freeze(['manifest', 'signature'] as const);
export const manifestFields = Object.freeze(['format', 'version', 'platform', 'notes', 'artifact'] as const);
export const artifactFields = Object.freeze(['file', 'size', 'sha256'] as const);

export interface UpdateManifest {
  format: typeof manifestFormat; version: string; platform: string; notes: string;
  artifact: { file: string; size: number; sha256: string };
}
export type EnvelopeVerdict = { ok: true; manifest: UpdateManifest } | { ok: false };

const refused: EnvelopeVerdict = Object.freeze({ ok: false });
const utf8 = new TextDecoder('utf-8', { fatal: true });
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

/** Strict X.Y.Z (no leading zeros, no pre-release or build suffix) to its numeric parts, else null. */
export function parseVersion(value: unknown): [number, number, number] | null {
  const m = typeof value === 'string' ? versionPattern.exec(value) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
/** -1 / 0 / 1 for two strict versions; null when either is not a strict X.Y.Z. */
export function compareVersions(a: unknown, b: unknown): -1 | 0 | 1 | null {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] ?? 0) < (y[i] ?? 0) ? -1 : 1;
  return 0;
}
/** The release tooling's encoder: exactly the envelope bytes verifyEnvelope() reads. */
export function encodeEnvelope(manifestBytes: Uint8Array, signature: Uint8Array): Uint8Array {
  return Buffer.from(JSON.stringify({ manifest: Buffer.from(manifestBytes).toString('base64'),
    signature: Buffer.from(signature).toString('base64') }));
}
/** True only when the artifact bytes have exactly the signed size and SHA-256 (one synchronous hash: small inputs only;
 * the updater uses verifyArtifactInSlices, so a large artifact never blocks the main process in one call). */
export function verifyArtifact(bytes: Uint8Array, manifest: UpdateManifest): boolean {
  return bytes.length === manifest.artifact.size
    && createHash('sha256').update(bytes).digest('hex') === manifest.artifact.sha256;
}
/** The SHA-256 slice the main process hashes per event-loop turn (MSGR-11.55-DESKTOP). */
export const artifactHashSliceBytes = 4 * 1024 * 1024;
const nextTurn = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
/** SHA-256 hex of `bytes`, hashed incrementally in `sliceBytes` views (no copy) with an event-loop turn between slices,
 * so hashing an up-to-maxArtifactBytes artifact never holds the main process in one synchronous call. */
export async function artifactDigest(bytes: Uint8Array, sliceBytes = artifactHashSliceBytes): Promise<string> {
  if (!Number.isSafeInteger(sliceBytes) || sliceBytes < 1) throw new RangeError('slice size');
  const hash = createHash('sha256');
  for (let at = 0; at < bytes.length; at += sliceBytes) {
    if (at > 0) await nextTurn();
    hash.update(bytes.subarray(at, at + sliceBytes));
  }
  return hash.digest('hex');
}
/** verifyArtifact's verdict, with the digest computed by artifactDigest (the size is checked first, so a wrong-size
 * artifact is never hashed). */
export async function verifyArtifactInSlices(bytes: Uint8Array, manifest: UpdateManifest, sliceBytes = artifactHashSliceBytes): Promise<boolean> {
  return bytes.length === manifest.artifact.size && (await artifactDigest(bytes, sliceBytes)) === manifest.artifact.sha256;
}

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const own = Reflect.ownKeys(value);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(value, k));
}
function canonicalBase64(value: unknown): Buffer | null {
  if (typeof value !== 'string' || value === '') return null;
  const bytes = Buffer.from(value, 'base64');
  return bytes.toString('base64') === value ? bytes : null;
}
// Exactly ONE public-key PEM block, optionally surrounded by whitespace. The release configuration stores the trust root
// string as given, so anything after the block (an appended private key, a second key, text) must make it invalid; the
// body excludes '-', so no second BEGIN/END line can hide inside it.
const singlePublicPem = /^\s*-----BEGIN PUBLIC KEY-----[^-]+-----END PUBLIC KEY-----\s*$/;
function trustKey(trustRoot: unknown): KeyObject | null {
  if (typeof trustRoot !== 'string' || !singlePublicPem.test(trustRoot)) return null;
  try {
    const key = createPublicKey({ key: trustRoot, format: 'pem' });
    return key.type === 'public' && key.asymmetricKeyType === 'ed25519' ? key : null;
  } catch { return null; }
}
/** True only for a trust root verifyEnvelope() accepts: exactly one Ed25519 public key as SPKI PEM (never a private
 * key, never with any content before or after the block beyond whitespace). */
export function isTrustRoot(value: unknown): value is string { return trustKey(value) !== null; }
function parseJson(bytes: Uint8Array): unknown {
  try { return JSON.parse(utf8.decode(bytes)); } catch { return undefined; }
}
function readManifest(value: unknown): UpdateManifest | null {
  if (!exactKeys(value, manifestFields)) return null;
  const { format, version, platform, notes, artifact } = value;
  if (format !== manifestFormat || parseVersion(version) === null || typeof version !== 'string') return null;
  if (typeof platform !== 'string' || !/^[a-z0-9]{1,16}-[a-z0-9]{1,16}$/.test(platform)) return null;
  if (typeof notes !== 'string' || notes.length > maxNotesLength || /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(notes)) return null;
  if (!exactKeys(artifact, artifactFields)) return null;
  const { file, size, sha256 } = artifact;
  if (typeof file !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(file) || file.includes('..')) return null;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > maxArtifactBytes) return null;
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  return { format: manifestFormat, version, platform, notes, artifact: { file, size, sha256 } };
}

/** Verifies the envelope's Ed25519 signature against the trust root, then reads the manifest fields exactly. */
export function verifyEnvelope(bytes: Uint8Array, trustRoot: unknown): EnvelopeVerdict {
  if (!(bytes instanceof Uint8Array) || bytes.length > maxEnvelopeBytes) return refused;
  const key = trustKey(trustRoot);
  const outer = key ? parseJson(bytes) : undefined;
  if (!key || !exactKeys(outer, envelopeFields)) return refused;
  const manifestBytes = canonicalBase64(outer.manifest), signature = canonicalBase64(outer.signature);
  if (!manifestBytes || !signature || signature.length !== 64) return refused;
  let signed = false;
  try { signed = verify(null, manifestBytes, key, signature); } catch { signed = false; }
  if (!signed) return refused;
  const manifest = readManifest(parseJson(manifestBytes));
  return manifest ? { ok: true, manifest } : refused;
}
