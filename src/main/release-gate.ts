import { certifiedRecords } from './protection-capability.js';
import { performanceReleaseDecision, thresholdApprovals, type Approval } from './performance-policy.js';
import type { ReleaseConfig } from './release-config.js';
import { authenticateEvidence, readPolicy, type ReleaseEvidence } from './release-evidence.js';
import { installerTargetIds, obligations, operatorOwner, osOf, type Obligation } from './release-readiness.js';
import { verifyEnvelope } from './update-manifest.js';

/**
 * The fail-closed release decision (MSGR-16.14-DESKTOP; pure, no electron import, no I/O, nothing logs, frozen returns). It judges the evidence of
 * every installer target against facts the CALLER RE-DERIVED from the bytes and the tree (the artifact's sha256 and size, the git commit, the
 * package version, the build digest, the release configuration, the signing identifiers' shapes, the packaged native module, the native
 * verification tools' own verdict), authenticates that evidence only against the independently configured policy (release-evidence.ts), and then
 * asks for the two things evidence can never grant: a certification record per protection row (protection-capability.ts certifiedRecords(), EMPTY
 * in this build) and the engineering threshold approvals plus the memory-unit decision (performance-policy.ts thresholdApprovals(), EMPTY).
 *
 * `allow` is true only for mode `production`, scope `release` and an empty reason list. The `fixture` mode proves the logic with controlled
 * inputs and can never allow: its status is `simulated`. scripts/release-check.mjs is the only production caller; it passes no records, approvals
 * or mode of its own, and only its production ports ever reach `production`.
 */
export const releaseReasons = Object.freeze(['malformed', 'policy-unconfigured', 'evidence-missing', 'evidence-incomplete', 'evidence-simulated', 'evidence-tampered', 'untrusted-issuer',
  'self-authorizing', 'stale-source', 'wrong-version', 'wrong-platform', 'wrong-digest', 'tag-mismatch', 'signing-identity-absent', 'updater-unconfigured', 'updater-mismatch', 'native-module-missing',
  'native-unverified', 'native-verification-failed', 'uncertified', 'threshold-unapproved', 'conflict-unresolved'] as const);
export type ReleaseReason = (typeof releaseReasons)[number];
export type ReleaseStatus = 'publishable' | 'authentic' | 'refused' | 'incomplete' | 'simulated';
/** The reasons that mean "nothing was presented or could be checked yet" (exit 3); every other reason is a refusal (exit 1). */
export const incompleteReasons: readonly ReleaseReason[] = Object.freeze(['evidence-missing', 'evidence-incomplete', 'policy-unconfigured', 'signing-identity-absent',
  'updater-unconfigured', 'native-unverified']);
/** The OS verification tools a verified installer's evidence must name (scripts/installer.mjs `verify` steps). */
export const verifyTools: Readonly<Record<string, readonly string[]>> = Object.freeze({ darwin: Object.freeze(['codesign', 'spctl', 'xcrun']), win32: Object.freeze(['signtool']),
  linux: Object.freeze(['dpkg-sig']) });

