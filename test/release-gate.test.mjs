// MSGR-16.14-DESKTOP AC2: the PRODUCTION release decision (dist/main/release-gate.js, release-evidence.js) rejects each named defect with its own closed
// reason and status. Every case runs the real releaseDecision / authenticateEvidence over the controlled fixtures of test/fixtures/release/make-evidence.mjs
// (test-only deterministic issuer keys); only the independently configured POLICY object decides whom to trust. The fixture set proving the gate logic is
// kept apart from any publication path: mode `fixture` can never allow, and the production CLI (test/release-check.test.mjs) passes no records or approvals.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sign } from 'node:crypto';
import { importDist } from './fixtures/release/subject.mjs';
import { artifactBytes, certifiedAll, commit, evidenceObject, feedUrl, fixtureRelease as untaggedRelease, issuer, issuerId, manifestFor, performanceReportMet, policyBytes,
  policyObject, rederived as untagged, rogue, sha256, signEvidence, signEvidenceBytes, targetInput, targets, version } from './fixtures/release/make-evidence.mjs';
import { trusted, stranger } from './fixtures/update/make-fixtures.mjs';

const { releaseDecision, releaseReasons, incompleteReasons } = await importDist('release-gate.js');
const { authenticateEvidence, readEvidence, readPolicy, selfAuthorizing } = await importDist('release-evidence.js');
const { obligations } = await importDist('release-readiness.js');

// The release tag re-derived by scripts/release-check.mjs (v<version>, resolving to the checked commit). Added here rather than in make-evidence.mjs, whose
// bytes the retained contract-gate receipts pin as a vector; only the whole-release scope consults it.
const rederived = (over = {}) => untagged({ tag: `v${version}`, tagCommit: commit, ...over });
const fixtureRelease = (over = {}) => untaggedRelease({ rederived: rederived(), ...over });
const target = 'linux-x64';
/** One target judged by the production gate logic (scope target, production mode): `evidence` / `input` / `sign` override that target's fixture pieces. */
const one = (over = {}, rest = {}) => releaseDecision({ mode: 'production', scope: 'target', policy: policyObject(), rederived: rederived(), targets: [targetInput(target, over)], ...rest });
const only = (verdict) => verdict.reasons;
// A private-key PEM header assembled at runtime: no key material belongs in the repository, not even a placeholder.
const privatePem = `-----BEGIN ${'PRIVATE'} KEY-----\nMC4CAQAwBQYDK2VwBCIEIA==\n-----END ${'PRIVATE'} KEY-----`;

test('R0 a well-formed, authentic, current fixture target is judged authentic with no reason, and one target is never a release', () => {
  const verdict = one();
  assert.deepEqual([verdict.status, verdict.reasons, verdict.outstanding, verdict.allow], ['authentic', [], [], false]);
  assert.equal(verdict.owner, 'MSGR operator');
  assert.ok(releaseReasons.includes('uncertified') && !incompleteReasons.includes('uncertified'), 'a missing certification is a refusal, never merely incomplete');
});

test('R1 a missing evidence file is incomplete / evidence-missing', () => {
  const verdict = one({ input: { evidence: null } });
  assert.deepEqual([verdict.status, only(verdict), verdict.allow], ['incomplete', ['evidence-missing'], false]);
});

test('R2 an attended row that is not recorded keeps the evidence incomplete', () => {
  const rows = evidenceObject(target).attended;
  const verdict = one({ evidence: { attended: rows.map((row, i) => (i === 0 ? { ...row, status: 'incomplete' } : row)) } });
  assert.deepEqual([verdict.status, only(verdict)], ['incomplete', ['evidence-incomplete']]);
  assert.ok(verdict.outstanding.some((item) => item.startsWith('evidence-incomplete:attended:')));
});

test('R3 simulated evidence, or any fixture-mode run, is simulated and never allowed', () => {
  const evidence = one({ evidence: { source: 'simulated' } });
  assert.deepEqual([evidence.status, only(evidence), evidence.allow], ['simulated', ['evidence-simulated'], false]);
  const attended = evidenceObject(target).attended;
  const row = one({ evidence: { attended: attended.map((a, i) => (i === 0 ? { ...a, source: 'simulated' } : a)) } });
  assert.deepEqual([row.status, only(row)], ['simulated', ['evidence-simulated']]);
  const fixture = releaseDecision({ mode: 'fixture', scope: 'target', policy: policyObject(), rederived: rederived(), targets: [targetInput(target)] });
  assert.deepEqual([fixture.status, only(fixture), fixture.allow], ['simulated', ['evidence-simulated'], false]);
});

