// MSGR-16.14-DESKTOP AC1 / AC2: scripts/release-check.mjs, the executable release-check command. Its production ports re-derive every fact from the real tree
// (git HEAD, package.json, dist/, dist/release-config.json, the installed libsignal prebuild, the artifact bytes) and are exercised here through the REAL CLI in
// this unconfigured checkout: no signing identity, no release configuration, no certification record, no approval. A fixture port set proves the command's
// plumbing and is judged `fixture` mode: reported SIMULATED, never exit 0. There is no flag or environment variable that injects ports, records, approvals or a mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { artifactBytes, artifactFile, commit, evidenceObject, issuer, manifestFor, nativeModule, performanceReportMet, policyBytes, rederived, rogue, sha256, signEvidence, targetInput, targets,
  version } from './fixtures/release/make-evidence.mjs';
import { checkout, importScript, subjectPath } from './fixtures/release/subject.mjs';

const { releaseCheck, systemCheckPorts, verifySteps } = await importScript('release-check.mjs');
const { nativeModuleFacts, distDigest, installerTargets } = await importScript('installer.mjs');
const host = `${process.platform}-${process.arch}`;

/** Fixture ports over a virtual file map: they only ever read what the test put there. */
function fixturePorts(files = new Map(), over = {}) {
  const calls = [];
  const spy = (name, fn) => async (...args) => { calls.push(name); return fn(...args); };
  const ports = { commit: spy('commit', async () => commit), version: spy('version', async () => version), buildDigest: spy('buildDigest', async () => rederived().buildDigest),
    release: spy('release', async () => ({ release: rederived().release, sha256: rederived().releaseConfigSha256 })), policy: spy('policy', async () => policyBytes()),
    signingMissing: spy('signingMissing', async () => []), listDir: spy('listDir', async (dir) => [...files.keys()].filter((p) => dirname(p) === dir).map((p) => basename(p)).sort()),
    readBytes: spy('readBytes', async (path) => files.get(path) ?? null),
    artifact: spy('artifact', async (path) => (files.has(path) ? { file: basename(path), size: files.get(path).length, sha256: sha256(files.get(path)) } : null)),
    nativeModule: spy('nativeModule', async (target) => nativeModule(target)), verify: spy('verify', async () => 'verified'),
    tag: spy('tag', async () => `v${version}`), tagCommit: spy('tagCommit', async (tag) => (tag === `v${version}` ? commit : null)),
    performance: spy('performance', async () => ({ report: JSON.stringify(performanceReportMet()), digest: 'a'.repeat(64) })), ...over };
  return { ports, calls };
}
function virtualRelease(root = '/virtual') {
  const files = new Map();
  targets.forEach((target, i) => {
    const dir = join(root, target), input = targetInput(target, {}, i === 0);
    files.set(join(dir, artifactFile(target)), artifactBytes(target)); files.set(join(dir, `${target}-evidence.signed.json`), input.evidence);
    files.set(join(dir, `${target}-update-manifest.json`), manifestFor(target));
  });
  return files;
}

test('usage: every malformed or unknown argument is exit 2 and consults no port (no flag injects ports, records, approvals or a mode)', async () => {
  const bad = [[], ['--target', 'nope', '--artifact', 'x'], ['--target', 'linux-x64'], ['--aggregate'], ['--aggregate', '--artifacts', 'd', '--target', 'linux-x64'], ['--artifacts', 'd'],
    ['--target', 'linux-x64', '--artifact', 'a', '--artifact', 'b'], ['--target', 'linux-x64', '--artifact', '--evidence'], ['--records', 'x'], ['--approvals', 'x'], ['--mode', 'production'],
    ['--fixture'], ['--simulate'], ['--ports', 'x'], ['--policy', 'x'], ['--aggregate', '--artifacts', 'd', '--records', 'all'], ['linux-x64']];
  for (const argv of bad) {
    const { ports, calls } = fixturePorts();
    const result = await releaseCheck(argv, ports);
    assert.equal(result.code, 2, argv.join(' '));
    assert.match(result.lines[0], /^release-check: usage: /);
    assert.deepEqual(calls, [], `${argv.join(' ')} consulted a port`);
  }
});

