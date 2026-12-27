// TEST-ONLY release fixtures (MSGR-16.14-DESKTOP), shared by the release-* suites and the retained-evidence writer. Everything here is generated in
// code and byte-deterministic: the Ed25519 issuer and update signers are derived from fixed TEST-ONLY labels (test/fixtures/update/make-fixtures.mjs
// testSigner), so no private key is committed, none is a release key, and the retained cases can be digest-pinned. A fixture set proves the gate's
// LOGIC only: scripts/release-check.mjs never reads any of this, its production ports re-derive every fact from the real tree, and production trusts
// only the operator's msgr-release-policy/1 file.
import { createHash, sign } from 'node:crypto';
import { testSigner, trusted } from '../update/make-fixtures.mjs';
import { importDist } from './subject.mjs';

const { parseReleaseConfig } = await importDist('release-config.js');
const { performanceTargets, specConflict, targetHostWorkload, hostIds, releaseOwner, reportSchema, ticket } = await importDist('performance-policy.js');
const { obligations } = await importDist('release-readiness.js');
const { encodeEnvelope } = await importDist('update-manifest.js');

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const issuer = testSigner('release evidence issuer (test only)');
export const rogue = testSigner('rogue release evidence issuer (test only)');
export const issuerId = 'release-issuer';
export const targets = Object.freeze(['darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64', 'linux-x64']);
export const version = '1.2.3';
export const commit = 'ab12'.repeat(10);
export const buildDigest = sha256('fixture dist');
export const feedUrl = 'https://updates.msgr.invalid/desktop/feed.json';
export const releaseConfigBytes = Buffer.from(JSON.stringify({ format: 'msgr-release-config/1', trustRoot: trusted.trustRoot, feedUrl }));
export const releaseConfigSha256 = sha256(releaseConfigBytes);
const extension = (target) => (target.startsWith('darwin-') ? 'dmg' : target.startsWith('win32-') ? 'exe' : 'deb');
const tools = (target) => (target.startsWith('darwin-') ? ['codesign', 'spctl', 'xcrun'] : target.startsWith('win32-') ? ['signtool'] : ['dpkg-sig']);
export const artifactBytes = (target) => Buffer.from(`MSGR release fixture installer for ${target}\n`.repeat(8));
export const artifactFile = (target) => `messenger-desktop-${version}-${target}.${extension(target)}`;
export const nativeModule = (target) => ({ package: '@signalapp/libsignal-client', version: '0.105.0', prebuild: `prebuilds/${target}/@signalapp+libsignal-client.node` });

/** The policy object an operator would configure: the fixture issuer, every installer target. */
export const policyObject = (over = {}) => ({ format: 'msgr-release-policy/1', issuers: [{ id: issuerId, role: 'release-evidence', publicKey: issuer.trustRoot }], targets: [...targets], ...over });
export const policyBytes = (over) => Buffer.from(JSON.stringify(policyObject(over)));

/** The signed update-manifest envelope bytes for a target's fixture artifact (signed by the configured release trust root's fixture signer). */
export function manifestFor(target, { signer = trusted, over = {}, artifactOver = {} } = {}) {
  const bytes = artifactBytes(target);
  const manifest = { format: 'msgr-update-manifest/1', version, platform: target, notes: 'fixture release notes',
    artifact: { file: artifactFile(target), size: bytes.length, sha256: sha256(bytes), ...artifactOver }, ...over };
  const raw = Buffer.from(JSON.stringify(manifest));
  return Buffer.from(encodeEnvelope(raw, sign(null, raw, signer.privateKey)));
}

/** The attended rows one target's evidence records: its own installer rows (and, for `global`, every other obligation), each natively recorded. */
export function attendedFor(target, global = false) {
  return obligations().filter((row) => (row.id.startsWith(`${target}:`)) || (global && !targets.some((t) => row.id.startsWith(`${t}:`)))).map((row) => ({
    id: row.id, status: 'recorded', source: 'native', evidence: sha256(`attended ${row.id}`),
    updateStatus: row.kind === 'update' ? { schemaVersion: 1, state: 'ready', reason: '', offeredVersion: '1.2.4', notes: 'fixture notes' } : null,
    updateInstall: row.kind === 'update' ? { schemaVersion: 1, state: 'installing' } : null }));
}

