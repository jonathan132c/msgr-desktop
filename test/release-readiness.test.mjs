// MSGR-16.14-DESKTOP AC3: the release-readiness manifest (dist/main/release-readiness.js) retains EVERY attended obligation with the MSGR operator as owner,
// the exact produce / verify commands, the host requirement and the credential identifier NAMES, all `incomplete`. The expected row set is derived here, from
// the other modules' own exports (the installer's targets and signing identifiers, the protection policy's targets, the performance policy's targets and
// conflict), so a dropped row, a changed owner or a `passed` status goes red. Nothing here claims an attended check ran.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { importDist, importScript, subjectPath } from './fixtures/release/subject.mjs';
import { fixtureRelease, performanceReportMet } from './fixtures/release/make-evidence.mjs';

const { releaseObligations, obligations, parseReadiness, readinessSchema, operatorOwner, installerTargetIds, signingIdentifiers, obligationKinds } = await importDist('release-readiness.js');
const { releaseDecision } = await importDist('release-gate.js');
const { installerTargets, signingEnv } = await importScript('installer.mjs');
const { baselineMatrix, targetIds: protectionTargets } = await importDist('protection-capability.js');
const { performanceTargets, specConflict, hostIds } = await importDist('performance-policy.js');

const rows = releaseObligations();
const variants = (target) => (target.startsWith('win32-') ? ['@windows-10', '@windows-11'] : target.startsWith('linux-') ? ['@debian', '@ubuntu'] : ['']);
/** The ids the manifest must hold, derived from the other modules' exports and the ticket's task text; compared as a set. */
function expectedIds() {
  const ids = [];
  for (const target of Object.keys(installerTargets)) {
    ids.push(`${target}:sign`);
    if (target.startsWith('darwin-')) ids.push(`${target}:notarize`);
    for (const variant of variants(target)) for (const kind of ['clean-install', 'update', 'uninstall']) ids.push(`${target}:${kind}${variant}`);
    ids.push(`${target}:native-crypto-storage-load`, `${target}:updater-trust-feed`);
  }
  const baseline = baselineMatrix({ app: '0', electron: '0' }, { id: 'x', schema: 'x', sourceDigest: '0'.repeat(64) });
  for (const target of baseline.targets) for (const row of target.rows) if (row.reason !== 'not-applicable') ids.push(`${target.id}:${row.capability}`);
  ids.push('accessibility:aggregate', ...performanceTargets.map((t) => `performance:${t.id}`), 'performance:memory-conflict');
  return ids;
}
const missing = (list) => expectedIds().filter((id) => !list.some((row) => row.id === id));
const extra = (list) => list.filter((row) => !expectedIds().includes(row.id)).map((row) => row.id);

test('the manifest holds exactly the installer, protection, accessibility, performance and memory-decision obligations', () => {
  assert.equal(readinessSchema, 'msgr-release-readiness/1');
  assert.deepEqual([missing(rows), extra(rows)], [[], []]);
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length, 'ids are unique');
  assert.deepEqual([...installerTargetIds], Object.keys(installerTargets), 'the manifest covers the installer\'s five targets');
  assert.deepEqual(Object.fromEntries(Object.entries(signingIdentifiers).map(([os, names]) => [os, [...names]])), Object.fromEntries(Object.entries(signingEnv).map(([os, shapes]) => [os, Object.keys(shapes)])),
    'the credential identifier NAMES are the installer\'s signingEnv keys');
  for (const target of protectionTargets) assert.ok(rows.some((row) => row.id.startsWith(`${target}:`)), `a protection row for ${target}`);
  assert.ok(['windows-10', 'windows-11'].every((id) => protectionTargets.includes(id)), 'Windows 10 and 11 are separate protection targets');
  assert.ok(rows.some((row) => row.id === 'win32-x64:clean-install@windows-10') && rows.some((row) => row.id === 'win32-arm64:uninstall@windows-11'), 'and separate install rows');
  assert.ok(rows.some((row) => row.id === 'linux-x64:update@debian') && rows.some((row) => row.id === 'linux-x64:update@ubuntu'));
  assert.deepEqual(new Set(rows.map((row) => row.kind)), new Set(obligationKinds));
  assert.deepEqual(rows.filter((row) => row.kind === 'performance').map((row) => row.target), performanceTargets.map((t) => t.id));
  assert.equal(obligations(), obligations(), 'the built manifest is cached');
});