test('a fixture port set is judged in fixture mode: even a fully valid target or release reports SIMULATED and never exits 0', async () => {
  const files = virtualRelease();
  const dir = join('/virtual', 'linux-x64');
  const single = await releaseCheck(['--target', 'linux-x64', '--artifact', join(dir, artifactFile('linux-x64')), '--evidence', join(dir, 'linux-x64-evidence.signed.json'),
    '--manifest', join(dir, 'linux-x64-update-manifest.json')], fixturePorts(files).ports);
  assert.deepEqual([single.code, single.verdict.status, single.verdict.reasons], [1, 'simulated', ['evidence-simulated']]);
  assert.match(single.lines[0], /^release-check: SIMULATED \(simulated: never a release\) \(owner MSGR operator\)$/);
  assert.ok(!single.lines.some((line) => line.startsWith('sha256 ')), 'no digest is announced for a simulated run');
  const whole = await releaseCheck(['--aggregate', '--artifacts', '/virtual'], fixturePorts(files).ports);
  assert.deepEqual([whole.code, whole.verdict.status, whole.verdict.allow], [1, 'simulated', false]);
  assert.ok(whole.verdict.reasons.includes('uncertified') && whole.verdict.reasons.includes('threshold-unapproved'), 'and the production certification stays empty even here');
});

test('only systemCheckPorts itself is production: a copy of it is judged fixture mode', async () => {
  const result = await releaseCheck(['--target', 'linux-x64', '--artifact', join(tmpdir(), 'no-such-installer.deb')], { ...systemCheckPorts });
  assert.equal(result.verdict.status, 'simulated'); assert.equal(result.code, 1);
  assert.ok(!/^release-check: (INCOMPLETE|REFUSED|AUTHENTIC|PUBLISHABLE)/.test(result.lines[0]));
});

test('the command has no injection channel in its source: two environment variables (the policy file, the release tag), no records / approvals / mode input', async () => {
  const source = await readFile(subjectPath('scripts/release-check.mjs'), 'utf8');
  assert.deepEqual([...new Set([...source.matchAll(/process\.env\.([A-Za-z0-9_]+)/g)].map((m) => m[1]))], ['MSGR_RELEASE_POLICY', 'MSGR_RELEASE_TAG']);
  assert.ok(!/certifiedRecords|thresholdApprovals|records:|approvals:|mode: ['"]production['"]/.test(source.replace(/\/\/.*$/gm, '')), 'the production caller passes neither records nor approvals');
  assert.match(source, /const production = ports === systemCheckPorts;/);
  assert.match(source, /const known = new Set\(\['--target', '--artifact', '--evidence', '--manifest', '--artifacts'\]\)/);
});

/** Runs the REAL CLI of the subject tree; the environment is stripped of every MSGR_ variable first. */
function cli(args, env = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('MSGR_') || name === 'MSGR_RELEASE_SUBJECT'));
  return new Promise((resolve) => {
    execFile(process.execPath, [subjectPath('scripts/release-check.mjs'), ...args], { cwd: checkout, env: { ...base, ...env }, timeout: 120000, maxBuffer: 8 << 20 },
      (error, stdout, stderr) => resolve({ code: error ? (Number.isInteger(error.code) ? error.code : -1) : 0, stdout, stderr }));
  });
}
async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-release-check-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const artifact = join(dir, artifactFile('linux-x64'));
  await writeFile(artifact, artifactBytes('linux-x64'));
  return { dir, artifact, policy: async (bytes = policyBytes()) => { const path = join(dir, 'policy.json'); await writeFile(path, bytes); return path; },
    put: async (name, bytes) => { const path = join(dir, name); await writeFile(path, bytes); return path; } };
}

test('production CLI: usage errors are exit 2 on stderr', async () => {
  const none = await cli([]);
  assert.equal(none.code, 2); assert.match(none.stderr, /release-check: usage: /); assert.equal(none.stdout, '');
  assert.equal((await cli(['--records', 'all'])).code, 2);
});

test('production CLI: with no release policy configured nothing can be authenticated (incomplete, exit 3), however valid the evidence looks', async (t) => {
  const s = await scratch(t);
  const evidence = await s.put('linux-x64-evidence.signed.json', targetInput('linux-x64').evidence);
  const result = await cli(['--target', 'linux-x64', '--artifact', s.artifact, '--evidence', evidence]);
  assert.equal(result.code, 3, result.stdout + result.stderr);
  assert.match(result.stdout, /^release-check: INCOMPLETE \(owner MSGR operator\)\nreasons: policy-unconfigured\n/);
});

