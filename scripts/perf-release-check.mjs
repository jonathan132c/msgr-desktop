// `npm run perf:release-check [report.json]` (MSGR-16.16-DESKTOP): the performance release-policy check. It reads the current performance report
// (test/fixtures/perf/retained/<digest16>/performance-report.json, or the path argument), parses it strictly, and applies
// performanceReleaseDecision() (src/main/performance-policy.ts) with the PRODUCTION approvals, which are EMPTY: no engineering threshold approval
// exists, so it REFUSES with the closed reasons and the outstanding items, never names or paths. Exit 1 = refused (always, in this build),
// 2 = usage error or a missing / malformed report, 0 = allowed (only ever with injected approvals in a test). It is deliberately a CLI only: it is NOT
// wired into scripts/installer.mjs or the updater, so `npm run installer` does not start refusing; MSGR-16.14-DESKTOP owns release certification and
// consumes this decision (contracts/msgr-16-16-desktop.yaml): scripts/release-check.mjs --aggregate reads the SAME retained report and applies the same
// performanceReleaseDecision() with the same EMPTY production approvals, so a release cannot be publishable while this check refuses.
import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { digestDir } from '../test/evidence-dir.mjs';
import { performanceReleaseDecision, parsePerformanceReport, thresholdApprovals } from '../dist/main/performance-policy.js';
import { reportDigest, reportFile, retainedDir } from '../test/fixtures/perf/report-evidence.mjs';

/** Runs the check; returns { code, lines } (the caller prints), so a test can drive it without a process. */
export async function check(argv, { approvals = thresholdApprovals() } = {}) {
  if (argv.length > 1) return { code: 2, lines: ['perf-release-check: usage: perf-release-check [report.json]'] };
  const digest = await reportDigest();
  let text;
  try { text = await readFile(argv[0] ?? new URL(reportFile, digestDir(retainedDir, digest)), 'utf8'); } catch { return { code: 2, lines: ['perf-release-check: no performance report to read (run `npm run perf:report`)'] }; }
  try { parsePerformanceReport(text); } catch { return { code: 2, lines: ['perf-release-check: the performance report is malformed (malformed-report); nothing was judged'] }; }
  const decision = performanceReleaseDecision(text, approvals, digest);
  if (decision.allow) return { code: 0, lines: ['perf-release-check: the performance policy allows this release'] };
  return { code: 1, lines: [`perf-release-check: REFUSED (owner ${decision.owner})`, `reasons: ${decision.reasons.join(', ')}`, `outstanding: ${decision.outstanding.length}`,
    ...decision.outstanding.map((item) => `  - ${item}`)] };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const { code, lines } = await check(process.argv.slice(2));
  (code === 2 ? process.stderr : process.stdout).write(`${lines.join('\n')}\n`);
  process.exitCode = code;
}