test('every row names the MSGR operator, exact commands, a host, credential identifier names and stays incomplete', () => {
  for (const row of rows) {
    assert.equal(row.owner, 'MSGR operator'); assert.equal(operatorOwner, 'MSGR operator'); assert.equal(row.status, 'incomplete', row.id);
    assert.equal(row.certifiedBy, 'MSGR-16.14-DESKTOP', row.id);
    for (const field of ['produce', 'verify', 'host', 'consumer', 'target']) assert.ok(typeof row[field] === 'string' && row[field].length > 0, `${row.id} ${field}`);
    assert.ok(row.credentials.every((name) => /^MSGR_[A-Z0-9_]+$/.test(name)), `${row.id}: credential NAMES only`);
    assert.ok(Object.isFrozen(row) && Object.isFrozen(row.credentials), `${row.id} deep-frozen`);
  }
  for (const row of rows.filter((r) => ['sign', 'notarize', 'clean-install', 'update', 'uninstall', 'native-crypto-storage-load', 'updater-trust-feed'].includes(r.kind))) {
    const os = row.target.split('-')[0];
    assert.deepEqual(row.credentials, Object.keys(signingEnv[os]), row.id);
    assert.match(row.host, /native|host/, row.id);
  }
  const sign = rows.find((row) => row.id === 'darwin-arm64:sign');
  assert.match(sign.produce, /^MSGR_RELEASE_CONFIG=<[^>]+> npm run installer -- darwin-arm64$/);
  assert.match(sign.verify, /^codesign --verify --deep --strict --verbose=2 .* && spctl --assess --type execute/);
  assert.match(rows.find((row) => row.id === 'darwin-x64:notarize').verify, /^xcrun stapler validate out\/installer\/messenger-desktop-<version>-darwin-x64\.dmg$/);
  assert.match(rows.find((row) => row.id === 'win32-x64:sign').verify, /signtool verify \/pa \/all \/v/);
  assert.match(rows.find((row) => row.id === 'linux-x64:sign').verify, /^dpkg-sig --verify /);
  assert.ok(!rows.some((row) => row.id.startsWith('win32') && row.kind === 'notarize') && !rows.some((row) => row.id.startsWith('linux') && row.kind === 'notarize'), 'notarization is macOS only');
  assert.ok(rows.filter((row) => row.kind === 'update').every((row) => /release-check\.mjs --target/.test(row.verify)), 'the update rows end in the release-check command');
  assert.ok(rows.filter((row) => row.kind === 'protection').every((row) => /^npm run (protection|auth):native-evidence$/.test(row.produce) && /npm run protection:report/.test(row.verify)));
  const consumers = new Set(rows.filter((row) => row.kind === 'protection').flatMap((row) => row.consumer.split(', ')));
  for (const ticket of ['MSGR-12.2-DESKTOP', 'MSGR-16.2-DESKTOP', 'MSGR-16.3-DESKTOP', 'MSGR-14.14-DESKTOP', 'MSGR-15.12-DESKTOP']) assert.ok(consumers.has(ticket), ticket);
});

test('the memory conflict row quotes the specification verbatim and names the approval shape; performance rows name every required host', () => {
  const memory = rows.find((row) => row.id === 'performance:memory-conflict');
  for (const quote of specConflict.where.map((w) => w.quote)) assert.ok(memory.detail.includes(quote), quote);
  assert.ok(memory.detail.includes(specConflict.unit));
  assert.match(memory.produce, /unit \(MB \| MiB\) and its classification \(hard-limit \| proposal\)/);
  for (const row of rows.filter((r) => r.kind === 'performance')) for (const host of hostIds) assert.ok(row.host.includes(host), `${row.id} ${host}`);
  assert.match(rows.find((row) => row.id === 'accessibility:aggregate').host, /VoiceOver.*Narrator.*Orca/);
});