test('production CLI: a configured policy and no evidence file is incomplete / evidence-missing; an unreadable policy is refused as malformed', async (t) => {
  const s = await scratch(t);
  const missing = await cli(['--target', 'linux-x64', '--artifact', s.artifact], { MSGR_RELEASE_POLICY: await s.policy() });
  assert.equal(missing.code, 3, missing.stdout); assert.match(missing.stdout, /reasons: evidence-missing\n/);
  const unreadable = await cli(['--target', 'linux-x64', '--artifact', s.artifact], { MSGR_RELEASE_POLICY: join(s.dir, 'no-such-policy.json') });
  assert.equal(unreadable.code, 1, unreadable.stdout); assert.match(unreadable.stdout, /reasons: malformed\n/);
  const empty = await cli(['--target', 'linux-x64', '--artifact', s.artifact], { MSGR_RELEASE_POLICY: await s.policy(Buffer.alloc(0)) });
  assert.equal(empty.code, 1); assert.match(empty.stdout, /reasons: malformed\n/);
});

test('production gate: an untrusted issuer, self-supplied trust root, handwritten flag and tampered evidence are each refused (exit 1) by the real command', async (t) => {
  const s = await scratch(t);
  const policy = await s.policy();
  const run = async (name, envelope) => cli(['--target', 'linux-x64', '--artifact', s.artifact, '--evidence', await s.put(`${name}.json`, envelope)], { MSGR_RELEASE_POLICY: policy });
  const untrusted = await run('untrusted', signEvidence(evidenceObject('linux-x64'), { id: 'rogue-issuer', key: rogue.privateKey }));
  assert.equal(untrusted.code, 1, untrusted.stdout); assert.match(untrusted.stdout, /reasons: untrusted-issuer\n/);
  const selfTrust = await run('self-trust', signEvidence({ ...evidenceObject('linux-x64'), trustRoot: rogue.trustRoot }));
  assert.equal(selfTrust.code, 1); assert.match(selfTrust.stdout, /reasons: self-authorizing\n/);
  const approved = await run('approved', signEvidence({ ...evidenceObject('linux-x64'), approved: true }));
  assert.equal(approved.code, 1); assert.match(approved.stdout, /reasons: self-authorizing\n/);
  const forged = await run('forged', signEvidence(evidenceObject('linux-x64'), { id: 'release-issuer', key: rogue.privateKey }));
  assert.equal(forged.code, 1); assert.match(forged.stdout, /reasons: evidence-tampered\n/);
  assert.ok(issuer.trustRoot.length > 0);
});

test('production gate: well-formed trusted evidence of ANOTHER commit and version is refused against the re-derived tree, and an environment value is never echoed', async (t) => {
  const s = await scratch(t);
  const evidence = await s.put('good.json', targetInput('linux-x64').evidence);
  const secret = 'correct horse battery staple, the release passphrase';
  const result = await cli(['--target', 'linux-x64', '--artifact', s.artifact, '--evidence', evidence], { MSGR_RELEASE_POLICY: await s.policy(), MSGR_DEB_SIGN_KEYID: secret, MSGR_DEB_MAINTAINER: secret });
  assert.equal(result.code, 1, result.stdout);
  const reasons = /^reasons: (.*)$/m.exec(result.stdout)[1].split(', ');
  for (const reason of ['stale-source', 'wrong-version', 'signing-identity-absent']) assert.ok(reasons.includes(reason), `${reason} in ${reasons}`);
  assert.ok(!reasons.includes('wrong-digest'), 'the artifact bytes on disk are the ones the evidence names');
  assert.ok(!result.stdout.includes(secret) && !result.stderr.includes(secret), 'only names, never values');
  assert.ok(!result.stdout.includes('sha256 '), 'no digest is announced for a refused run');
});

test('production gate: re-derived artifact bytes decide wrong-digest, whatever the evidence says', async (t) => {
  const s = await scratch(t);
  await writeFile(s.artifact, 'a different installer than the evidence names');
  const evidence = await s.put('good.json', targetInput('linux-x64').evidence);
  const result = await cli(['--target', 'linux-x64', '--artifact', s.artifact, '--evidence', evidence], { MSGR_RELEASE_POLICY: await s.policy() });
  assert.equal(result.code, 1); assert.match(/^reasons: (.*)$/m.exec(result.stdout)[1], /wrong-digest/);
});

