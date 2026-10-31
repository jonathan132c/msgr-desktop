// Contract-gate receipts for MSGR-12.7-DESKTOP: `npm run contract:sync-receipts -- --kit <gantry checkout> --instance
// <MSGR board dir>`. This ticket exposes nothing and consumes ONE published contract, msgr-linked-initial-state-v1 (the
// exact published MSGR-7.4-IOS record, unchanged this round, plus the schema file it references). Every receipt runs the
// run-ticket-lane's own contract_gate.py for that UPSTREAM PRODUCER against an ISOLATED copy of the instance contract
// store (never the live store) holding this round's candidate consumer proposal (contracts/msgr-12-7-desktop.yaml):
//   - the published producer unchanged (compatible, exit 0);
//   - deliberate field/wire/nullable/optional/enum mutations of the producer copy (each must break this consumer, exit 1,
//     and name it);
//   - deliberate mutations of THIS consumer's requirements against the unchanged producer (the changed consumer
//     participates; an assertion the producer publishes no wire for must be could-not-run, exit 2, never a pass);
//   - a store without this consumer, retained as a rejected no-op (its zero exit is never compatibility evidence);
//   - the real publication path: contract_gate.py MSGR-12.7-DESKTOP --publish into a fresh isolated store copy, with the
//     stored record (byte-identical to the proposal) and the referenced schema read back from that store (`publish`).
// Each receipt binds the sha256 of the producer record, the consumer record and the referenced schema bytes, and labels
// each checked consumer's coverage. The collector is the MSGR-12.12-DESKTOP one (scripts/delivery-contract-receipts.mjs)
// parameterized for this ticket. Writes test/fixtures/contracts/sync-receipts.json, which test/sync-contract.test.mjs
// pins. No host path is retained.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mutateEntry } from './contract-receipts.mjs';

export const ticket = 'MSGR-12.7-DESKTOP';
export const proposalFile = 'contracts/msgr-12-7-desktop.yaml';
export const storeName = 'msgr-12-7-desktop.yaml';
export const receiptsFile = 'test/fixtures/contracts/sync-receipts.json';
export const exposedNames = Object.freeze([]);
export const consumedNames = Object.freeze(['msgr-linked-initial-state-v1']);
export const upstreams = Object.freeze([
  { key: 'MSGR-7.4-IOS', record: 'contracts/msgr-7-4-ios.yaml', storeName: 'msgr-7-4-ios.yaml', names: ['msgr-linked-initial-state-v1'],
    schemas: ['contracts/schemas/linked-initial-state-v1.json'] },
]);

const root = fileURLToPath(new URL('../', import.meta.url));
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const wire = (field, name, nullable = false, optional = false) =>
  `      ${field}:\n        name: ${name}\n        nullable: ${nullable}\n        optional: ${optional}\n`;
const state = 'msgr-linked-initial-state-v1', phone = 'MSGR-7.4-IOS';

/** Mutations of the selected upstream producer record: each must break this consumer (exit 1, naming it). */
export const upstreamMutations = Object.freeze([
  { scenario: 'required-field removal: contacts.numberHashes (upstream producer)', upstream: phone, name: state, expectedExit: 1,
    from: '    - contacts.numberHashes\n', to: '' },
  { scenario: 'wire-name mismatch: numberHashes -> number_hashes (upstream producer)', upstream: phone, name: state, expectedExit: 1,
    from: '        name: numberHashes\n', to: '        name: number_hashes\n' },
  { scenario: 'nullable boundary: conversations.title may be null (upstream producer)', upstream: phone, name: state, expectedExit: 1,
    from: wire('conversations.title', 'title', false, true), to: wire('conversations.title', 'title', true, true) },
  { scenario: 'optional boundary: contacts.aci may be absent (upstream producer)', upstream: phone, name: state, expectedExit: 1,
    from: wire('contacts.aci', 'aci'), to: wire('contacts.aci', 'aci', false, true) },
  { scenario: 'enum boundary: conversations.kind noteToSelf -> note-to-self (upstream producer)', upstream: phone, name: state, expectedExit: 1,
    from: '        - noteToSelf\n', to: '        - note-to-self\n' },
]);
/** Mutations of THIS consumer's requirements, checked against the unchanged published producer. */
export const consumerMutations = Object.freeze([
  { scenario: 'consumer optional boundary: requires contacts.profileKey present (candidate consumer change)', upstream: phone, name: state, expectedExit: 1,
    from: wire('contacts.profileKey', 'profileKey', false, true), to: wire('contacts.profileKey', 'profileKey', false, false) },
  { scenario: 'consumer renames a field it decodes: findByNumber -> findByPhone (candidate consumer change)', upstream: phone, name: state, expectedExit: 1,
    from: '        name: findByNumber\n', to: '        name: findByPhone\n' },
  { scenario: 'consumer enum boundary: drops the pending role spelling (candidate consumer change)', upstream: phone, name: state, expectedExit: 1,
    from: '        - member\n        - pending\n', to: '        - member\n' },
  { scenario: 'consumer asserts a field the producer never publishes (unverifiable)', upstream: phone, name: state, expectedExit: 2,
    from: wire('contacts.username', 'username', false, true), to: wire('contacts.username', 'username', false, true) + wire('contacts.displayName', 'displayName', false, true) },
]);