/** Flip the version text INSIDE the signed evidence bytes and keep the original signature: the bytes no longer verify. */
function tamper(envelope) {
  const outer = JSON.parse(envelope.toString('utf8'));
  const inner = Buffer.from(outer.evidence, 'base64').toString('utf8').replace('"version":"1.2.3"', '"version":"1.2.4"');
  return Buffer.from(JSON.stringify({ ...outer, evidence: Buffer.from(inner).toString('base64') }));
}
test('R4 one changed byte of signed evidence is refused as evidence-tampered', () => {
  const verdict = one({ input: { evidence: tamper(targetInput(target).evidence) } });
  assert.deepEqual([verdict.status, only(verdict)], ['refused', ['evidence-tampered']]);
  const truncated = one({ input: { evidence: targetInput(target).evidence.subarray(0, 40) } });
  assert.deepEqual(only(truncated), ['malformed']);
  const other = one({ sign: { id: issuerId, key: rogue.privateKey } });
  assert.deepEqual(only(other), ['evidence-tampered'], 'a signature by another key under a trusted id does not verify against the policy key');
});

test('R5 a valid signature by an issuer the policy does not name is untrusted-issuer, distinct from tampered', () => {
  const verdict = one({ sign: { id: 'rogue-issuer', key: rogue.privateKey } });
  assert.deepEqual([verdict.status, only(verdict)], ['refused', ['untrusted-issuer']]);
  const unknownId = one({ sign: { id: 'someone-else', key: issuer.privateKey } });
  assert.deepEqual(only(unknownId), ['untrusted-issuer'], 'even the right key is untrusted under an id the policy lacks');
  assert.notDeepEqual(only(verdict), only(one({ input: { evidence: tamper(targetInput(target).evidence) } })));
});

test('R6 evidence of another commit or another build is stale-source', () => {
  assert.deepEqual(only(one({ evidence: { commit: 'cd34'.repeat(10) } })), ['stale-source']);
  assert.deepEqual(only(one({ evidence: { buildDigest: sha256('another dist') } })), ['stale-source']);
  const verdict = releaseDecision({ mode: 'production', scope: 'target', policy: policyObject(), rederived: rederived({ commit: 'ef56'.repeat(10) }), targets: [targetInput(target)] });
  assert.deepEqual([verdict.status, only(verdict)], ['refused', ['stale-source']], 'the re-derived HEAD moved on');
});

test('R7 evidence or a manifest of another version is refused (wrong-version, updater-mismatch)', () => {
  assert.deepEqual(only(one({ evidence: { version: '1.2.4' } })), ['wrong-version']);
  const verdict = releaseDecision({ mode: 'production', scope: 'target', policy: policyObject(), rederived: rederived({ version: '9.9.9' }), targets: [targetInput(target)] });
  assert.deepEqual([...only(verdict)], ['wrong-version', 'updater-mismatch']);
});

test('R8 evidence for another target is wrong-platform', () => {
  const verdict = one({ evidence: { target: 'darwin-arm64' } });
  assert.deepEqual([verdict.status, only(verdict)], ['refused', ['wrong-platform']]);
});

