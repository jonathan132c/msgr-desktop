// Contract-gate receipts for MSGR-12.12-DESKTOP: `npm run contract:delivery-receipts -- --kit <gantry checkout> --instance
// <MSGR board dir>`. This ticket exposes nothing and consumes two published contracts, so every receipt runs the
// run-ticket-lane's own contract_gate.py for an UPSTREAM PRODUCER against an ISOLATED copy of the instance contract store
// (never the live store) that holds this round's candidate consumer proposal (contracts/msgr-12-12-desktop.yaml):
//   - msgr-protocol-compatibility-v1: the exact published MSGR-1.11-SERVER record;
//   - msgr-linked-device-context-v1: the exact published MSGR-12.6-DESKTOP record.
// Each producer is run unchanged (compatible), with deliberate field/wire/nullable/optional/enum mutations of its copy
// (each must break this consumer and name it), and against deliberate mutations of THIS consumer's requirements (the
// changed consumer participates; an unverifiable assertion must be could-not-run, exit 2). A run against a store without
// this consumer is retained as a rejected no-op. The collector is the MSGR-12.5-DESKTOP one
// (scripts/prekey-contract-receipts.mjs) parameterized for this ticket. Writes test/fixtures/contracts/delivery-receipts.json,
// which test/delivery-contract.test.mjs pins. No host path is retained.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mutateEntry } from './contract-receipts.mjs';

export const ticket = 'MSGR-12.12-DESKTOP';
export const proposalFile = 'contracts/msgr-12-12-desktop.yaml';
export const storeName = 'msgr-12-12-desktop.yaml';
export const receiptsFile = 'test/fixtures/contracts/delivery-receipts.json';
export const exposedNames = Object.freeze([]);
export const consumedNames = Object.freeze(['msgr-protocol-compatibility-v1', 'msgr-linked-device-context-v1']);
export const upstreams = Object.freeze([
  { key: 'MSGR-1.11-SERVER', record: 'contracts/msgr-1-11-server.yaml', storeName: 'msgr-1-11-server.yaml', names: ['msgr-protocol-compatibility-v1'] },
  { key: 'MSGR-12.6-DESKTOP', record: 'contracts/msgr-12-6-desktop.yaml', storeName: 'msgr-12-6-desktop.yaml', names: ['msgr-linked-device-context-v1'] },
]);

const root = fileURLToPath(new URL('../', import.meta.url));
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const wire = (field, name, nullable = false, optional = false) =>
  `      ${field}:\n        name: ${name}\n        nullable: ${nullable}\n        optional: ${optional}\n`;
const compat = 'msgr-protocol-compatibility-v1', context = 'msgr-linked-device-context-v1';
const server = 'MSGR-1.11-SERVER', linker = 'MSGR-12.6-DESKTOP';