test('a readiness manifest that drops a row, claims `passed`, or changes owner or shape is refused', () => {
  assert.equal(parseReadiness(JSON.stringify(rows)).length, rows.length, 'the real manifest round-trips');
  const bad = (mutate) => assert.throws(() => parseReadiness(mutate(JSON.parse(JSON.stringify(rows)))), /release readiness refused/);
  bad((list) => { list[0].status = 'passed'; return list; });
  bad((list) => { list[3].status = 'verified'; return list; });
  bad((list) => { list[0].owner = 'CI'; return list; });
  bad((list) => { delete list[0].verify; return list; });
  bad((list) => { list[0].extra = true; return list; });
  bad((list) => { list[1].id = list[0].id; return list; });
  bad((list) => { list[0].kind = 'attested'; return list; });
  bad((list) => { list[0].credentials = ['a password value']; return list; });
  bad((list) => { list[0].produce = ''; return list; });
  bad(() => []); bad(() => ({}));
  assert.throws(() => parseReadiness('not json'), /release readiness refused/);
  // The comparator the first test relies on goes red on a mutant.
  assert.deepEqual(missing(rows.slice(1)), [rows[0].id], 'a dropped row is named');
  assert.deepEqual(extra([...rows, { ...rows[0], id: 'invented:row' }]), ['invented:row']);
});

test('the release decision lists every protection row as uncertified and every performance approval as outstanding while no record or approval exists', () => {
  const verdict = releaseDecision(fixtureRelease({ mode: 'production', records: undefined, approvals: undefined }));
  assert.equal(verdict.allow, false);
  for (const row of rows.filter((r) => r.kind === 'protection')) assert.ok(verdict.outstanding.includes(`uncertified:certification:${row.id}`), row.id);
  for (const t of performanceTargets) assert.ok(verdict.outstanding.includes(`threshold-unapproved:performance:threshold:${t.id}`), t.id);
  assert.ok(verdict.outstanding.includes('conflict-unresolved:performance:conflict:memory'));
  const withoutEvidence = releaseDecision({ mode: 'production', scope: 'release', policy: null, rederived: { commit: null, version: null, buildDigest: null, release: { state: 'unconfigured', reason: 'missing' }, releaseConfigSha256: null },
    targets: [], perfReport: performanceReportMet(), perfDigest: 'a'.repeat(64) });
  assert.ok(rows.every((row) => withoutEvidence.outstanding.includes(`evidence-incomplete:attended:${row.id}`)), 'no attended row is recorded: each is outstanding, none passed');
  assert.ok(withoutEvidence.reasons.includes('policy-unconfigured'));
});

test('docs name every obligation: the manual-tests section lists the commands and marks nothing passed', async () => {
  const manual = await readFile(subjectPath('docs/manual-tests.md'), 'utf8');
  const start = manual.indexOf('## MSGR-16.14');
  assert.ok(start >= 0, 'docs/manual-tests.md has a MSGR-16.14 section');
  const section = manual.slice(start, manual.indexOf('\n## ', start + 10) < 0 ? undefined : manual.indexOf('\n## ', start + 10));
  assert.match(section, /PENDING/); assert.match(section, /MSGR operator/);
  assert.doesNotMatch(section, /\bPASSED\b|\bpassed on\b/i);
  for (const kind of ['sign', 'notarize', 'clean-install', 'update', 'uninstall', 'native-crypto-storage-load', 'updater-trust-feed']) assert.ok(section.includes(`\`${kind}\``), kind);
  for (const target of Object.keys(installerTargets)) assert.ok(section.includes(target), target);
  assert.ok(section.includes('npm run release:check') && section.includes('npm run installer'));
  const record = await readFile(subjectPath('docs/evidence/release-readiness-msgr-16.14-desktop.md'), 'utf8');
  for (const quote of specConflict.where.map((w) => w.quote)) assert.ok(record.includes(quote), quote);
  assert.match(record, /MB \| MiB/); assert.match(record, /hard-limit \| proposal/);
});
