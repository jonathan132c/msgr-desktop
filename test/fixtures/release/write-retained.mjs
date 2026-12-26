// MSGR-16.14-DESKTOP retained negative-path evidence (node only; `npm run release:evidence`). It runs the REAL command, `node scripts/release-check.mjs`, in THIS
// unconfigured tree (no signing identity, no release configuration, no release policy unless a case supplies a fixture file, no certification record and no
// threshold approval) over controlled inputs, and retains each refusal's exit code, status and closed reasons: publication is refused until every certification and
// decision is complete. One case runs the command's plumbing over fixture ports and shows it can only report SIMULATED. Nothing here claims an attended check ran, and
// no value of the environment, no path and no key is retained. The readiness manifest is retained beside it. The top level carries no `status`, `result` or `code`
// (test/evidence-dir.mjs reportFailed() would mark the set stale forever); it is deterministic for a given set of sources.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestDir, makeDigestDir, writeEvidence } from '../../evidence-dir.mjs';
import { casesFile, casesSchema, digest, readinessFile, retained, root } from './evidence.mjs';
import { artifactBytes, artifactFile, evidenceObject, performanceReportMet, policyBytes, rederived, rogue, sha256, signEvidence, targetInput, targets } from './make-evidence.mjs';
import { importDist, importScript } from './subject.mjs';

const repo = fileURLToPath(root);
const stripped = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('MSGR_')));

function cli(args, env) {
  return new Promise((resolve) => {
    execFile(process.execPath, [join(repo, 'scripts/release-check.mjs'), ...args], { cwd: repo, env: { ...stripped(), ...env }, timeout: 120000, maxBuffer: 8 << 20 },
      (error, stdout, stderr) => resolve({ exit: error ? (Number.isInteger(error.code) ? error.code : -1) : 0, stdout, stderr }));
  });
}
const summary = ({ exit, stdout, stderr }) => {
  const first = /^release-check: ([A-Z]+)/m.exec(stdout), reasons = /^reasons: (.*)$/m.exec(stdout);
  return { exit, status: first ? first[1].toLowerCase() : null, reasons: reasons && reasons[1] !== 'none' ? reasons[1].split(', ') : [], usage: exit === 2 ? stderr.trim().startsWith('release-check: usage:') : undefined };
};
const present = (summarized, names) => Object.fromEntries(names.map((name) => [name, summarized.reasons.includes(name)]));