export function evidenceObject(target, over = {}, global = false) {
  const bytes = artifactBytes(target);
  return { format: 'msgr-release-evidence/1', source: 'native', commit, buildDigest, version, target, feedUrl,
    artifact: { file: artifactFile(target), size: bytes.length, sha256: sha256(bytes) }, signer: 'fixture signer identifier', verifiedBy: tools(target),
    releaseConfigSha256, updateManifestSha256: sha256(manifestFor(target)), nativeModule: nativeModule(target), attended: attendedFor(target, global), ...over };
}
/** The signed envelope for evidence bytes (the operator-side issuer tool is not part of this repository; only a test issues evidence). */
export function signEvidenceBytes(bytes, { id = issuerId, key = issuer.privateKey, signature } = {}) {
  return Buffer.from(JSON.stringify({ evidence: Buffer.from(bytes).toString('base64'),
    signature: Buffer.from(signature ?? sign(null, bytes, key)).toString('base64'), issuer: id }));
}
export const signEvidence = (evidence, options) => signEvidenceBytes(Buffer.from(JSON.stringify(evidence)), options);

/** One target's gate input: signed fixture evidence, the re-derived artifact, the signed manifest and verified native tools. Every part can be overridden. */
export function targetInput(target, over = {}, global = false) {
  const bytes = artifactBytes(target), manifest = over.manifest === undefined ? manifestFor(target) : over.manifest;
  return { target, evidence: signEvidence(evidenceObject(target, over.evidence, global), over.sign),
    artifact: { file: artifactFile(target), size: bytes.length, sha256: sha256(bytes) }, manifest, manifestSha256: manifest ? sha256(manifest) : null,
    verification: 'verified', nativeModule: nativeModule(target), signingMissing: [], ...over.input };
}
export const rederived = (over = {}) => ({ commit, version, buildDigest, release: parseReleaseConfig(releaseConfigBytes), releaseConfigSha256, ...over });

/** A performance report in which every target met on every required host, and the approvals that name every exact threshold and the memory decision. */
export function performanceReportMet() {
  const value = (t) => (t.floor !== null ? t.floor + 1 : t.id === 'memory' ? 100_000_000 : t.threshold - 1);
  return { schema: reportSchema, ticket, build: { sourceDigest: 'a'.repeat(64), electron: '45.0.0' },
    sources: { search: '0'.repeat(16), transcript: '1'.repeat(16), messages: '2'.repeat(16), startup: '3'.repeat(16), memory: '4'.repeat(16) },
    thresholds: performanceTargets, specConflict, workload: targetHostWorkload, hosts: hostIds,
    outcomes: hostIds.flatMap((host) => performanceTargets.map((t) => ({ target: t.id, host, outcome: 'measured-met', reason: null, measured: value(t), current: true, artifacts: [] }))),
    release: { blocked: true, owner: releaseOwner, outstanding: [] } };
}
export const approvalsAll = () => performanceTargets.map((t) => ({ target: t.id, threshold: t.threshold, ...(t.id === 'memory' ? { unit: 'MB', classification: 'hard-limit' } : {}) }));
/** Every protection row certified (what a real operator record would eventually name). */
export const certifiedAll = () => obligations().filter((row) => row.kind === 'protection').map((row) => row.id);

/** A complete fixture release input for releaseDecision: every target valid, every attended row recorded, certification and approvals injected. */
export function fixtureRelease(over = {}) {
  return { mode: 'fixture', scope: 'release', policy: policyObject(), rederived: rederived(), targets: targets.map((t, i) => targetInput(t, {}, i === 0)),
    records: certifiedAll(), approvals: approvalsAll(), perfReport: performanceReportMet(), perfDigest: 'a'.repeat(64), ...over };
}
