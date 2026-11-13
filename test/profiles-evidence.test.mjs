import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { profileDigest, pendingObservations, nativeProfileChecks } from './fixtures/profiles/evidence.mjs';

const retained = new URL('./fixtures/profiles/retained/', import.meta.url);
test('retained profile cases come from a successful terminal run over current sources and the exact retained TAP', async () => {
  const report = JSON.parse(await readFile(new URL('profiles-cases.json', retained), 'utf8'));
  const output = await readFile(new URL('driven-tests.tap', retained));
  assert.equal(report.ticket, 'MSGR-15.18-DESKTOP'); assert.equal(report.sourceDigest, await profileDigest());
  assert.equal(report.status, 'passed'); assert.equal(report.exitCode, 0); assert.equal(report.signal, null);
  assert.equal(report.outputSha256, createHash('sha256').update(output).digest('hex'));
  const observed = [...output.toString().matchAll(/^(ok|not ok) \d+ - (.+)$/gm)].map((m) => ({ name: m[2], result: m[1] === 'ok' ? 'passed' : 'failed' }));
  assert.deepEqual(report.cases, observed); assert.ok(observed.length >= 30); assert.ok(observed.every((c) => c.result === 'passed'));
  for (const pending of pendingObservations) assert.ok(report.pending.includes(pending));
});
test('unavailable native/device/service/signing observations remain explicitly incomplete', async () => {
  const readme = await readFile(new URL('README.md', retained), 'utf8'); assert.match(readme, /Not evidence of:/);
  for (const text of ['Windows/Linux', 'real OS lock/capture', 'live', 'signing', 'operator-attended']) assert.ok(readme.includes(text));
  for (const file of (await readdir(retained)).filter((f) => /^native-.*\.json$/.test(f))) {
    const report = JSON.parse(await readFile(new URL(file, retained), 'utf8'));
    assert.equal(report.sourceDigest, await profileDigest()); assert.deepEqual(report.checks.map((c) => c.name), [...nativeProfileChecks]);
    assert.ok(report.pending.includes('real OS lock/capture'));
  }
});
