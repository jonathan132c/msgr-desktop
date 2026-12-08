// `npm run bench:search` (MSGR-13.3-DESKTOP): the reproducible 100,000-message on-device search benchmark. A fixed-seed
// generator (test/fixtures/search/bench-evidence.mjs `dataset`) writes the corpus through the PRODUCTION writer
// (search.ts recordMessageHistory, in batches) into a REAL encrypted device store (device-store.ts, AES-256-GCM sealed
// records) in a temp directory, then times each named query through the PRODUCTION query path (warm, `runsPerQuery` runs
// each, P50/P95/max) plus a store reopen and the first query after it (cold). The secret-store wrap is the test fixture's
// (test/fixtures/fake-secret-store.mjs: real AES-GCM under an in-memory key), so no OS keychain is touched. It writes the
// retained artifact test/fixtures/search/retained/<digest16>/bench-<platform>-<arch>.json: device, build, dataset, timings and the
// proposed 500 ms target with `met` (worst P95 of the named queries). A miss is recorded, not hidden; exit 0 either way,
// exit 1 only if the harness itself failed (e.g. a query returned the wrong results). The temp store is removed after.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { chatRef } from '../dist/main/chats.js';
import { openDeviceStore } from '../dist/main/device-store.js';
import { createMessageSearch } from '../dist/main/search.js';
import { fakeSecretStore, filesUnder } from '../test/fixtures/fake-secret-store.mjs';
import { benchDigest, dataset, percentile, proposedTargetMs, queryNames, reportName, repoRoot, retainedDir, runsPerQuery, schema, ticket }
  from '../test/fixtures/search/bench-evidence.mjs';
import { makeDigestDir, writeEvidence } from '../test/evidence-dir.mjs';

/** mulberry32: a small deterministic PRNG, so the same seed always yields the same corpus. */
const prng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const syllables = ['ka', 'lo', 'mi', 'ne', 'ra', 'tu', 'so', 'vi', 'de', 'pa', 'gor', 'lin', 'mar', 'tes', 'qua', 'zen', 'bri', 'fol', 'hum', 'yar'];

/** The corpus: `messages` texts over `conversations` chats, words drawn Zipf-like from a generated vocabulary. */
function generate({ seed, messages, conversations, vocabulary, expiringPercent }, start = 1_800_000_000_000) {
  const rand = prng(seed), words = new Set();
  while (words.size < vocabulary) words.add(Array.from({ length: 2 + Math.floor(rand() * 3) }, () => syllables[Math.floor(rand() * syllables.length)]).join(''));
  const vocab = [...words], counts = new Map();
  const corpus = [];
  for (let i = 0; i < messages; i++) {
    const length = 4 + Math.floor(rand() * 13), text = [];
    for (let w = 0; w < length; w++) { const word = vocab[Math.floor(vocabulary * rand() ** 2.5)]; text.push(word); }
    for (const word of new Set(text)) counts.set(word, (counts.get(word) ?? 0) + 1);
    const conversationId = `bench-conv-${Math.floor(rand() * conversations)}`;
    corpus.push({ conversationId, id: `bench-msg-${i}`, at: start + i * 1000, outgoing: rand() < 0.4, text: text.join(' '),
      expiresAt: rand() * 100 < expiringPercent ? start + messages * 1000 + 86_400_000 : null });
  }
  return { vocab, counts, corpus };
}