test('production gate: the whole release in this tree is refused (exit 1): no policy, no certification record, no approval, nothing attended; it can never exit 0 here', async (t) => {
  const s = await scratch(t);
  const result = await cli(['--aggregate', '--artifacts', s.dir]);
  assert.equal(result.code, 1, result.stdout);
  assert.match(result.stdout, /^release-check: REFUSED \(owner MSGR operator\)\n/);
  const reasons = /^reasons: (.*)$/m.exec(result.stdout)[1].split(', ');
  for (const reason of ['policy-unconfigured', 'evidence-incomplete', 'uncertified']) assert.ok(reasons.includes(reason), `${reason} in ${reasons}`);
  assert.match(result.stdout, /outstanding: \d{3,}\n/);
  assert.match(result.stdout, / {2}\.\.\. \d+ more\n/, 'the listing is bounded');
  const configured = await cli(['--aggregate', '--artifacts', s.dir], { MSGR_RELEASE_POLICY: await s.policy() });
  assert.notEqual(configured.code, 0, 'a configured policy alone releases nothing');
  assert.ok(/reasons: .*uncertified/.test(configured.stdout) && /evidence-missing/.test(configured.stdout));
});

test('the production ports re-derive facts from the tree and the bytes', async (t) => {
  const s = await scratch(t);
  const facts = await systemCheckPorts.artifact(s.artifact);
  assert.deepEqual(facts, { file: artifactFile('linux-x64'), size: artifactBytes('linux-x64').length, sha256: sha256(artifactBytes('linux-x64')) });
  assert.equal(await systemCheckPorts.artifact(join(s.dir, 'missing.deb')), null);
  assert.equal(await systemCheckPorts.artifact(s.dir), null, 'a directory is no artifact');
  await writeFile(join(s.dir, 'empty.deb'), '');
  assert.equal(await systemCheckPorts.artifact(join(s.dir, 'empty.deb')), null);
  assert.equal(await systemCheckPorts.readBytes(join(s.dir, 'empty.deb')), null, 'an empty evidence file is missing evidence');
  await writeFile(join(s.dir, 'huge.json'), Buffer.alloc((1 << 20) + 1));
  assert.equal(await systemCheckPorts.readBytes(join(s.dir, 'huge.json')), null);
  assert.equal((await systemCheckPorts.version()), JSON.parse(await readFile(subjectPath('package.json'), 'utf8')).version);
  assert.match(await systemCheckPorts.commit(), /^[0-9a-f]{40}$/);
  const digest = await systemCheckPorts.buildDigest();
  assert.match(digest, /^[0-9a-f]{64}$/); assert.equal(digest, await distDigest(subjectPath('dist')), 'the same digest the installer records'); assert.equal(digest, await systemCheckPorts.buildDigest());
  assert.deepEqual(await systemCheckPorts.nativeModule('linux-x64'), await nativeModuleFacts('linux-x64', checkout));
  assert.equal((await systemCheckPorts.nativeModule('linux-x64')).package, '@signalapp/libsignal-client');
  assert.equal(await systemCheckPorts.nativeModule('plan9-x64'), null, 'no prebuild, no module');
  const before = process.env.MSGR_DEB_SIGN_KEYID, maintainer = process.env.MSGR_DEB_MAINTAINER;
  t.after(() => { for (const [name, value] of [['MSGR_DEB_SIGN_KEYID', before], ['MSGR_DEB_MAINTAINER', maintainer]]) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } });
  process.env.MSGR_DEB_SIGN_KEYID = '0123456789ABCDEF'; process.env.MSGR_DEB_MAINTAINER = 'not a maintainer';
  assert.deepEqual(systemCheckPorts.signingMissing('linux-x64'), ['MSGR_DEB_MAINTAINER']);
  delete process.env.MSGR_DEB_SIGN_KEYID;
  assert.deepEqual(systemCheckPorts.signingMissing('linux-x64'), ['MSGR_DEB_SIGN_KEYID', 'MSGR_DEB_MAINTAINER']);
  assert.ok(systemCheckPorts.signingMissing('darwin-arm64').every((name) => ['MSGR_MAC_SIGN_IDENTITY', 'MSGR_MAC_NOTARY_PROFILE', 'MSGR_APP_ID'].includes(name)), 'each OS names only its own identifiers');
});