test('R9 an artifact whose RE-DERIVED digest or size differs from the evidence is wrong-digest, distinct from a manifest mismatch', () => {
  const swapped = artifactBytes('darwin-x64');
  const verdict = one({ input: { artifact: { file: targetInput(target).artifact.file, size: swapped.length, sha256: sha256(swapped) } } });
  // The signed manifest names the ORIGINAL artifact, so a swapped file also disagrees with it; the evidence defect is its own reason.
  assert.deepEqual([verdict.status, only(verdict)], ['refused', ['wrong-digest', 'updater-mismatch']]);
  const shorter = one({ input: { artifact: { ...targetInput(target).artifact, size: 5 } } });
  assert.deepEqual(only(shorter), ['wrong-digest', 'updater-mismatch']);
  const evidenceOnly = one({ evidence: { artifact: { ...evidenceObject(target).artifact, sha256: sha256('the evidence names another file') } } });
  assert.deepEqual(only(evidenceOnly), ['wrong-digest'], 'evidence that names another digest than the bytes on disk, with a manifest that matches the bytes');
  const manifest = manifestFor(target, { artifactOver: { sha256: sha256('not the artifact') } });
  const mismatch = one({ manifest });
  assert.deepEqual(only(mismatch), ['updater-mismatch'], 'the manifest names another digest: an updater defect, not an evidence defect');
  const absent = one({ input: { artifact: null } });
  assert.deepEqual(only(absent), ['evidence-incomplete'], 'an artifact that cannot be read cannot be re-derived');
});

test('R10 the update manifest must verify under the BUILD-TIME trust root and name this version, platform, artifact and exact bytes', () => {
  for (const [name, manifest] of Object.entries({ 'another signer': manifestFor(target, { signer: stranger }), 'another platform': manifestFor(target, { over: { platform: 'darwin-arm64' } }),
    'another version': manifestFor(target, { over: { version: '1.2.4' } }), 'another size': manifestFor(target, { artifactOver: { size: 5 } }),
    garbage: Buffer.from('{"manifest":"x","signature":"y"}') })) {
    assert.deepEqual(only(one({ manifest })), ['updater-mismatch'], name);
  }
  assert.deepEqual(only(one({ manifest: null })), ['evidence-incomplete'], 'no manifest to check');
  assert.deepEqual(only(one({ input: { manifestSha256: sha256('other bytes') } })), ['updater-mismatch'], 'the evidence binds the exact manifest bytes');
});

test('R11 an absent or malformed signing identity is signing-identity-absent (incomplete)', () => {
  const verdict = one({ input: { signingMissing: ['MSGR_DEB_SIGN_KEYID', 'MSGR_DEB_MAINTAINER'] } });
  assert.deepEqual([verdict.status, only(verdict), verdict.allow], ['incomplete', ['signing-identity-absent'], false]);
});

test('R12 an unconfigured updater, or a different configuration or feed, is refused', () => {
  const unconfigured = releaseDecision({ mode: 'production', scope: 'target', policy: policyObject(), rederived: rederived({ release: { state: 'unconfigured', reason: 'missing' }, releaseConfigSha256: null }),
    targets: [targetInput(target)] });
  assert.deepEqual([unconfigured.status, only(unconfigured)], ['incomplete', ['updater-unconfigured']]);
  assert.deepEqual(only(one({ evidence: { releaseConfigSha256: sha256('another config') } })), ['updater-mismatch']);
  assert.deepEqual(only(one({ evidence: { feedUrl: 'https://elsewhere.invalid/feed.json' } })), ['updater-mismatch']);
  assert.ok(feedUrl.startsWith('https://updates.msgr.invalid/'), 'the fixture feed the evidence names by default');
});

test('R13 evidence that supplies its own trust root or key is self-authorizing, even under a VALID signature of a trusted issuer', () => {
  for (const [name, extra] of Object.entries({ trustRoot: { trustRoot: trusted.trustRoot }, publicKey: { publicKey: rogue.trustRoot }, issuerKey: { issuerKey: rogue.trustRoot },
    issuers: { issuers: [{ id: 'mine', publicKey: rogue.trustRoot }] } })) {
    const verdict = one({ evidence: extra });
    assert.deepEqual([name, verdict.status, only(verdict)], [name, 'refused', ['self-authorizing']]);
  }
  const outer = JSON.parse(targetInput(target).evidence.toString('utf8'));
  const envelope = Buffer.from(JSON.stringify({ ...outer, trustRoot: rogue.trustRoot }));
  assert.deepEqual(only(one({ input: { evidence: envelope } })), ['self-authorizing'], 'a trust root on the ENVELOPE too');
  const nested = one({ evidence: { attended: evidenceObject(target).attended.map((row, i) => (i === 0 ? { ...row, nested: { deep: { publicKey: 'x' } } } : row)) } });
  assert.deepEqual(only(nested), ['self-authorizing'], 'at any depth');
  assert.equal(selfAuthorizing({ a: [{ b: { TrustRoot: 1 } }] }), true);
  assert.equal(selfAuthorizing({ a: 1, b: { c: 'trustRoot' } }), false, 'a value is not a name');
});

