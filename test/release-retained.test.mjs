// MSGR-16.14-DESKTOP AC4: the retained negative-path evidence (`npm run release:evidence`, test/fixtures/release/write-retained.mjs) is current for the sources, is the
// REAL command's refusal in this unconfigured tree (nothing exits 0), and equals a fresh run: publication is refused until every certification and decision is complete.
// The gate's setup phase (scripts/source-evidence.mjs) regenerates the set when a digested source changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { digestDir } from './evidence-dir.mjs';
import { casesFile, casesSchema, digest, readinessFile, retained } from './fixtures/release/evidence.mjs';
import { casesDocument, readinessDocument, runCases } from './fixtures/release/write-retained.mjs';
import { importDist } from './fixtures/release/subject.mjs';

const digestHex = await digest(), dir = digestDir(retained, digestHex);
const read = async (name) => JSON.parse(await readFile(new URL(name, dir), 'utf8').catch(() => { throw new Error(`no ${name} for the current sources: re-run \`npm run release:evidence\``); }));

test('the retained set of the current sources exists and holds only plain evidence files', async () => {
  assert.deepEqual((await readdir(dir)).sort(), [casesFile, readinessFile].sort());
  const cases = await read(casesFile);
  assert.equal(cases.schema, casesSchema); assert.equal(cases.owner, 'MSGR operator');
  assert.ok(!('status' in cases) && !('result' in cases) && !('code' in cases), 'no top-level word evidence-dir.mjs reportFailed() reads as a failed run');
});

test('every retained case is a refusal or an incomplete result: nothing exits 0, nothing is publishable, and the production records and approvals are empty', async () => {
  const cases = await read(casesFile);
  assert.equal(cases.publishable, false);
  assert.deepEqual(cases.production, { certifiedRecords: 0, thresholdApprovals: 0, readinessRows: (await importDist('release-readiness.js')).obligations().length, readinessRowsComplete: 0 });
  assert.ok(cases.cases.length >= 11);
  for (const c of cases.cases) assert.notEqual(c.exit, 0, c.name);
  const byName = Object.fromEntries(cases.cases.map((c) => [c.name, c]));
  const whole = byName['the whole release in this tree, no policy'];
  assert.deepEqual([whole.exit, whole.status], [1, 'refused']);
  for (const reason of ['policy-unconfigured', 'evidence-incomplete', 'uncertified', 'threshold-unapproved', 'conflict-unresolved']) assert.ok(whole.reasons.includes(reason), reason);
  assert.deepEqual([byName['one target, no policy configured'].exit, byName['one target, no policy configured'].reasons], [3, ['policy-unconfigured']]);
  assert.deepEqual([byName['one target, policy configured, no evidence file'].exit, byName['one target, policy configured, no evidence file'].reasons], [3, ['evidence-missing']]);
  assert.deepEqual(byName['one target, evidence from an issuer the policy does not name'].reasons, ['untrusted-issuer']);
  assert.deepEqual(byName['one target, evidence that carries its own trust root'].reasons, ['self-authorizing']);
  assert.deepEqual(byName['one target, evidence that carries an approved flag'].reasons, ['self-authorizing']);
  assert.deepEqual(byName['one target, evidence whose signature is not the trusted issuer\'s'].reasons, ['evidence-tampered']);
  assert.deepEqual(byName['one target, correctly signed fixture evidence of another commit, version and build'].present, { 'stale-source': true, 'wrong-version': true, 'signing-identity-absent': true });
  assert.deepEqual([byName['usage: a flag that would inject ports, records or approvals'].exit, byName['usage: a flag that would inject ports, records or approvals'].usage], [2, true]);
  const fixture = byName['the whole release over a complete FIXTURE (fixture ports: test-only issuer, injected files)'];
  assert.deepEqual([fixture.exit, fixture.status], [1, 'simulated']);
  assert.doesNotMatch(JSON.stringify(cases), /\/Users\/|\/home\/|\/private\/|\/var\/folders\/|\/tmp\/|BEGIN/, 'no path, key or environment value is retained');
});

test('the retained cases and readiness equal a fresh run of the same producer over the current sources', async () => {
  assert.deepEqual(await read(casesFile), JSON.parse(JSON.stringify(await casesDocument(await runCases()))));
  assert.deepEqual(await read(readinessFile), JSON.parse(JSON.stringify(await readinessDocument())));
  const readiness = await read(readinessFile);
  assert.ok(readiness.rows.length > 90 && readiness.rows.every((row) => row.status === 'incomplete' && row.owner === 'MSGR operator'), 'every retained obligation is incomplete');
});