export interface Artifact { readonly file: string; readonly size: number; readonly sha256: string }
export interface TargetInput {
  readonly target: string;
  /** The signed evidence envelope bytes, null when no file was given or found. */
  readonly evidence: Uint8Array | null;
  /** The artifact re-derived from the bytes on disk; null when it could not be read. */
  readonly artifact: Artifact | null;
  /** The signed update-manifest envelope bytes, and the sha256 of those exact bytes. */
  readonly manifest: Uint8Array | null; readonly manifestSha256: string | null;
  /** The OS's own verification tools re-run on this host: a foreign host or a missing tool is `unavailable`, never verified. */
  readonly verification: 'verified' | 'unavailable' | 'failed';
  /** The native module packaged for this target, re-derived (null: no prebuild for it). */
  readonly nativeModule: { readonly package: string; readonly version: string; readonly prebuild: string } | null;
  /** The signing identifier names that are missing or malformed in this process's environment, for this target's OS. */
  readonly signingMissing: readonly string[];
}
export interface Rederived {
  readonly commit: string | null; readonly version: string | null; readonly buildDigest: string | null;
  readonly release: ReleaseConfig; readonly releaseConfigSha256: string | null;
  /** The release tag the publish step uploads to (MSGR_RELEASE_TAG) and the commit it resolves to in this checkout, null when absent or unresolved. Only
   * scope `release` consults them: a missing tag, a tag that is not `v<version>` or one that does not resolve to `commit` is `tag-mismatch`. */
  readonly tag: string | null; readonly tagCommit: string | null;
}
export interface ReleaseInput {
  readonly mode: 'production' | 'fixture';
  /** `release` judges every installer target plus certification and approvals; `target` judges the given target(s) alone. */
  readonly scope: 'release' | 'target';
  /** The independently configured policy (parsed JSON or its bytes), or null when none is configured. */
  readonly policy: unknown;
  readonly rederived: Rederived;
  readonly targets: readonly TargetInput[];
  readonly readiness?: readonly Obligation[];
  readonly records?: readonly string[];
  readonly approvals?: readonly Approval[];
  /** The performance report (text or parsed) and its current digest, as perf-release-check reads them; null when absent. */
  readonly perfReport?: unknown; readonly perfDigest?: string;
}
export interface ReleaseVerdict {
  readonly allow: boolean; readonly status: ReleaseStatus; readonly reasons: readonly ReleaseReason[]; readonly outstanding: readonly string[]; readonly owner: typeof operatorOwner;
}

/** Checks one target's authenticated evidence against the re-derived facts; every defect adds its own closed reason. */
function judgeTarget(input: ReleaseInput, policy: NonNullable<ReturnType<typeof readPolicy>>, t: TargetInput, add: (reason: ReleaseReason, item: string) => void): ReleaseEvidence | null {
  const { rederived: r } = input, at = (what: string) => `${what}:${t.target}`;
  if (!t.evidence) { add('evidence-missing', at('evidence')); return null; }
  const verdict = authenticateEvidence(t.evidence, policy);
  if (!verdict.ok) { add(verdict.reason, at('evidence')); return null; }
  const ev = verdict.evidence;
  if (ev.source === 'simulated') add('evidence-simulated', at('evidence'));
  if (ev.target !== t.target || !(installerTargetIds as readonly string[]).includes(t.target)) add('wrong-platform', at('target'));
  if (ev.commit !== r.commit || ev.buildDigest !== r.buildDigest) add('stale-source', at('source'));
  if (ev.version !== r.version) add('wrong-version', at('version'));
  if (!t.artifact) add('evidence-incomplete', at('artifact'));
  else if (ev.artifact.sha256 !== t.artifact.sha256 || ev.artifact.size !== t.artifact.size || ev.artifact.file !== t.artifact.file) add('wrong-digest', at('artifact'));
  if (t.signingMissing.length > 0) add('signing-identity-absent', at('signing'));
  // DECLINED (review nit, MSGR-16.14 round 1): the configured identifier is not compared with `ev.signer`. The identifiers differ in kind per OS (a macOS
  // identity name, a Windows certificate SHA1, a Debian key id) and the producer's signer string has no uniform format to compare them with; pinning the
  // identity in the native verifySteps (codesign -R, signtool /sha1, a dpkg-sig key id) is the named gap, left to the attended signing rows.
  const tools = verifyTools[osOf(t.target)] ?? [];
  if (!tools.every((tool) => ev.verifiedBy.includes(tool))) add('evidence-incomplete', at('verified-by'));
  // The OS verification tools run only on their own native host. The single-target check (one native runner per target) must run them; the
  // whole-release check runs on whichever host the publish job has and cannot re-run a foreign target's tools, so it relies on the required
  // per-target check jobs for that (release.yml `needs`) and still refuses any target whose tools it DID run and that failed.
  if (t.verification === 'unavailable' && input.scope === 'target') add('native-unverified', at('verify'));
  else if (t.verification === 'failed') add('native-verification-failed', at('verify'));
  if (!t.nativeModule) add('native-module-missing', at('native-module'));
  else if (t.nativeModule.package !== ev.nativeModule.package || t.nativeModule.version !== ev.nativeModule.version || t.nativeModule.prebuild !== ev.nativeModule.prebuild) add('native-module-missing', at('native-module'));
  if (r.release.state !== 'configured') add('updater-unconfigured', at('updater'));
  else {
    if (ev.releaseConfigSha256 !== r.releaseConfigSha256 || ev.feedUrl !== r.release.feedUrl) add('updater-mismatch', at('updater'));
    if (!t.manifest) add('evidence-incomplete', at('manifest'));
    else {
      const signed = verifyEnvelope(t.manifest, r.release.trustRoot);
      if (!signed.ok) add('updater-mismatch', at('manifest'));
      else {
        const m = signed.manifest;
        // An artifact that could not be read is already `evidence-incomplete`; the manifest is judged against it only when it exists.
        if (m.version !== r.version || m.platform !== t.target || (t.artifact && (m.artifact.sha256 !== t.artifact.sha256 || m.artifact.size !== t.artifact.size))
          || t.manifestSha256 !== ev.updateManifestSha256) add('updater-mismatch', at('manifest'));
      }
    }
  }
  for (const row of ev.attended) {
    if (row.source === 'simulated') add('evidence-simulated', `attended:${row.id}`);
    else if (row.status !== 'recorded') add('evidence-incomplete', `attended:${row.id}`);
  }
  return ev;
}

