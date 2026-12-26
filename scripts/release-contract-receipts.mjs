// Contract-gate receipts for MSGR-16.14-DESKTOP: `npm run contract:release-receipts -- --kit <gantry checkout> --instance <MSGR board dir>`. This ticket
// exposes nothing and consumes the exact published MSGR-16.17-DESKTOP record (msgr-update-manifest, plus the update.status / update.install requirement
// records it preserves). Every receipt runs the run-ticket-lane's own contract_gate.py for that UPSTREAM PRODUCER against an ISOLATED copy of the instance
// contract store (never the live store) that holds this round's candidate consumer proposal (contracts/msgr-16-14-desktop.yaml):
//   - the published producer unchanged (compatible, exit 0), with the pair the checker saw resolved through the lane's own readers;
//   - deliberate field / wire / nullable / optional / enum mutations of the producer copy (each must break this consumer, exit 1, naming it);
//   - deliberate mutations of THIS consumer's requirements against the unchanged producer (the changed consumer participates; a field the producer never
//     publishes is could-not-run, exit 2, never a pass);
//   - a store without this consumer, retained as a rejected no-op (its zero exit is never compatibility evidence);
//   - the real publication path: contract_gate.py MSGR-16.14-DESKTOP --publish into a fresh isolated store copy, with the stored record (byte-identical to the
//     proposal) and every referenced vector read back.
// Each checked consumer is labelled registered-store, implemented-candidate-proposal or expectation-fixture with its record identity and sha256. The `mock`
// checker proves field / wire facts only: the signature, digest, trust and release behavior are proven by the production-path suites (test/release-contract.test.mjs
// and the release-* tests). Writes test/fixtures/contracts/release-receipts.json, which test/release-contract.test.mjs pins. No host path is retained.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { storeRecords, isolate, run } from './contract-receipt-helpers.mjs';
import { mutateEntry } from './contract-receipts.mjs';

export const ticket = 'MSGR-16.14-DESKTOP';
export const proposalFile = 'contracts/msgr-16-14-desktop.yaml';
export const storeName = 'msgr-16-14-desktop.yaml';
export const receiptsFile = 'test/fixtures/contracts/release-receipts.json';
export const exposedNames = Object.freeze([]);
const manifest = 'msgr-update-manifest', status = 'desktop-capability-update-status', install = 'desktop-capability-update-install';
export const consumedNames = Object.freeze([manifest, status, install]);
export const upstreams = Object.freeze([
  { key: 'MSGR-16.17-DESKTOP', record: 'contracts/msgr-16-17-desktop.yaml', storeName: 'msgr-16-17-desktop.yaml', names: [manifest, status, install] },
]);

const root = fileURLToPath(new URL('../', import.meta.url));
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const wire = (field, name, nullable = false, optional = false) =>
  `      ${field}:\n        name: ${name}\n        nullable: ${nullable}\n        optional: ${optional}\n`;
const updater = 'MSGR-16.17-DESKTOP';

/** Mutations of the selected upstream producer record: each must break this consumer (exit 1, naming it). */
export const upstreamMutations = Object.freeze([
  { scenario: 'manifest required-field removal: notes (upstream producer)', upstream: updater, name: manifest, expectedExit: 1, from: '    - platform\n    - notes\n', to: '    - platform\n' },
  { scenario: 'manifest wire-name mismatch: version -> ver (upstream producer)', upstream: updater, name: manifest, expectedExit: 1,
    from: '      version:\n        name: version\n', to: '      version:\n        name: ver\n' },
  { scenario: 'manifest nullable boundary: notes may be null (upstream producer)', upstream: updater, name: manifest, expectedExit: 1,
    from: wire('notes', 'notes'), to: wire('notes', 'notes', true) },
  { scenario: 'manifest optional boundary: artifact may be absent (upstream producer)', upstream: updater, name: manifest, expectedExit: 1,
    from: wire('artifact', 'artifact'), to: wire('artifact', 'artifact', false, true) },
  { scenario: 'manifest enum boundary: a second format (upstream producer)', upstream: updater, name: manifest, expectedExit: 1,
    from: '        - msgr-update-manifest/1\n', to: '        - msgr-update-manifest/1\n        - msgr-update-manifest/2\n' },
  { scenario: 'update.status required-field removal: offeredVersion (upstream producer)', upstream: updater, name: status, expectedExit: 1,
    from: '    - reason\n    - offeredVersion\n', to: '    - reason\n' },
  { scenario: 'update.status enum boundary: a new state (upstream producer)', upstream: updater, name: status, expectedExit: 1,
    from: '        - failed\n', to: '        - failed\n        - paused\n' },
  { scenario: 'update.install enum boundary: a new state (upstream producer)', upstream: updater, name: install, expectedExit: 1,
    from: '        - failed\n', to: '        - failed\n        - paused\n' },
]);
/** Mutations of THIS consumer's requirements, checked against the unchanged published producer. */
export const consumerMutations = Object.freeze([
  { scenario: 'consumer renames a manifest field it reads (candidate consumer change)', upstream: updater, name: manifest, expectedExit: 1,
    from: '      version:\n        name: version\n', to: '      version:\n        name: releaseVersion\n' },
  { scenario: 'consumer renames an update.status field it reads (candidate consumer change)', upstream: updater, name: status, expectedExit: 1,
    from: '      offeredVersion:\n        name: offeredVersion\n', to: '      offeredVersion:\n        name: offered\n' },
  { scenario: 'consumer asserts a manifest field the producer never publishes (unverifiable)', upstream: updater, name: manifest, expectedExit: 2,
    from: wire('platform', 'platform'), to: wire('platform', 'platform') + wire('channel', 'channel') },
]);

