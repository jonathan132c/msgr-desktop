// MSGR-16.16-DESKTOP aggregate report producer (node only; `npm run perf:report`). Reads ONLY the current-digest artifacts of MSGR-13.3 (search),
// MSGR-13.10 (transcript), MSGR-14.1 (messages) and this ticket's startup and memory benches, and writes the versioned performance report
// (performance-report.json) and its engineering rendering (performance-report.md) to test/fixtures/perf/retained/<digest16>/. It has no
// `npm run build` prefix, like protection:report: scripts/source-evidence.mjs heal() builds once before every producer (a hand run builds first).
// The report's top level carries no `status`, `result` or exit `code` (an `incomplete` outcome is per target and per host, not a failed run:
// test/evidence-dir.mjs reportFailed() would otherwise mark the set stale forever). Importable by the tests: it writes only as a main script.
import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { makeDigestDir, writeEvidence } from '../../evidence-dir.mjs';
import { buildReport, loadArtifacts, markdown, markdownFile, reportDigest, reportFile, repoRoot, retainedDir } from './report-evidence.mjs';

/** The report for the CURRENT sources, from the retained artifacts. */
export async function currentReport() {
  const digest = await reportDigest(), { digests, artifacts } = await loadArtifacts();
  const pkg = JSON.parse(await readFile(new URL('package.json', repoRoot), 'utf8'));
  return { digest, report: buildReport({ digest, digests, artifacts, electron: pkg.devDependencies.electron }) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const { digest, report } = await currentReport(), dir = await makeDigestDir(retainedDir, digest);
  await writeEvidence(new URL(reportFile, dir), `${JSON.stringify(report, null, 2)}\n`);
  await writeEvidence(new URL(markdownFile, dir), markdown(report));
  const measured = report.outcomes.filter((o) => o.outcome !== 'incomplete').length;
  process.stdout.write(`performance report written (${measured} of ${report.outcomes.length} target/host outcomes measured; release blocked: ${report.release.outstanding.length} outstanding)\n`);
}