async function main() {
  const { vocab, counts, corpus } = generate(dataset);
  const generatorDigest = createHash('sha256').update(JSON.stringify(corpus)).digest('hex');
  const now = corpus.at(-1).at + 1000;
  // The named queries, derived from the generated corpus (deterministic for the seed).
  // The rare word: the least frequent word that occurs at all (the first such in vocabulary order); the common one: rank 0.
  const rare = vocab.filter((w) => counts.has(w)).reduce((a, b) => ((counts.get(b) ?? 0) < (counts.get(a) ?? 0) ? b : a)), common = vocab[0];
  const scoped = chatRef('bench-conv-7');
  const queries = [{ name: 'rare word', text: rare }, { name: 'common word', text: common }, { name: 'two terms (AND)', text: `${vocab[1]} ${vocab[2]}` },
    { name: 'prefix (2 letters)', text: common.slice(0, 2) }, { name: 'prefix (4 letters)', text: vocab[10].slice(0, 4) },
    { name: 'in-chat scope', text: common, chatRef: scoped }, { name: 'miss', text: 'qqqzzzxx' }];
  if (JSON.stringify(queries.map((q) => q.name)) !== JSON.stringify(queryNames)) throw new Error('query list drifted from the evidence contract');

  const dir = await mkdtemp(join(os.tmpdir(), 'msgr-search-bench-')), secret = fakeSecretStore();
  try {
    let opened = await openDeviceStore(dir, secret.store);
    if (!opened.ok) throw new Error(`store did not open: ${opened.reason}`);
    let store = opened.store;
    const search = createMessageSearch({ store: () => store, linked: () => true, now: () => now });
    const built = performance.now();
    for (let i = 0; i < corpus.length; i += dataset.batch) await search.recordMessageHistory(corpus.slice(i, i + dataset.batch));
    const buildMs = performance.now() - built;
    const files = await filesUnder(dir);
    const timings = {};
    for (const q of queries) {
      const ms = [];
      let hits = [];
      for (let r = 0; r < runsPerQuery; r++) {
        const t = performance.now(); hits = search.query(q.text, q.chatRef ? { chatRef: q.chatRef } : {}); ms.push(performance.now() - t);
      }
      timings[q.name] = { query: q.text, scoped: Boolean(q.chatRef), results: hits.length, runs: runsPerQuery,
        p50Ms: round(percentile(ms, 50)), p95Ms: round(percentile(ms, 95)), maxMs: round(Math.max(...ms)) };
    }
    // Correctness of what was timed: a word in the corpus is found, scoping holds, a miss finds nothing.
    // (A 2+ letter term is also a prefix, so the expected count is every message with a word starting with it.)
    const expectRare = Math.min(100, corpus.filter((m) => m.text.split(' ').some((w) => w.startsWith(rare))).length);
    if (expectRare === 0 || timings['rare word'].results !== expectRare || timings['common word'].results !== 100 || timings.miss.results !== 0
      || !search.query(common, { chatRef: scoped }).every((h) => h.chatRef === scoped)) throw new Error('a benchmark query returned the wrong results');
    // Cold: quit and reopen the store (every sealed record decrypted), then the first query.
    store.close();
    const reopenAt = performance.now();
    opened = await openDeviceStore(dir, secret.store);
    if (!opened.ok) throw new Error(`store did not reopen: ${opened.reason}`);
    store = opened.store;
    const reopenMs = performance.now() - reopenAt, coldAt = performance.now();
    const cold = search.query(rare);
    const coldQueryMs = performance.now() - coldAt;
    if (cold.length !== expectRare) throw new Error('the reopened store lost results');
    store.close();
    const worst = Math.max(...Object.values(timings).map((t) => t.p95Ms));
    let commit = 'unknown';
    try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: new URL('.', repoRoot), encoding: 'utf8' }).trim(); } catch { /* not a checkout */ }
    const cpus = os.cpus();
    const report = { schema, ticket, platform: process.platform, arch: process.arch, startedAt: new Date().toISOString(),
      device: { platform: process.platform, arch: process.arch, osRelease: os.release(), cpuModel: cpus[0]?.model ?? 'unknown', cpus: cpus.length,
        memoryGiB: Math.round(os.totalmem() / 2 ** 30) },
      build: { node: process.version, commit, sourceDigest: await benchDigest(), secretStore: 'test fixture wrap (fake-secret-store.mjs), real AES-256-GCM records' },
      dataset: { ...dataset, generatorDigest, storeFiles: files.length, storeBytes: files.reduce((n, f) => n + f.bytes.length, 0) },
      timings: { buildMs: round(buildMs), reopenMs: round(reopenMs), coldQueryMs: round(coldQueryMs), queries: timings },
      target: { proposedMs: proposedTargetMs, metric: 'worst warm P95 over the named queries', worstP95Ms: worst, met: worst <= proposedTargetMs } };
    // <digest16>/ of the digest it records (test/evidence-dir.mjs).
    const out = new URL(reportName(process.platform, process.arch), await makeDigestDir(retainedDir, report.build.sourceDigest));
    await writeEvidence(out, JSON.stringify(report, null, 2) + '\n');
    for (const [name, t] of Object.entries(timings)) process.stdout.write(`${name.padEnd(20)} results ${String(t.results).padStart(3)}  p50 ${t.p50Ms} ms  p95 ${t.p95Ms} ms\n`);
    process.stdout.write(`build ${report.timings.buildMs} ms, reopen ${report.timings.reopenMs} ms, cold query ${report.timings.coldQueryMs} ms\n`);
    process.stdout.write(`target ${proposedTargetMs} ms (proposed): worst p95 ${worst} ms -> ${report.target.met ? 'met' : 'NOT met'}\n`);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
const round = (ms) => Math.round(ms * 100) / 100;

main().catch((error) => { process.stderr.write(`search bench failed: ${error && error.message}\n`); process.exit(1); });
