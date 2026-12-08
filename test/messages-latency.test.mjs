// MSGR-14.1-DESKTOP AC2: the retained online-delivery latency artifact (`npm run messages:evidence`) against its source digest,
// so a change to any measured source without a fresh run goes red; its summary is re-derived from the raw timestamps here.
// The <= 1 s figure is PROPOSED: the artifact states whether it was met and that the network was the controlled fake; a miss is
// a recorded fact, and nothing here turns the measurement into a verified pass (real-network latency stays pending).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { latencyDigest, metrics, network, proposedTargetMs, reportName, retainedDir as retainedBase, runs, schema, summarize, ticket } from './fixtures/messages/latency-evidence.mjs';
import { digestDir } from './evidence-dir.mjs';

// Only the current sources' <digest16>/ directory counts: an artifact for any other sources is simply not read.
const digest = await latencyDigest(), retainedDir = digestDir(retainedBase, digest);
const names = (await readdir(retainedDir).catch(() => [])).filter((n) => /^latency-.+\.json$/.test(n));

test('at least one retained latency artifact exists for this ticket', () => { assert.ok(names.length >= 1, 'no artifact for the current sources: re-run `npm run messages:evidence` on a host after changing them'); });
for (const name of names) {
  const report = JSON.parse(await readFile(new URL(name, retainedDir), 'utf8'));
  test(`${name}: measured over the CURRENT sources (re-run npm run messages:evidence after a change)`, () => {
    assert.deepEqual([report.schema, report.ticket, name], [schema, ticket, reportName(report.platform, report.arch)]);
    assert.equal(report.build.sourceDigest, digest);
  });
  test(`${name}: raw timestamps per run, the summary re-derived from them, the proposed target recorded and never a verified pass`, () => {
    assert.deepEqual([report.proposedTargetMs, report.network, report.metrics, report.runs], [proposedTargetMs, network, metrics, runs]);
    assert.equal(report.raw.send.length, runs); assert.equal(report.raw.receive.length, runs); assert.equal(report.raw.coldSend.length, 1);
    for (const kind of ['coldSend', 'send', 'receive']) {
      assert.ok(report.raw[kind].every((r) => Number.isFinite(r.start) && Number.isFinite(r.end) && r.end >= r.start), kind);
      assert.deepEqual(report.summary[kind], summarize(report.raw[kind]), kind);
    }
    assert.match(report.status, /not a verified pass/); assert.match(report.status, /real-network latency pending/);
    assert.ok(report.device && typeof report.device.cpu === 'string' && report.build.node);
  });
}