test('R14 an approved / passed / certified flag in evidence is self-authorizing and never read as a certification', () => {
  for (const flag of ['approved', 'passed', 'certified', 'Approved', 'PASSED']) {
    const verdict = one({ evidence: { [flag]: true } });
    assert.deepEqual([flag, verdict.status, only(verdict)], [flag, 'refused', ['self-authorizing']]);
  }
  const release = releaseDecision({ ...fixtureRelease({ mode: 'production' }), records: [] });
  assert.ok(release.reasons.includes('uncertified'), 'evidence cannot certify: only records the policy side holds');
});

test('R15 a complete fixture set proves the logic as `simulated`; the same inputs with the PRODUCTION (empty) records and approvals are refused', () => {
  const fixture = releaseDecision(fixtureRelease());
  assert.deepEqual([fixture.status, only(fixture), fixture.allow], ['simulated', ['evidence-simulated'], false], 'every check passes; the mode alone keeps it simulated');
  assert.deepEqual(fixture.outstanding, ['evidence-simulated:mode']);
  const logic = releaseDecision(fixtureRelease({ mode: 'production' }));
  assert.deepEqual([logic.status, only(logic), logic.allow], ['publishable', [], true], 'the pure function allows only on production mode, full evidence, every record and every approval');
  const production = releaseDecision(fixtureRelease({ mode: 'production', records: undefined, approvals: undefined }));
  assert.equal(production.allow, false);
  assert.equal(production.status, 'refused');
  for (const reason of ['uncertified', 'threshold-unapproved', 'conflict-unresolved']) assert.ok(production.reasons.includes(reason), reason);
  assert.ok(production.outstanding.some((item) => item === 'conflict-unresolved:performance:conflict:memory'));
  const protection = obligations().filter((row) => row.kind === 'protection');
  assert.ok(protection.length > 0 && protection.every((row) => production.outstanding.includes(`uncertified:certification:${row.id}`)), 'every protection row is outstanding');
  const partial = releaseDecision(fixtureRelease({ mode: 'production', records: certifiedAll().slice(1) }));
  assert.equal(partial.allow, false); assert.deepEqual(only(partial), ['uncertified'], 'one missing record blocks the release');
  const unapproved = releaseDecision(fixtureRelease({ mode: 'production', approvals: [] }));
  assert.deepEqual(only(unapproved), ['threshold-unapproved', 'conflict-unresolved']);
});

test('R16 a missing or different native module (no libsignal prebuild for the target) is native-module-missing', () => {
  assert.deepEqual(only(one({ input: { nativeModule: null } })), ['native-module-missing']);
  assert.deepEqual(only(one({ input: { nativeModule: { package: '@signalapp/libsignal-client', version: '0.0.1', prebuild: 'prebuilds/linux-x64/x.node' } } })), ['native-module-missing']);
});

test('R17 native verification: a failed tool is refused; an unavailable one is incomplete for one target and is left to the per-target jobs for the whole release', () => {
  const unavailable = one({ input: { verification: 'unavailable' } }), failed = one({ input: { verification: 'failed' } });
  assert.deepEqual([unavailable.status, only(unavailable)], ['incomplete', ['native-unverified']]);
  assert.deepEqual([failed.status, only(failed)], ['refused', ['native-verification-failed']]);
  const wholeUnavailable = fixtureRelease({ mode: 'production', targets: targets.map((t, i) => targetInput(t, { input: { verification: 'unavailable' } }, i === 0)) });
  assert.equal(releaseDecision(wholeUnavailable).allow, true, 'release scope: the required per-target jobs verified; this host re-ran what it could');
  const wholeFailed = fixtureRelease({ mode: 'production', targets: targets.map((t, i) => targetInput(t, { input: { verification: t === 'win32-x64' ? 'failed' : 'verified' } }, i === 0)) });
  assert.deepEqual(only(releaseDecision(wholeFailed)), ['native-verification-failed']);
  const noTools = one({ evidence: { verifiedBy: ['codesign'] } });
  const win = releaseDecision({ mode: 'production', scope: 'target', policy: policyObject(), rederived: rederived(), targets: [targetInput('win32-x64', { evidence: { verifiedBy: ['makensis'] } })] });
  assert.deepEqual(only(win), ['evidence-incomplete'], 'evidence that does not name the OS verification tool did not run it');
  assert.deepEqual(only(noTools), ['evidence-incomplete']);
});

