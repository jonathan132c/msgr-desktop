// MSGR-12.2-DESKTOP report producer (node only; `npm run protection:report`). Builds the versioned capability report for the CURRENT
// sources from the production policy (dist/main/protection-capability.js) over the baseline plus the native observation files the
// Electron probe retained in the same <digest16>/ directory (native-*.json). A host with no native file stays `executed: false`:
// unexecuted is incomplete, never passed. The report's top level carries no status, result or exit code (a per-row `unknown` is
// not a failed run, and test/evidence-dir.mjs reportFailed() would otherwise mark the set stale forever); it is deterministic for
// a given set of native files. Importable by the tests: the producer runs only as a main script.
// MSGR-11.286-DESKTOP nit 2: `protection:report` no longer builds. The gate's setup phase (scripts/source-evidence.mjs heal()) builds once
// before every producer; a hand run needs `npm run build` first (protection-evidence rebuilds this report from the current dist and fails on a stale one).
import { readFile, readdir } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { digestDir, makeDigestDir, writeEvidence } from '../../evidence-dir.mjs';
import { digest, evidencePath, nativeSchema, probeId, retained, root } from './evidence.mjs';

const nativeFile = /^native(?:-auth)?-[a-z0-9]+-[a-z0-9]+\.json$/;
const exact = (value, keys, what) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join() !== [...keys].sort().join()) throw new Error(`${what}: unexpected shape`);
  return value;
};

/** The observations of one native file, shaped for buildCapabilityReport; throws on any off-schema file (never skips it quietly). */
export function observationsOf(file, name, digestHex) {
  exact(file, ['schema', 'host', 'observations'], name);
  if (file.schema !== nativeSchema) throw new Error(`${name}: not a ${nativeSchema} file`);
  if (file.host?.probe?.sourceDigest !== digestHex) throw new Error(`${name}: recorded for other sources`);
  return file.observations.map((o) => ({ ...exact(o, ['capability', 'result', 'source', 'executed', 'apiPresent', 'reason'], `${name} observation`), host: file.host, evidence: evidencePath(digestHex, name) }));
}

/** The report for `digestHex` over the native files in `dir` (a URL ending in /). */
export async function reportFor(dir, digestHex) {
  const { baselineMatrix, buildCapabilityReport, parseCapabilityReport } = await import('../../../dist/main/protection-capability.js');
  const pkg = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  const names = (await readdir(dir)).filter((name) => nativeFile.test(name)).sort();
  const observations = [];
  for (const name of names) observations.push(...observationsOf(JSON.parse(await readFile(new URL(name, dir), 'utf8')), name, digestHex));
  const baseline = baselineMatrix({ app: pkg.version, electron: pkg.devDependencies.electron }, { id: probeId, schema: nativeSchema, sourceDigest: digestHex });
  return parseCapabilityReport(JSON.stringify(buildCapabilityReport(baseline, observations)));
}

/** A readable rendering: every target with its host requirement, exact commands, documented bypasses and rows. */
export function markdown(report) {
  const out = [`# Capability report (${report.schema})`, '',
    `Build ${report.build.app}, Electron ${report.build.electron}; probe ${report.probe.id} (${report.probe.schema}), sources ${report.probe.sourceDigest.slice(0, 16)}.`, '',
    'A target that was not executed is INCOMPLETE, never passed. Release is blocked until MSGR-16.14-DESKTOP records attended certification.', ''];
  for (const target of report.targets) {
    out.push(`## ${target.id} (${target.executed ? 'executed' : 'not executed'})`, '', `Host requirement: ${target.requirement}`, '', 'Commands:', ...target.commands.map((c) => `- \`${c}\``), '',
      'Documented bypasses:', ...target.documentedBypasses.map((b) => `- ${b}`), '', '| capability | status | result | API present | evidence | reason |', '| --- | --- | --- | --- | --- | --- |',
      ...target.rows.map((r) => `| ${r.capability} | ${r.status} | ${r.result ?? '-'} | ${r.apiPresent ?? '-'} | ${r.evidence ?? '-'} | ${r.reason} |`), '');
  }
  out.push('## Refused observations', '', ...(report.refused.length ? report.refused.map((r) => `- ${r.target} ${r.capability}: ${r.reason}`) : ['- none']), '',
    '## Release', '', `Blocked; certification owner ${report.release.owner}. Outstanding: ${report.release.outstanding.length} target and capability records.`, '');
  return out.join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const digestHex = await digest(), dir = await makeDigestDir(retained, digestHex);
  const report = await reportFor(digestDir(retained, digestHex), digestHex);
  await writeEvidence(new URL('capability-report.json', dir), `${JSON.stringify(report, null, 2)}\n`);
  await writeEvidence(new URL('capability-report.md', dir), markdown(report));
  const executed = report.targets.filter((t) => t.executed).map((t) => t.id);
  process.stdout.write(`capability report written (${executed.length ? `executed: ${executed.join(', ')}` : 'no target executed'}; release blocked)\n`);
}