/** Every schema/vector path a record references (any `vectors:` list, top-level or nested), in record order, deduplicated. */
export function referencedVectors(text) {
  const paths = [];
  for (const m of text.matchAll(/^( *)vectors:\n((?:\1- [^\n]+\n?)+)/gm)) {
    for (const line of m[2].split('\n')) {
      const path = line.trim().replace(/^- /, '').trim();
      if (path && !paths.includes(path)) paths.push(path);
    }
  }
  return paths;
}
/** This repository's tag: a referencing record's vectors resolve against THIS checkout only when that record belongs to it. */
export const repoTag = 'DESKTOP';
// Hash the referenced vector bytes that stood behind the checked pair. A path from another repository's record cannot be read here, so it is retained
// unbound (sha256 null) and fails schemasBound rather than being skipped or guessed.
async function bindSchemas(referencedBy, record, text) {
  const local = referencedBy.endsWith(`-${repoTag}`);
  return Promise.all(referencedVectors(text).map(async (file) => {
    const bytes = local ? await readFile(join(root, file), 'utf8').catch(() => null) : null;
    return { referencedBy, record, file, resolvedIn: local ? 'worktree' : 'unresolvable-other-repo', sha256: bytes === null ? null : sha256(bytes) };
  }));
}

export async function collectReleaseReceipts({ kit, instance }) {
  const engine = join(kit, '.claude/skills/run-ticket-lane/engine');
  const gate = join(engine, 'contract_gate.py');
  const proposal = await readFile(join(root, proposalFile), 'utf8');
  const store = await storeRecords(instance);
  if (store.some((r) => r.key === ticket)) throw new Error(`${ticket} already has a published record: label it registered-store, not a candidate`);
  const texts = Object.fromEntries(await Promise.all(upstreams.map(async (u) => [u.key, await readFile(join(instance, u.record), 'utf8')])));
  const consumerSchemas = await bindSchemas(ticket, proposalFile, proposal);
  const producerSchemas = Object.fromEntries(await Promise.all(upstreams.map(async (u) => [u.key, await bindSchemas(u.key, u.record, texts[u.key])])));
  const referencedSchemas = [...consumerSchemas, ...upstreams.flatMap((u) => producerSchemas[u.key])];
  const pairSchemas = (key) => [...consumerSchemas, ...producerSchemas[key]].map(({ referencedBy, file, sha256: digest }) => ({ referencedBy, file, sha256: digest }));
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'msgr-release-receipts-')));
  // The engine also names sibling paths of the isolated store (its repo lookup climbs out of it), so the temp directory's parent is scrubbed too.
  const parent = dirname(tmp);
  const scrub = (text) => text.split(tmp).join('<isolated>').split(root.replace(/\/$/, '')).join('<worktree>').split(kit.replace(/\/$/, '')).join('<gantry>')
    .split(parent.length > 1 ? parent : '\0').join('<tmpdir>');
  try {
    const gateRun = (instanceDir, key, worktree, extra = []) => {
      const r = run('python3', [gate, instanceDir, key, '--worktree', worktree, ...extra]);
      let verdict = null; try { verdict = JSON.parse(r.stdout); } catch { verdict = null; }
      return { exit: r.exit, verdict: verdict && JSON.parse(scrub(JSON.stringify(verdict))), stderr: scrub(r.stderr).slice(0, 2000) };
    };
    const worktreeWith = async (label, file, text) => {
      const wt = join(tmp, label); await mkdir(join(wt, 'contracts'), { recursive: true });
      await writeFile(join(wt, 'contracts', file), text); return wt;
    };
    const resolvePairs = (iso, producer, names) => JSON.parse(run('python3', [join(root, 'test/fixtures/contracts/resolve_pair.py'), engine, iso, producer, ...names]).stdout);
    const coverage = (resolved, name, consumerText) => resolved[name].consumers.map((c) => {
      if (c.key === ticket) return { key: c.key, coverage: 'implemented-candidate-proposal', record: proposalFile, sha256: sha256(consumerText) };
      const stored = store.find((r) => r.key === c.key);
      return { key: c.key, coverage: 'registered-store', record: stored?.file ?? null, sha256: stored?.sha256 ?? null };
    });
    const producerOf = (u, extra) => ({ key: u.key, coverage: 'registered-store', record: u.record, sha256: sha256(texts[u.key]), schemas: producerSchemas[u.key], ...extra });
    const iso = join(tmp, 'instance');
    await isolate(instance, iso, [[storeName, proposal]]);
    const scenarios = [], resolved = {};
    for (const u of upstreams) {
      const wt = await worktreeWith(`upstream-${u.storeName}`, u.storeName, texts[u.key]);
      resolved[u.key] = resolvePairs(iso, u.key, u.names);
      const r = gateRun(iso, u.key, wt);
      scenarios.push({ scenario: `consumed: compatible pair (published ${u.key} vs candidate consumer)`, direction: 'consumed', names: [...u.names], expectedExit: 0,
        producer: producerOf(u, { source: 'published-record' }), schemas: pairSchemas(u.key),
        consumers: Object.fromEntries(u.names.map((n) => [n, coverage(resolved[u.key], n, proposal)])), ...r,
        pass: r.exit === 0 && pairSchemas(u.key).every((s) => s.sha256 !== null) && u.names.every((n) => resolved[u.key][n].consumers.some((c) => c.key === ticket)
          && resolved[u.key][n].producers.includes(u.key) && r.verdict?.contracts?.some((c) => c.name === n && c.type === 'mock')) });
    }
    for (const m of upstreamMutations) {
      const u = upstreams.find((x) => x.key === m.upstream);
      const text = mutateEntry(texts[u.key], m.name, m.from, m.to);
      const r = gateRun(iso, u.key, await worktreeWith(`upstream-mutant-${scenarios.length}`, u.storeName, text));
      scenarios.push({ scenario: m.scenario, direction: 'consumed', names: [m.name], expectedExit: m.expectedExit,
        producer: { key: u.key, source: 'mutant-of-published-record', mutation: { from: m.from, to: m.to }, sha256: sha256(text), schemas: producerSchemas[u.key] },
        consumers: { [m.name]: coverage(resolved[u.key], m.name, proposal) }, ...r,
        pass: r.exit === m.expectedExit && r.verdict?.breaking === true && r.verdict?.breaking_consumers?.includes(ticket) });
    }
    for (const m of consumerMutations) {
      const u = upstreams.find((x) => x.key === m.upstream);
      const text = mutateEntry(proposal, m.name, m.from, m.to);
      const mutantIso = join(tmp, `consumer-mutant-${scenarios.length}`);
      await isolate(instance, mutantIso, [[storeName, text]]);
      const r = gateRun(mutantIso, u.key, await worktreeWith(`consumer-mutant-wt-${scenarios.length}`, u.storeName, texts[u.key]));
      const couldNotRun = r.verdict?.details?.some((d) => d.startsWith(`${m.name}: could not run`)) === true;
      scenarios.push({ scenario: m.scenario, direction: 'consumed', names: [m.name], expectedExit: m.expectedExit,
        producer: producerOf(u, { source: 'published-record' }),
        consumers: { [m.name]: [{ key: ticket, coverage: 'implemented-candidate-proposal', source: 'mutant-of-candidate-proposal',
          mutation: { from: m.from, to: m.to }, sha256: sha256(text) }] }, ...r,
        pass: r.exit === m.expectedExit && (m.expectedExit === 1
          ? r.verdict?.breaking === true && r.verdict?.breaking_consumers?.includes(ticket) : couldNotRun && r.verdict?.error === true) });
    }
    // A store WITHOUT this consumer: the producer's gate exits 0 having checked nothing of ours. Never evidence.
    const bare = join(tmp, 'instance-without-consumer');
    await isolate(instance, bare, [[storeName, null]]);
    for (const u of upstreams) {
      const noopResolved = resolvePairs(bare, u.key, u.names);
      const noop = gateRun(bare, u.key, await worktreeWith(`noop-${u.storeName}`, u.storeName, texts[u.key]));
      scenarios.push({ scenario: `consumed: store without this consumer, ${u.key} (rejected as a no-op, never compatibility evidence)`, direction: 'consumed',
        names: [...u.names], expectedExit: 0, countsAsEvidence: false, producer: producerOf(u, { source: 'published-record' }),
        consumers: Object.fromEntries(u.names.map((n) => [n, coverage(noopResolved, n, proposal)])), ...noop,
        pass: noop.exit === 0 && u.names.every((n) => !noopResolved[n].consumers.some((c) => c.key === ticket)) });
    }
    // The publication path itself, not a simulation of it: the REAL contract_gate.py --publish for this ticket against a fresh isolated store copy, then the
    // stored record and every vector the proposal references read back (the vectors live in this repository, so they are read from the worktree the gate saw).
    const pubIso = join(tmp, 'instance-publish');
    await isolate(instance, pubIso, [[storeName, null]]);
    const pubRun = gateRun(pubIso, ticket, await worktreeWith('publish', storeName, proposal), ['--publish']);
    const storedText = await readFile(join(pubIso, 'contracts', storeName), 'utf8').catch(() => null);
    const referenced = consumerSchemas.map(({ file, sha256: digest }) => ({ file, sha256: digest, resolves: digest !== null }));
    const publish = { command: `python3 <gantry>/.claude/skills/run-ticket-lane/engine/contract_gate.py <isolated>/<instance> ${ticket} --worktree <worktree> --publish`,
      target: 'isolated-store-copy (the live store is published only by the workflow Contracts step)', exit: pubRun.exit, verdict: pubRun.verdict, stderr: pubRun.stderr,
      storedRecord: { file: `contracts/${storeName}`, sha256: storedText === null ? null : sha256(storedText), byteIdenticalToProposal: storedText === proposal },
      referencedFiles: referenced };
    publish.published = pubRun.exit === 0 && pubRun.verdict?.published === true && pubRun.verdict?.error === false
      && publish.storedRecord.byteIdenticalToProposal && referenced.every((f) => f.resolves);
    const engineFiles = await Promise.all(['contract_gate.py', 'contract_checkers.py', 'lane_contracts.py'].map(async (file) =>
      ({ file, sha256: sha256(await readFile(join(engine, file), 'utf8')) })));
    return { ticket, generatedBy: 'scripts/release-contract-receipts.mjs',
      command: 'python3 <gantry>/.claude/skills/run-ticket-lane/engine/contract_gate.py <isolated>/<instance> MSGR-16.17-DESKTOP --worktree <upstream|mutant>',
      engine: engineFiles, assignedNames: { exposes: [...exposedNames], dependsOn: [...consumedNames] },
      consumerProposal: { record: proposalFile, sha256: sha256(proposal), publishedFormSha256: publish.storedRecord.sha256 },
      upstreamProducers: upstreams.map((x) => ({ key: x.key, record: x.record, names: x.names, sha256: sha256(texts[x.key]), schemas: producerSchemas[x.key] })),
      downstreamConsumers: 'none owed: this ticket exposes no handoff', referencedSchemas, schemasBound: referencedSchemas.every((s) => s.sha256 !== null),
      isolatedStore: { publishedRecords: store.filter((r) => r.key !== ticket), candidates: [{ record: proposalFile, as: `contracts/${storeName}` }] },
      resolved, scenarios, publish, allPass: referencedSchemas.every((s) => s.sha256 !== null) && scenarios.every((s) => s.pass) && publish.published };
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const arg = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : undefined; };
  const kit = arg('--kit') && resolve(arg('--kit')), instance = arg('--instance') && resolve(arg('--instance'));
  if (!kit || !instance || !(await stat(join(instance, 'contracts')).catch(() => null))) {
    console.error('usage: node scripts/release-contract-receipts.mjs --kit <gantry checkout> --instance <MSGR board dir>'); process.exit(2);
  }
  const receipts = await collectReleaseReceipts({ kit, instance });
  await writeFile(join(root, receiptsFile), JSON.stringify(receipts, null, 2) + '\n');
  for (const s of receipts.scenarios) console.log(`${s.pass ? 'ok' : 'FAIL'} - ${s.scenario}: exit ${s.exit} (want ${s.expectedExit})`);
  console.log(`${receipts.publish.published ? 'ok' : 'FAIL'} - publish into an isolated store copy + read-back: exit ${receipts.publish.exit}`);
  process.exit(receipts.allPass ? 0 : 1);
}