/** Mutations of the selected upstream producer records: each must break this consumer (exit 1, naming it). */
export const upstreamMutations = Object.freeze([
  { scenario: 'compat required-field removal: compat.acceptedMin (upstream producer)', upstream: server, name: compat, expectedExit: 1,
    from: '    - compat.acceptedMin\n', to: '' },
  { scenario: 'compat wire-name mismatch: acceptedMax -> maxAccepted (upstream producer)', upstream: server, name: compat, expectedExit: 1,
    from: '        name: acceptedMax\n', to: '        name: maxAccepted\n' },
  { scenario: 'compat nullable boundary: acceptedMin may be null (upstream producer)', upstream: server, name: compat, expectedExit: 1,
    from: wire('compat.acceptedMin', 'acceptedMin'), to: wire('compat.acceptedMin', 'acceptedMin', true) },
  { scenario: 'compat optional boundary: error.code may be absent (upstream producer)', upstream: server, name: compat, expectedExit: 1,
    from: '        name: code\n        nullable: false\n        optional: false\n', to: '        name: code\n        nullable: false\n        optional: true\n' },
  { scenario: 'compat enum boundary: a second error.code spelling (upstream producer)', upstream: server, name: compat, expectedExit: 1,
    from: '        - PROTOCOL_INCOMPATIBLE\n', to: '        - PROTOCOL_INCOMPATIBLE\n        - VALIDATION_FAILED\n' },
  { scenario: 'context required-field removal: deviceAuth (upstream producer)', upstream: linker, name: context, expectedExit: 1,
    from: '    - deviceAuth\n', to: '' },
  { scenario: 'context wire-name mismatch: deviceAuth -> auth (upstream producer)', upstream: linker, name: context, expectedExit: 1,
    from: '      deviceAuth:\n        name: deviceAuth\n', to: '      deviceAuth:\n        name: auth\n' },
  { scenario: 'context nullable boundary: deviceAuth may be null (upstream producer)', upstream: linker, name: context, expectedExit: 1,
    from: wire('deviceAuth', 'deviceAuth', false, true), to: wire('deviceAuth', 'deviceAuth', true, true) },
  { scenario: 'context enum boundary: a new state (upstream producer)', upstream: linker, name: context, expectedExit: 1,
    from: '        - ready-for-initial-sync\n', to: '        - ready-for-initial-sync\n        - linking\n' },
]);
/** Mutations of THIS consumer's requirements, checked against the unchanged published producers. */
export const consumerMutations = Object.freeze([
  { scenario: 'consumer nullable boundary: requires updateUrl non-null (candidate consumer change)', upstream: server, name: compat, expectedExit: 1,
    // updateUrl is the last entry of its dependsOn section, whose bounds exclude the final newline: match without it.
    from: wire('compat.updateUrl', 'updateUrl', true).slice(0, -1), to: wire('compat.updateUrl', 'updateUrl', false).slice(0, -1) },
  { scenario: 'consumer optional boundary: requires x-msgr-client present (candidate consumer change)', upstream: server, name: compat, expectedExit: 1,
    from: wire('x-msgr-client', 'x-msgr-client', false, true), to: wire('x-msgr-client', 'x-msgr-client', false, false) },
  { scenario: 'consumer renames a field it decodes (candidate consumer change)', upstream: linker, name: context, expectedExit: 1,
    from: '      state:\n        name: state\n', to: '      state:\n        name: status\n' },
  { scenario: 'consumer asserts a field the producer never publishes (unverifiable)', upstream: server, name: compat, expectedExit: 2,
    from: wire('compat.acceptedMax', 'acceptedMax'), to: wire('compat.acceptedMax', 'acceptedMax') + wire('compat.retryAfter', 'retryAfter') },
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

export async function collectDeliveryReceipts({ kit, instance }) {
  const engine = join(kit, '.claude/skills/run-ticket-lane/engine');
  const gate = join(engine, 'contract_gate.py');
  const proposal = await readFile(join(root, proposalFile), 'utf8');
  const store = await storeRecords(instance);
  // A record this ticket published in an earlier round is REPLACED by this round's candidate in every isolated store (same
  // file), so the older stored consumer never participates; it is retained as superseded, never as coverage. A record
  // for this ticket under any other file would sit beside the candidate and is refused.
  const own = store.filter((r) => r.key === ticket);
  if (own.some((r) => r.file !== `contracts/${storeName}`)) throw new Error(`${ticket} has a published record outside ${storeName}: refusing a second consumer record`);
  const texts = Object.fromEntries(await Promise.all(upstreams.map(async (u) => [u.key, await readFile(join(instance, u.record), 'utf8')])));
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'msgr-delivery-receipts-')));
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
    const iso = join(tmp, 'instance');
    await isolate(instance, iso, [[storeName, proposal]]);
    const scenarios = [], resolved = {};
    for (const u of upstreams) {
      const upstreamText = texts[u.key];
      const wt = await worktreeWith(`upstream-${u.storeName}`, u.storeName, upstreamText);
      resolved[u.key] = resolvePairs(iso, u.key, u.names);
      const r = gateRun(iso, u.key, wt);
      scenarios.push({ scenario: `consumed: compatible pair (published ${u.key} vs candidate consumer)`, direction: 'consumed', names: [...u.names], expectedExit: 0,
        producer: { key: u.key, source: 'published-record', record: u.record, sha256: sha256(upstreamText) },
        consumers: Object.fromEntries(u.names.map((n) => [n, coverage(resolved[u.key], n, proposal)])), ...r,
        pass: r.exit === 0 && u.names.every((n) => resolved[u.key][n].consumers.some((c) => c.key === ticket)
          && resolved[u.key][n].producers.includes(u.key) && r.verdict?.contracts?.some((c) => c.name === n && c.type === 'mock')) });
    }
    for (const m of upstreamMutations) {
      const u = upstreams.find((x) => x.key === m.upstream);
      const text = mutateEntry(texts[u.key], m.name, m.from, m.to);
      const r = gateRun(iso, u.key, await worktreeWith(`upstream-mutant-${scenarios.length}`, u.storeName, text));
      scenarios.push({ scenario: m.scenario, direction: 'consumed', names: [m.name], expectedExit: m.expectedExit,
        producer: { key: u.key, source: 'mutant-of-published-record', mutation: { from: m.from, to: m.to }, sha256: sha256(text) },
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
        producer: { key: u.key, source: 'published-record', record: u.record, sha256: sha256(texts[u.key]) },
        consumers: { [m.name]: [{ key: ticket, coverage: 'implemented-candidate-proposal', source: 'mutant-of-candidate-proposal',
          mutation: { from: m.from, to: m.to }, sha256: sha256(text) }] }, ...r,
        pass: r.exit === m.expectedExit && (m.expectedExit === 1
          ? r.verdict?.breaking === true && r.verdict?.breaking_consumers?.includes(ticket) : couldNotRun && r.verdict?.error === true) });
    }
    // A store WITHOUT this consumer: the compatibility producer's gate exits 0 having checked nothing of ours. Never evidence.
    const bare = join(tmp, 'instance-without-consumer');
    await isolate(instance, bare, [[storeName, null]]);
    const u0 = upstreams[0];
    const noopResolved = resolvePairs(bare, u0.key, u0.names);
    const noop = gateRun(bare, u0.key, await worktreeWith('noop', u0.storeName, texts[u0.key]));
    scenarios.push({ scenario: 'consumed: store without this consumer (rejected as a no-op, never compatibility evidence)', direction: 'consumed',
      names: [...u0.names], expectedExit: 0, countsAsEvidence: false,
      producer: { key: u0.key, source: 'published-record', record: u0.record, sha256: sha256(texts[u0.key]) },
      consumers: Object.fromEntries(u0.names.map((n) => [n, coverage(noopResolved, n, proposal)])), ...noop,
      pass: noop.exit === 0 && u0.names.every((n) => !noopResolved[n].consumers.some((c) => c.key === ticket)) });
    const engineFiles = await Promise.all(['contract_gate.py', 'contract_checkers.py', 'lane_contracts.py'].map(async (file) =>
      ({ file, sha256: sha256(await readFile(join(engine, file), 'utf8')) })));
    return { ticket, generatedBy: 'scripts/delivery-contract-receipts.mjs',
      command: 'python3 <gantry>/.claude/skills/run-ticket-lane/engine/contract_gate.py <isolated>/<instance> <MSGR-1.11-SERVER|MSGR-12.6-DESKTOP> --worktree <upstream|mutant>',
      engine: engineFiles, assignedNames: { exposes: [...exposedNames], dependsOn: [...consumedNames] },
      consumerProposal: { record: proposalFile, sha256: sha256(proposal) },
      upstreamProducers: upstreams.map((x) => ({ key: x.key, record: x.record, names: x.names, sha256: sha256(texts[x.key]) })),
      isolatedStore: { publishedRecords: store.filter((r) => r.key !== ticket), candidates: [{ record: proposalFile, as: `contracts/${storeName}` }],
        supersededByCandidate: own },
      resolved, scenarios, allPass: scenarios.every((s) => s.pass) };
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const arg = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : undefined; };
  const kit = arg('--kit') && resolve(arg('--kit')), instance = arg('--instance') && resolve(arg('--instance'));
  if (!kit || !instance || !(await stat(join(instance, 'contracts')).catch(() => null))) {
    console.error('usage: node scripts/delivery-contract-receipts.mjs --kit <gantry checkout> --instance <MSGR board dir>'); process.exit(2);
  }
  const receipts = await collectDeliveryReceipts({ kit, instance });
  await writeFile(join(root, receiptsFile), JSON.stringify(receipts, null, 2) + '\n');
  for (const s of receipts.scenarios) console.log(`${s.pass ? 'ok' : 'FAIL'} - ${s.scenario}: exit ${s.exit} (want ${s.expectedExit})`);
  process.exit(receipts.allPass ? 0 : 1);
}