export function releaseDecision(input: ReleaseInput): ReleaseVerdict {
  const reasons = new Set<ReleaseReason>(), outstanding: string[] = [];
  const add = (reason: ReleaseReason, item: string): void => { reasons.add(reason); outstanding.push(`${reason}:${item}`); };
  const policy = input.policy === null || input.policy === undefined ? null : readPolicy(input.policy);
  const evidences: ReleaseEvidence[] = [];
  if (input.policy === null || input.policy === undefined) add('policy-unconfigured', 'policy');
  else if (!policy) add('malformed', 'policy');
  else if (input.scope === 'release' && (policy.targets.length !== installerTargetIds.length || !installerTargetIds.every((t) => policy.targets.includes(t)))) add('policy-unconfigured', 'policy-targets');
  const wanted = input.scope === 'release' ? [...installerTargetIds] : input.targets.map((t) => t.target);
  for (const target of wanted) {
    const t = input.targets.find((x) => x.target === target);
    if (!policy) continue;
    if (!t) { add('evidence-missing', `evidence:${target}`); continue; }
    const ev = judgeTarget(input, policy, t, add);
    if (ev) evidences.push(ev);
  }
  if (input.scope === 'release') {
    // The tag the artifacts are uploaded to must be this version's tag AND resolve to the commit every target's evidence was checked against.
    const r = input.rederived;
    if (!r.tag || r.version === null || r.tag !== `v${r.version}` || r.commit === null || r.tagCommit !== r.commit) add('tag-mismatch', 'release-tag');
    const covered = new Set(evidences.flatMap((ev) => ev.attended.filter((a) => a.status === 'recorded' && a.source === 'native').map((a) => a.id)));
    const rows = input.readiness ?? obligations();
    for (const row of rows) if (!covered.has(row.id)) add('evidence-incomplete', `attended:${row.id}`);
    const records = input.records ?? certifiedRecords();
    for (const row of rows) if (row.kind === 'protection' && !records.includes(row.id)) add('uncertified', `certification:${row.id}`);
    if (input.perfReport === null || input.perfReport === undefined) add('evidence-missing', 'performance-report');
    else {
      const perf = performanceReleaseDecision(input.perfReport, input.approvals ?? thresholdApprovals(), input.perfDigest);
      if (perf.reasons.includes('malformed-report')) add('malformed', 'performance-report');
      for (const item of perf.outstanding) {
        const kind = item.split(':')[0];
        add(kind === 'threshold' ? 'threshold-unapproved' : kind === 'conflict' ? 'conflict-unresolved' : 'evidence-incomplete', `performance:${item}`);
      }
    }
  }
  if (input.mode === 'fixture') add('evidence-simulated', 'mode');
  const list = releaseReasons.filter((reason) => reasons.has(reason));
  const status: ReleaseStatus = list.includes('evidence-simulated') ? 'simulated' : list.some((r) => !incompleteReasons.includes(r)) ? 'refused'
    : list.length > 0 ? 'incomplete' : input.scope === 'release' ? 'publishable' : 'authentic';
  return Object.freeze({ allow: status === 'publishable' && input.mode === 'production', status, reasons: Object.freeze(list), outstanding: Object.freeze([...new Set(outstanding)]), owner: operatorOwner });
}
