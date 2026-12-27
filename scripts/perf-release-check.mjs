// `npm run perf:release-check [report.json]` (MSGR-16.16-DESKTOP): the performance release-policy check. It reads the current performance report
// (test/fixtures/perf/retained/<digest16>/performance-report.json, or the path argument), parses it strictly, and applies
// performanceReleaseDecision() (src/main/performance-policy.ts) with the PRODUCTION approvals, which are EMPTY: no engineering threshold approval
// exists, so it REFUSES with the closed reasons and the outstanding items, never names or paths. Exit 1 = refused (always, in this build),
// 2 = usage error or a missing / malformed report, 0 = allowed (only ever with injected approvals AND evidence in a test). MSGR-11.294-DESKTOP nit 2: a report is never trusted for
// what it CITES: the check re-derives every outcome from the retained artifacts (the code `npm run perf:report` runs) and OPENS every artifact a supplied outcome names, so a hand-written
// report refuses `evidence-missing` (a cited file that is absent, unreadable or not what the artifacts yield for that target and host) or `evidence-stale` (a figure, word, reason or flag that
// differs), both with the item `evidence:<target>:<host>` (closed words; no path or name is echoed). scripts/release-check.mjs is left unchanged: it reads only the retained, digest-keyed
// report and never a caller-supplied path, so the nit does not apply there. It is deliberately a CLI only: it is NOT
// wired into scripts/installer.mjs or the updater, so `npm run installer` does not start refusing; MSGR-16.14-DESKTOP owns release certification and
// consumes this decision (contracts/msgr-16-16-desktop.yaml): scripts/release-check.mjs --aggregate reads the SAME retained report and applies the same
// performanceReleaseDecision() with the same EMPTY production approvals, so a release cannot be publishable while this check refuses.
import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { digestDir } from '../test/evidence-dir.mjs';
import { decisionReasons, performanceReleaseDecision, parsePerformanceReport, thresholdApprovals } from '../dist/main/performance-policy.js';
import { reportDigest, reportFile, repoRoot, retainedDir } from '../test/fixtures/perf/report-evidence.mjs';
import { currentReport } from '../test/fixtures/perf/write-report.mjs';

/** The production evidence: the outcomes `perf:report` derives now, and a cited artifact opened under the repo root (the parser already refuses absolute and `..` paths). */
const productionEvidence = { derive: async () => (await currentReport()).report.outcomes, read: (path) => readFile(new URL(path, repoRoot)) };

/** Re-derives and opens the evidence of every supplied outcome: [reason, item] pairs. A derivation that cannot run is itself `evidence-missing`, never a pass. */
async function evidenceFindings(outcomes, { derive, read }) {
  let derived; try { derived = new Map((await derive()).map((o) => [`${o.target}:${o.host}`, o])); } catch { return [['evidence-missing', 'evidence:derivation']]; }
  const found = [];
  for (const o of outcomes) {
    const item = `evidence:${o.target}:${o.host}`, want = derived.get(`${o.target}:${o.host}`);
    let missing = !want;
    for (const path of o.artifacts) if (!want?.artifacts.includes(path) || !(await read(path).then(() => true, () => false))) missing = true;
    if (missing) found.push(['evidence-missing', item]); else if (!isDeepStrictEqual(o, want)) found.push(['evidence-stale', item]);
  }
  return found;
}

/** Runs the check; returns { code, lines } (the caller prints), so a test can drive it without a process. `approvals` and `evidence` are test seams; production uses the real ones. */
export async function check(argv, { approvals = thresholdApprovals(), evidence = productionEvidence } = {}) {
  if (argv.length > 1) return { code: 2, lines: ['perf-release-check: usage: perf-release-check [report.json]'] };
  const digest = await reportDigest();
  let text;
  try { text = await readFile(argv[0] ?? new URL(reportFile, digestDir(retainedDir, digest)), 'utf8'); } catch { return { code: 2, lines: ['perf-release-check: no performance report to read (run `npm run perf:report`)'] }; }
  let parsed;
  try { parsed = parsePerformanceReport(text); } catch { return { code: 2, lines: ['perf-release-check: the performance report is malformed (malformed-report); nothing was judged'] }; }
  const decision = performanceReleaseDecision(text, approvals, digest), extra = await evidenceFindings(parsed.outcomes, evidence);
  if (decision.allow && extra.length === 0) return { code: 0, lines: ['perf-release-check: the performance policy allows this release'] };
  const reasons = decisionReasons.filter((r) => decision.reasons.includes(r) || extra.some(([word]) => word === r)), outstanding = [...new Set([...decision.outstanding, ...extra.map(([, item]) => item)])];
  return { code: 1, lines: [`perf-release-check: REFUSED (owner ${decision.owner})`, `reasons: ${reasons.join(', ')}`, `outstanding: ${outstanding.length}`, ...outstanding.map((item) => `  - ${item}`)] };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const { code, lines } = await check(process.argv.slice(2));
  (code === 2 ? process.stderr : process.stdout).write(`${lines.join('\n')}\n`);
  process.exitCode = code;
}