/** The cases, each run through the production command (or, for the simulated one, the same function over fixture ports). */
export async function runCases() {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-release-evidence-'));
  try {
    const target = 'linux-x64', artifact = join(dir, artifactFile(target)), policy = join(dir, 'policy.json'), empty = join(dir, 'empty');
    await writeFile(artifact, artifactBytes(target)); await writeFile(policy, policyBytes()); await mkdir(empty);
    const put = async (name, bytes) => { const path = join(dir, name); await writeFile(path, bytes); return path; };
    const withPolicy = { MSGR_RELEASE_POLICY: policy };
    const one = (evidence, env) => cli(['--target', target, '--artifact', artifact, ...(evidence ? ['--evidence', evidence] : [])], env);
    const cases = [];
    const add = (name, command, env, result, extra = {}) => cases.push({ name, command, env, ...summary(result), ...extra });
    const T = `--target ${target} --artifact <artifact>`;
    add('the whole release in this tree, no policy', 'node scripts/release-check.mjs --aggregate --artifacts <empty directory>', [], await cli(['--aggregate', '--artifacts', empty], {}));
    add('the whole release with a configured policy and no evidence', 'node scripts/release-check.mjs --aggregate --artifacts <empty directory>', ['MSGR_RELEASE_POLICY'],
      await cli(['--aggregate', '--artifacts', empty], withPolicy));
    add('one target, no policy configured', `node scripts/release-check.mjs ${T}`, [], await one(null, {}));
    add('one target, policy configured, no evidence file', `node scripts/release-check.mjs ${T}`, ['MSGR_RELEASE_POLICY'], await one(null, withPolicy));
    add('one target, evidence from an issuer the policy does not name', `node scripts/release-check.mjs ${T} --evidence <evidence>`, ['MSGR_RELEASE_POLICY'],
      await one(await put('untrusted.json', signEvidence(evidenceObject(target), { id: 'rogue-issuer', key: rogue.privateKey })), withPolicy));
    add('one target, evidence that carries its own trust root', `node scripts/release-check.mjs ${T} --evidence <evidence>`, ['MSGR_RELEASE_POLICY'],
      await one(await put('self-trust.json', signEvidence({ ...evidenceObject(target), trustRoot: rogue.trustRoot })), withPolicy));
    add('one target, evidence that carries an approved flag', `node scripts/release-check.mjs ${T} --evidence <evidence>`, ['MSGR_RELEASE_POLICY'],
      await one(await put('approved.json', signEvidence({ ...evidenceObject(target), approved: true })), withPolicy));
    add('one target, evidence whose signature is not the trusted issuer\'s', `node scripts/release-check.mjs ${T} --evidence <evidence>`, ['MSGR_RELEASE_POLICY'],
      await one(await put('forged.json', signEvidence(evidenceObject(target), { id: 'release-issuer', key: rogue.privateKey })), withPolicy));
    const stale = summary(await one(await put('stale.json', targetInput(target).evidence), withPolicy));
    // Well-formed, correctly signed evidence of ANOTHER source: refused against the facts the command re-derives from this tree. Host-dependent reasons
    // (the native verification tools) are not retained; only the host-independent ones are asserted present.
    cases.push({ name: 'one target, correctly signed fixture evidence of another commit, version and build', command: `node scripts/release-check.mjs ${T} --evidence <evidence>`,
      env: ['MSGR_RELEASE_POLICY'], exit: stale.exit, status: stale.status, reasons: undefined, present: present(stale, ['stale-source', 'wrong-version', 'signing-identity-absent']) });
    add('usage: a flag that would inject ports, records or approvals', 'node scripts/release-check.mjs --records all', [], await cli(['--records', 'all'], {}));
    // The command's plumbing over fixture ports: judged fixture mode, so SIMULATED and never exit 0, however valid the fixture release is.
    const { releaseCheck } = await importScript('release-check.mjs');
    const files = new Map();
    targets.forEach((t, i) => {
      const input = targetInput(t, {}, i === 0);
      files.set(join('/virtual', t, artifactFile(t)), artifactBytes(t)); files.set(join('/virtual', t, `${t}-evidence.signed.json`), input.evidence);
      files.set(join('/virtual', t, `${t}-update-manifest.json`), input.manifest);
    });
    const facts = rederived();
    const ports = { commit: async () => facts.commit, version: async () => facts.version, buildDigest: async () => facts.buildDigest,
      release: async () => ({ release: facts.release, sha256: facts.releaseConfigSha256 }), policy: async () => policyBytes(), signingMissing: async () => [],
      listDir: async (d) => [...files.keys()].filter((p) => p.startsWith(`${d}/`)).map((p) => p.slice(d.length + 1)).sort(), readBytes: async (p) => files.get(p) ?? null,
      artifact: async (p) => (files.has(p) ? { file: p.split('/').at(-1), size: files.get(p).length, sha256: sha256(files.get(p)) } : null),
      nativeModule: async (t) => targetInput(t).nativeModule, verify: async () => 'verified', tag: async () => `v${facts.version}`, tagCommit: async () => facts.commit, performance: async () => ({ report: JSON.stringify(performanceReportMet()), digest: 'a'.repeat(64) }) };
    const fixture = await releaseCheck(['--aggregate', '--artifacts', '/virtual'], ports);
    cases.push({ name: 'the whole release over a complete FIXTURE (fixture ports: test-only issuer, injected files)', command: 'releaseCheck(--aggregate, fixture ports)', env: [],
      exit: fixture.code, status: fixture.verdict.status, reasons: fixture.verdict.reasons, usage: undefined });
    return cases.map((c) => Object.fromEntries(Object.entries(c).filter(([, value]) => value !== undefined)));
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** The retained evidence document for `cases`: closed words and counts only, never a path, key or environment value. */
export async function casesDocument(cases) {
  const { certifiedRecords } = await importDist('protection-capability.js'), { thresholdApprovals } = await importDist('performance-policy.js');
  const { obligations } = await importDist('release-readiness.js');
  return { schema: casesSchema, ticket: 'MSGR-16.14-DESKTOP', owner: 'MSGR operator',
    production: { certifiedRecords: certifiedRecords().length, thresholdApprovals: thresholdApprovals().length, readinessRows: obligations().length, readinessRowsComplete: 0 },
    publishable: cases.some((c) => c.exit === 0), cases };
}
export async function readinessDocument() {
  const { obligations, readinessSchema, operatorOwner } = await importDist('release-readiness.js');
  return { schema: readinessSchema, owner: operatorOwner, claim: 'no attended check ran; every row is incomplete', rows: obligations() };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const digestHex = await digest(), dir = await makeDigestDir(retained, digestHex);
  const document = await casesDocument(await runCases());
  if (document.publishable || document.cases.some((c) => c.exit === 0)) throw new Error('a refusal case exited 0: the gate allowed something in an unconfigured tree');
  await writeEvidence(new URL(casesFile, dir), `${JSON.stringify(document, null, 2)}\n`);
  await writeEvidence(new URL(readinessFile, dir), `${JSON.stringify(await readinessDocument(), null, 2)}\n`);
  process.stdout.write(`release gate evidence written to ${digestDir(retained, digestHex).href.split('/').slice(-4, -1).join('/')}/ (${document.cases.length} cases, none exit 0; release blocked)\n`);
}