test('native verification runs only on its own host with the OS tools over the distributed artifact; a foreign host or a missing tool is never verified', async () => {
  const foreign = Object.keys(installerTargets).find((target) => target !== host);
  assert.equal(await systemCheckPorts.verify(foreign, '/nonexistent/artifact'), 'unavailable');
  assert.deepEqual(verifySteps('darwin-arm64', 'A.dmg').map((s) => s.slice(0, 2).join(' ')), ['codesign --verify', 'xcrun stapler', 'spctl --assess']);
  assert.deepEqual(verifySteps('win32-x64', 'A.exe'), [['signtool', 'verify', '/pa', '/all', '/v', 'A.exe']]);
  assert.deepEqual(verifySteps('linux-x64', 'A.deb'), [['dpkg-sig', '--verify', 'A.deb']]);
  for (const target of Object.keys(installerTargets)) assert.ok(verifySteps(target, 'A').every((step) => step.at(-1) === 'A'), `${target}: every tool reads the artifact itself`);
  const performance = await systemCheckPorts.performance();
  assert.match(performance.digest, /^[0-9a-f]{64}$/);
});

test('the whole-release check reads the release tag and resolves it; a tag of another version or commit, or none, is tag-mismatch; one target never reads it', async () => {
  const files = virtualRelease();
  const good = fixturePorts(files);
  const whole = await releaseCheck(['--aggregate', '--artifacts', '/virtual'], good.ports);
  assert.ok(good.calls.includes('tag') && good.calls.includes('tagCommit'));
  assert.ok(!whole.verdict.reasons.includes('tag-mismatch'), 'v<version> at the checked commit');
  for (const over of [{ tag: async () => 'v9.9.9' }, { tag: async () => null }, { tagCommit: async () => 'ef56'.repeat(10) }]) {
    const result = await releaseCheck(['--aggregate', '--artifacts', '/virtual'], fixturePorts(files, over).ports);
    assert.ok(result.verdict.outstanding.includes('tag-mismatch:release-tag'), JSON.stringify(result.verdict.reasons));
  }
  const dir = join('/virtual', 'linux-x64'), single = fixturePorts(files);
  await releaseCheck(['--target', 'linux-x64', '--artifact', join(dir, artifactFile('linux-x64'))], single.ports);
  assert.ok(!single.calls.includes('tag') && !single.calls.includes('tagCommit'));
});

test('production CLI: the whole release with no MSGR_RELEASE_TAG, or a tag that is not a tag of HEAD, is refused as tag-mismatch; an unsafe tag never reaches git', async (t) => {
  const s = await scratch(t);
  for (const env of [{}, { MSGR_RELEASE_TAG: '' }, { MSGR_RELEASE_TAG: 'v0.0.0-no-such-release-tag' }]) {
    const result = await cli(['--aggregate', '--artifacts', s.dir], env);
    assert.equal(result.code, 1, result.stdout);
    assert.ok(/^reasons: (.*)$/m.exec(result.stdout)[1].split(', ').includes('tag-mismatch'), JSON.stringify(env));
  }
  assert.equal(await systemCheckPorts.tagCommit('v0.0.0-no-such-release-tag'), null);
  for (const unsafe of ['--output=x', 'HEAD', 'main', 'v1.0.0^{tree}', 'v1.0.0 ', '']) assert.equal(await systemCheckPorts.tagCommit(unsafe), null, unsafe);
});

test('the aggregate listing finds exactly one artifact per target directory; two candidates are refused as incomplete', async () => {
  const files = virtualRelease();
  files.set(join('/virtual', 'linux-x64', 'messenger-desktop-9.9.9-linux-x64.deb'), Buffer.from('another'));
  const { ports } = fixturePorts(files);
  const result = await releaseCheck(['--aggregate', '--artifacts', '/virtual'], ports);
  assert.ok(result.verdict.outstanding.includes('evidence-incomplete:artifact:linux-x64'), 'an ambiguous directory has no artifact to re-derive');
});
