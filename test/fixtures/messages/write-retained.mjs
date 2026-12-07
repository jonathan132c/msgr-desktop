// `npm run messages:evidence` (MSGR-14.1-DESKTOP AC2): measures online delivery through the PRODUCTION message path
// (fixtures/messages/harness.mjs: messages.ts, real libsignal on both ends, the real encrypted store, outbox and delivery
// session, the production dispatcher) over the controlled in-process relay fake, with wall-clock (performance.now) raw
// timestamps per run, and writes the retained test/fixtures/messages/retained/<digest16>/latency-<platform>-<arch>.json the gate checks
// (fixtures/messages/latency-evidence.mjs). The first send (which also installs the sessions and takes the server's 409
// correction) is reported apart as `coldSend`. The proposed 1 s target is recorded as met or not, never as a verified pass.
import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { alice, messagesFixture } from './harness.mjs';
import { latencyDigest, metrics, network, proposedTargetMs, reportName, retainedDir, round, runs, schema, summarize, ticket } from './latency-evidence.mjs';
import { textDoc } from './peers.mjs';
import { makeDigestDir } from '../../evidence-dir.mjs';

const f = await messagesFixture();
try {
  let wake = null, answered = 0;
  f.h.hooks.answered.push((entry, answer) => { if (entry.id.startsWith('message-') && answer.kind === 'sent') { answered++; wake?.(); } });
  const sentAnswer = (n) => new Promise((resolve) => { const check = () => { if (answered >= n) resolve(performance.now()); else wake = check; }; check(); });
  const ref = await f.ref('Alice Liddell'), send = [], receive = [];
  for (let i = 0; i <= runs; i++) {
    const start = performance.now();
    await f.call('messages.send', { ref, text: `latency probe ${i}`, quoteRef: '' });
    const end = await sentAnswer(i + 1);
    send.push({ run: i, start: round(start), end: round(end) });
    await f.settled(`send ${i}`);
  }
  const a1 = f.device(alice, 1), T = f.h.clock.now - 3_600_000;
  for (const d of [1, 2]) await f.reads(f.device(alice, d));
  for (let i = 0; i < runs; i++) {
    const frame = await f.frame(a1, textDoc(T + i, `latency reply ${i}`));
    const start = performance.now();
    await f.deliver([frame]);
    receive.push({ run: i, start: round(start), end: round(performance.now()) });
  }
  const shown = (await f.transcript('Alice Liddell')).length;
  if (shown !== 2 * runs + 1) throw new Error(`expected ${2 * runs + 1} transcript rows, saw ${shown}`);
  const [cold, ...warm] = send;
  const report = { schema, ticket, platform: process.platform, arch: process.arch, device: { cpu: os.cpus()[0]?.model ?? 'unknown', cores: os.cpus().length, memoryBytes: os.totalmem() },
    build: { node: process.versions.node, sourceDigest: await latencyDigest() }, network, metrics, proposedTargetMs, runs,
    raw: { coldSend: [cold], send: warm, receive }, summary: { coldSend: summarize([cold]), send: summarize(warm), receive: summarize(receive) },
    status: 'measured against the proposed target over a controlled network; not a verified pass; real-network latency pending', producedAt: new Date().toISOString() };
  // <digest16>/ of the digest it records (test/evidence-dir.mjs).
  await writeFile(new URL(reportName(report.platform, report.arch), await makeDigestDir(retainedDir, report.build.sourceDigest)), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report.summary)}\n`);
} finally { await f.cleanup(); }