async function storeRecords(instance) {
  const names = (await readdir(join(instance, 'contracts'))).filter((n) => n.endsWith('.yaml')).sort();
  return Promise.all(names.map(async (file) => {
    const text = await readFile(join(instance, 'contracts', file), 'utf8');
    return { file: `contracts/${file}`, key: /^key: (\S+)$/m.exec(text)?.[1] ?? null, sha256: sha256(text) };
  }));
}
async function isolate(instance, dir, candidates) {
  for (const sub of ['impl', 'normalized']) await mkdir(join(dir, sub), { recursive: true });
  for (const file of ['config.json', 'impl/config.json', 'normalized/stories.yaml', 'normalized/dependencies.yaml']) {
    await copyFile(join(instance, file), join(dir, file));
  }
  await cp(join(instance, 'contracts'), join(dir, 'contracts'), { recursive: true });
  for (const [file, text] of candidates) {
    if (text === null) await rm(join(dir, 'contracts', file), { force: true }); else await writeFile(join(dir, 'contracts', file), text);
  }
}
function run(command, args) {
  const r = spawnSync(command, args, { encoding: 'utf8', timeout: 120000 });
  return { exit: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

export async function collectSyncReceipts({ kit, instance }) {
  const engine = join(kit, '.claude/skills/run-ticket-lane/engine');
  const gate = join(engine, 'contract_gate.py');
  const proposal = await readFile(join(root, proposalFile), 'utf8');
  const store = await storeRecords(instance);
  // A record this ticket published in an earlier round is REPLACED by this round's candidate in every isolated store (same
  // file), so the older stored consumer never participates; a record for this ticket under any other file is refused.
  const own = store.filter((r) => r.key === ticket);
  if (own.some((r) => r.file !== `contracts/${storeName}`)) throw new Error(`${ticket} has a published record outside ${storeName}: refusing a second consumer record`);
  const texts = Object.fromEntries(await Promise.all(upstreams.map(async (u) => [u.key, await readFile(join(instance, u.record), 'utf8')])));
  const schemas = Object.fromEntries(await Promise.all(upstreams.map(async (u) => [u.key,
    await Promise.all(u.schemas.map(async (file) => ({ file, sha256: sha256(await readFile(join(instance, file), 'utf8')) })))])));
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'msgr-sync-receipts-')));
  const scrub = (text) => text.split(tmp).join('<isolated>').split(root.replace(/\/$/, '')).join('<worktree>').split(kit.replace(/\/$/, '')).join('<gantry>');
  try {
    const gateRun = (instanceDir, key, worktree) => {
      const r = run('python3', [gate, instanceDir, key, '--worktree', worktree]);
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
    const producerOf = (u, extra) => ({ key: u.key, coverage: 'registered-store', record: u.record, sha256: sha256(texts[u.key]), schemas: schemas[u.key], ...extra });
    const iso = join(tmp, 'instance');
    await isolate(instance, iso, [[storeName, proposal]]);
    const scenarios = [], resolved = {};
    for (const u of upstreams) {
      const wt = await worktreeWith(`upstream-${u.storeName}`, u.storeName, texts[u.key]);
      resolved[u.key] = resolvePairs(iso, u.key, u.names);
      const r = gateRun(iso, u.key, wt);
      scenarios.push({ scenario: `consumed: compatible pair (published ${u.key} vs candidate consumer)`, direction: 'consumed', names: [...u.names], expectedExit: 0,
        producer: producerOf(u, { source: 'published-record' }),
        consumers: Object.fromEntries(u.names.map((n) => [n, coverage(resolved[u.key], n, proposal)])), ...r,
        pass: r.exit === 0 && u.names.every((n) => resolved[u.key][n].consumers.some((c) => c.key === ticket)
          && resolved[u.key][n].producers.includes(u.key) && r.verdict?.contracts?.some((c) => c.name === n && c.type === 'mock')) });
    }
    for (const m of upstreamMutations) {
      const u = upstreams.find((x) => x.key === m.upstream);
      const text = mutateEntry(texts[u.key], m.name, m.from, m.to);
      const r = gateRun(iso, u.key, await worktreeWith(`upstream-mutant-${scenarios.length}`, u.storeName, text));
      scenarios.push({ scenario: m.scenario, direction: 'consumed', names: [m.name], expectedExit: m.expectedExit,
        producer: { key: u.key, source: 'mutant-of-published-record', mutation: { from: m.from, to: m.to }, sha256: sha256(text), schemas: schemas[u.key] },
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
    const u0 = upstreams[0];
    const noopResolved = resolvePairs(bare, u0.key, u0.names);
    const noop = gateRun(bare, u0.key, await worktreeWith('noop', u0.storeName, texts[u0.key]));
    scenarios.push({ scenario: 'consumed: store without this consumer (rejected as a no-op, never compatibility evidence)', direction: 'consumed',
      names: [...u0.names], expectedExit: 0, countsAsEvidence: false, producer: producerOf(u0, { source: 'published-record' }),
      consumers: Object.fromEntries(u0.names.map((n) => [n, coverage(noopResolved, n, proposal)])), ...noop,
      pass: noop.exit === 0 && u0.names.every((n) => !noopResolved[n].consumers.some((c) => c.key === ticket)) });
    // The publication path itself, not a simulation of it: the REAL contract_gate.py --publish for this ticket against a
    // fresh isolated store copy (this ticket's stored record removed, so whatever is read back was written by this run),
    // then the stored record and the schema the proposal references read back from that store. The live instance store
    // is never written here; the workflow's Contracts step runs the same command against it.
    const pubIso = join(tmp, 'instance-publish');
    await isolate(instance, pubIso, [[storeName, null]]);
    const pubRun = run('python3', [gate, pubIso, ticket, '--worktree', await worktreeWith('publish', storeName, proposal), '--publish']);
    let pubVerdict = null; try { pubVerdict = JSON.parse(pubRun.stdout); } catch { pubVerdict = null; }
    const storedText = await readFile(join(pubIso, 'contracts', storeName), 'utf8').catch(() => null);
    const referenced = await Promise.all(upstreams.flatMap((u) => schemas[u.key]).map(async ({ file, sha256: want }) => {
      const text = await readFile(join(pubIso, file), 'utf8').catch(() => null);
      return { file, sha256: text === null ? null : sha256(text), resolves: text !== null, matchesProducerSchema: text !== null && sha256(text) === want };
    }));
    const publish = { command: `python3 <gantry>/.claude/skills/run-ticket-lane/engine/contract_gate.py <isolated>/<instance> ${ticket} --worktree <worktree> --publish`,
      target: 'isolated-store-copy (the live store is published only by the workflow Contracts step)',
      exit: pubRun.exit, verdict: pubVerdict && JSON.parse(scrub(JSON.stringify(pubVerdict))), stderr: scrub(pubRun.stderr).slice(0, 2000),
      storedRecord: { file: `contracts/${storeName}`, sha256: storedText === null ? null : sha256(storedText), byteIdenticalToProposal: storedText === proposal },
      referencedFiles: referenced };
    publish.published = pubRun.exit === 0 && pubVerdict?.published === true && pubVerdict?.error === false
      && publish.storedRecord.byteIdenticalToProposal && referenced.every((f) => f.matchesProducerSchema);
    const engineFiles = await Promise.all(['contract_gate.py', 'contract_checkers.py', 'lane_contracts.py'].map(async (file) =>
      ({ file, sha256: sha256(await readFile(join(engine, file), 'utf8')) })));
    return { ticket, generatedBy: 'scripts/sync-contract-receipts.mjs',
      command: 'python3 <gantry>/.claude/skills/run-ticket-lane/engine/contract_gate.py <isolated>/<instance> MSGR-7.4-IOS --worktree <upstream|mutant>',
      engine: engineFiles, assignedNames: { exposes: [...exposedNames], dependsOn: [...consumedNames] },
      consumerProposal: { record: proposalFile, sha256: sha256(proposal), publishedFormSha256: publish.storedRecord.sha256 },
      upstreamProducers: upstreams.map((x) => ({ key: x.key, record: x.record, names: x.names, sha256: sha256(texts[x.key]), schemas: schemas[x.key] })),
      downstreamConsumers: 'none owed: this ticket exposes no handoff',
      isolatedStore: { publishedRecords: store.filter((r) => r.key !== ticket), candidates: [{ record: proposalFile, as: `contracts/${storeName}` }],
        supersededByCandidate: own },
      resolved, scenarios, publish, allPass: scenarios.every((s) => s.pass) && publish.published };
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const arg = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : undefined; };
  const kit = arg('--kit') && resolve(arg('--kit')), instance = arg('--instance') && resolve(arg('--instance'));
  if (!kit || !instance || !(await stat(join(instance, 'contracts')).catch(() => null))) {
    console.error('usage: node scripts/sync-contract-receipts.mjs --kit <gantry checkout> --instance <MSGR board dir>'); process.exit(2);
  }
  const receipts = await collectSyncReceipts({ kit, instance });
  await writeFile(join(root, receiptsFile), JSON.stringify(receipts, null, 2) + '\n');
  for (const s of receipts.scenarios) console.log(`${s.pass ? 'ok' : 'FAIL'} - ${s.scenario}: exit ${s.exit} (want ${s.expectedExit})`);
  console.log(`${receipts.publish.published ? 'ok' : 'FAIL'} - publish into an isolated store copy + read-back: exit ${receipts.publish.exit}`);
  process.exit(receipts.allPass ? 0 : 1);
}