test('R18 the policy is independent: unset, malformed, or missing a required target never authenticates anything', () => {
  const unset = releaseDecision({ mode: 'production', scope: 'target', policy: null, rederived: rederived(), targets: [targetInput(target)] });
  assert.deepEqual([unset.status, only(unset)], ['incomplete', ['policy-unconfigured']]);
  const malformed = releaseDecision({ mode: 'production', scope: 'target', policy: { format: 'x' }, rederived: rederived(), targets: [targetInput(target)] });
  assert.deepEqual([malformed.status, only(malformed)], ['refused', ['malformed']]);
  const narrow = releaseDecision(fixtureRelease({ mode: 'production', policy: policyObject({ targets: ['linux-x64'] }) }));
  assert.ok(narrow.reasons.includes('policy-unconfigured') && !narrow.allow, 'a policy that requires fewer targets is not a release policy');
  const missingTarget = releaseDecision(fixtureRelease({ mode: 'production', targets: targets.slice(1).map((t, i) => targetInput(t, {}, i === 0)) }));
  assert.ok(missingTarget.reasons.includes('evidence-missing') && !missingTarget.allow, 'every installer target needs its evidence');
});

test('R18b the release tag is bound to the checked commit and version: a missing tag, a tag of another commit or of another version is refused as tag-mismatch', () => {
  assert.deepEqual(only(releaseDecision(fixtureRelease({ mode: 'production' }))), [], 'v<version> resolving to the checked commit passes');
  const cases = { 'a tag of another commit': { tagCommit: 'ef56'.repeat(10) }, 'a tag of another version': { tag: 'v9.9.9' }, 'no tag': { tag: null, tagCommit: null },
    'an empty tag': { tag: '', tagCommit: null }, 'a tag that does not resolve': { tagCommit: null }, 'a bare version': { tag: '1.2.3' } };
  for (const [name, over] of Object.entries(cases)) {
    const verdict = releaseDecision(fixtureRelease({ mode: 'production', rederived: rederived(over) }));
    assert.deepEqual([name, verdict.status, verdict.allow, only(verdict)], [name, 'refused', false, ['tag-mismatch']]);
    assert.ok(verdict.outstanding.includes('tag-mismatch:release-tag'), name);
  }
  assert.ok(releaseReasons.includes('tag-mismatch') && !incompleteReasons.includes('tag-mismatch'), 'a missing or wrong tag is a refusal, never merely incomplete');
  assert.deepEqual(only(one({}, { rederived: rederived({ tag: null, tagCommit: null }) })), [], 'one target is never published, so its check does not consult the tag');
});

test('R19 the policy parser is strict (exact fields, Ed25519 SPKI keys, unique ids and keys, known targets) and a private key is no issuer key', () => {
  assert.ok(readPolicy(policyBytes()), 'the fixture policy parses');
  const refused = {
    'extra field': policyObject({ extra: 1 }), 'another format': policyObject({ format: 'msgr-release-policy/2' }), 'no issuers': policyObject({ issuers: [] }),
    'a private key': policyObject({ issuers: [{ id: 'a', role: 'release-evidence', publicKey: privatePem }] }),
    'a role': policyObject({ issuers: [{ id: 'a', role: 'admin', publicKey: issuer.trustRoot }] }),
    'a duplicate id': policyObject({ issuers: [{ id: 'a', role: 'release-evidence', publicKey: issuer.trustRoot }, { id: 'a', role: 'release-evidence', publicKey: rogue.trustRoot }] }),
    'a duplicate key': policyObject({ issuers: [{ id: 'a', role: 'release-evidence', publicKey: issuer.trustRoot }, { id: 'b', role: 'release-evidence', publicKey: issuer.trustRoot }] }),
    'an unknown target': policyObject({ targets: ['linux-arm64'] }), 'no targets': policyObject({ targets: [] }), 'a repeated target': policyObject({ targets: [target, target] }),
  };
  for (const [name, value] of Object.entries(refused)) assert.equal(readPolicy(value), null, name);
  assert.equal(readPolicy(Buffer.from('not json')), null);
  assert.equal(readPolicy(new Uint8Array(0)), null);
});

