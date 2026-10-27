// Controlled update fixtures (MSGR-16.17-DESKTOP), shared by test/updater.test.mjs, the retained-evidence
// writer and the probe. Every case is generated here in code and is byte-deterministic: the Ed25519 signers are
// derived from fixed TEST-ONLY seed labels (Ed25519 signatures are deterministic), so the retained transcripts
// can be digest-pinned. These keys are not release keys: production trusts only src/main/release-config.ts,
// whose trust root is null until the operator supplies the release signing public key.
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';

const pkcs8Ed25519Prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
/** A deterministic test signer: { trustRoot (SPKI PEM), privateKey } from a label. */
export function testSigner(label) {
  const seed = createHash('sha256').update(`msgr-16.17 test-only signer: ${label}`).digest();
  const privateKey = createPrivateKey({ key: Buffer.concat([pkcs8Ed25519Prefix, seed]), format: 'der', type: 'pkcs8' });
  return { trustRoot: createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }), privateKey };
}
export const trusted = testSigner('trusted release signer');
export const stranger = testSigner('wrong signer');

/** The signed envelope bytes for manifest bytes: { manifest: base64(bytes), signature: base64(ed25519(bytes)) }. */
export function envelope(manifestBytes, privateKey, signature = sign(null, manifestBytes, privateKey)) {
  return Buffer.from(JSON.stringify({ manifest: Buffer.from(manifestBytes).toString('base64'),
    signature: Buffer.from(signature).toString('base64') }));
}
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const manifestBytes = (manifest) => Buffer.from(JSON.stringify(manifest));

export const currentVersion = '1.0.0';
export const platform = 'test-x64';
export const feedUrl = 'https://updates.msgr.invalid/desktop/test-x64/feed.json';
export const artifactUrl = (file) => new URL(file, feedUrl).href;
export const artifactBytes = (version) => Buffer.from(`MSGR desktop test installer ${version}\n`.repeat(64));
export function manifestFor(version, notes, artifact = artifactBytes(version)) {
  return { format: 'msgr-update-manifest/1', version, platform, notes,
    artifact: { file: `msgr-desktop-${version}-${platform}.bin`, size: artifact.length, sha256: sha256(artifact) } };
}

/**
 * The six named cases. Each yields the feed bytes, the artifact response (bytes or an Error for a failed
 * download) and the expected terminal snapshot. `fetchesArtifact` says whether the updater may reach the
 * artifact at all: wrong-signer, failed-verification and rollback must be refused before any download.
 */
export function updateCases() {
  const ok = manifestFor('1.1.0', 'Version 1.1.0\nFaster linking and fixed notification badges.');
  const okBytes = manifestBytes(ok);
  const tamperedArtifact = Buffer.from(artifactBytes('1.1.0')); tamperedArtifact[7] ^= 0x01;
  const forged = manifestFor('1.1.0', 'FORGED NOTES: install this unverified build');
  const rollback = manifestFor('0.9.0', 'Version 0.9.0 (older than the installed 1.0.0)');
  const signedNotes = manifestBytes(manifestFor('1.1.0', 'Version 1.1.0 signed notes'));
  const alteredNotes = manifestBytes(manifestFor('1.1.0', 'ALTERED NOTES: changed after signing'));
  return [
    { name: 'trusted', feed: envelope(okBytes, trusted.privateKey), artifact: artifactBytes('1.1.0'), fetchesArtifact: true,
      artifactFile: ok.artifact.file, expected: { state: 'ready', reason: '', offeredVersion: '1.1.0', notes: ok.notes } },
    { name: 'tampered', feed: envelope(okBytes, trusted.privateKey), artifact: tamperedArtifact, fetchesArtifact: true,
      artifactFile: ok.artifact.file, hiddenNotes: ok.notes, expected: { state: 'failed', reason: 'verification', offeredVersion: '', notes: '' } },
    { name: 'wrong-signer', feed: envelope(manifestBytes(forged), stranger.privateKey), artifact: artifactBytes('1.1.0'),
      fetchesArtifact: false, artifactFile: forged.artifact.file, hiddenNotes: forged.notes,
      expected: { state: 'failed', reason: 'verification', offeredVersion: '', notes: '' } },
    { name: 'rollback', feed: envelope(manifestBytes(rollback), trusted.privateKey), artifact: artifactBytes('0.9.0'),
      fetchesArtifact: false, artifactFile: rollback.artifact.file, hiddenNotes: rollback.notes,
      expected: { state: 'failed', reason: 'rollback', offeredVersion: '', notes: '' } },
    { name: 'failed-download', feed: envelope(okBytes, trusted.privateKey), artifact: new Error('connection reset mid-transfer'),
      fetchesArtifact: true, artifactFile: ok.artifact.file, hiddenNotes: ok.notes,
      expected: { state: 'failed', reason: 'download', offeredVersion: '', notes: '' } },
    { name: 'failed-verification', feed: envelope(alteredNotes, trusted.privateKey, sign(null, signedNotes, trusted.privateKey)),
      artifact: artifactBytes('1.1.0'), fetchesArtifact: false, artifactFile: ok.artifact.file, hiddenNotes: 'ALTERED NOTES',
      expected: { state: 'failed', reason: 'verification', offeredVersion: '', notes: '' } },
  ];
}