test('R20 the evidence parser is strict, and an attended update answer is validated against security.ts\'s own update.status / update.install response', () => {
  const good = Buffer.from(JSON.stringify(evidenceObject(target)));
  assert.ok(readEvidence(good), 'the fixture evidence parses');
  const bad = (over) => readEvidence(Buffer.from(JSON.stringify({ ...evidenceObject(target), ...over })));
  assert.equal(bad({ extra: 1 }), null);
  assert.equal(bad({ version: '1.2' }), null); assert.equal(bad({ target: 'linux-arm64' }), null); assert.equal(bad({ commit: 'abc' }), null);
  assert.equal(bad({ source: 'maybe' }), null); assert.equal(bad({ feedUrl: 'http://insecure.invalid/' }), null);
  assert.equal(bad({ artifact: { file: '../x', size: 1, sha256: 'a'.repeat(64) } }), null);
  assert.equal(bad({ nativeModule: { package: 'p', version: '1', prebuild: '../x.node' } }), null);
  const rows = evidenceObject(target).attended, update = rows.find((r) => r.id.includes(':update'));
  assert.ok(update.updateStatus && update.updateInstall);
  for (const [name, row] of Object.entries({ 'extra field in the status answer': { ...update, updateStatus: { ...update.updateStatus, extra: 1 } },
    'a mistyped notes': { ...update, updateStatus: { ...update.updateStatus, notes: 5 } }, 'a missing state in the install answer': { ...update, updateInstall: { schemaVersion: 1 } },
    'schemaVersion 2': { ...update, updateInstall: { schemaVersion: 2, state: 'ready' } }, 'an answer on a row that is not an update row': { ...rows[0], updateStatus: update.updateStatus } })) {
    assert.equal(bad({ attended: [row] }), null, name);
  }
  assert.ok(bad({ attended: [update] }), 'a valid update row');
  const verdict = authenticateEvidence(signEvidence({ ...evidenceObject(target), attended: [{ ...update, updateStatus: { ...update.updateStatus, notes: 5 } }] }), readPolicy(policyObject()));
  assert.deepEqual(verdict, { ok: false, reason: 'malformed' });
});

test('R21 authentication consults ONLY the policy: evidence cannot name its own key, and a handwritten passed flag or a recording fake carries no weight', () => {
  const policy = readPolicy(policyObject());
  assert.equal(authenticateEvidence(targetInput(target).evidence, policy).ok, true);
  const otherPolicy = readPolicy(policyObject({ issuers: [{ id: issuerId, role: 'release-evidence', publicKey: rogue.trustRoot }] }));
  assert.deepEqual(authenticateEvidence(targetInput(target).evidence, otherPolicy), { ok: false, reason: 'evidence-tampered' }, 'the same bytes under another configured key');
  const bytes = Buffer.from(JSON.stringify(evidenceObject(target)));
  const handwritten = Buffer.from(JSON.stringify({ evidence: bytes.toString('base64'), signature: Buffer.alloc(64).toString('base64'), issuer: issuerId }));
  assert.deepEqual(authenticateEvidence(handwritten, policy), { ok: false, reason: 'evidence-tampered' });
  const signature = sign(null, bytes, issuer.privateKey);
  assert.equal(authenticateEvidence(signEvidenceBytes(bytes, { signature }), policy).ok, true);
  for (const junk of [Buffer.alloc(0), Buffer.from('null'), Buffer.from('[]'), Buffer.from('{"evidence":1,"signature":2,"issuer":3}'), Buffer.alloc(200000, 0x61)]) {
    assert.equal(authenticateEvidence(junk, policy).ok, false);
  }
  assert.equal(commit.length, 40);
  assert.deepEqual([...targets], ['darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64', 'linux-x64']);
  assert.ok(performanceReportMet().outcomes.length > 0);
});
