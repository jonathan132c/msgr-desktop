// Contract-gate receipts for MSGR-12.6-DESKTOP: `npm run contract:link-receipts -- --kit <gantry checkout> --instance
// <MSGR board dir>`. Runs the run-ticket-lane's own contract_gate.py against ISOLATED copies of the instance contract
// store (never the live store), in both directions:
//   - exposed (msgr-linked-device-context-v1): this round's candidate producer proposal contracts/msgr-12-6-desktop.yaml
//     against the MSGR-12.5-DESKTOP expectation fixture, plus deliberate field/wire mutations of the proposal;
//   - consumed (link-qr, provisioning-put, provisioning-plaintext): the exact published MSGR-7.2-ANDROID producer record
//     against this round's candidate consumer (this proposal), plus mutations of that producer copy AND of this
//     consumer's requirements.
// Each receipt binds the exit code and verdict to SHA-256 hashes of the exact producer/consumer records checked, labels
// each consumer's coverage (registered-store / implemented-candidate-proposal / expectation-fixture) and resolves the
// pairs through the lane's own readers. Writes test/fixtures/contracts/link-receipts.json, which
// test/link-contract.test.mjs pins to the current bytes. No host path is retained.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mutateEntry } from './contract-receipts.mjs';

export const ticket = 'MSGR-12.6-DESKTOP';
export const proposalFile = 'contracts/msgr-12-6-desktop.yaml';
export const storeName = 'msgr-12-6-desktop.yaml';
export const receiptsFile = 'test/fixtures/contracts/link-receipts.json';
export const exposedNames = Object.freeze(['msgr-linked-device-context-v1']);
export const consumedNames = Object.freeze(['link-qr', 'provisioning-put', 'provisioning-plaintext']);
export const upstream = Object.freeze({ key: 'MSGR-7.2-ANDROID', record: 'contracts/msgr-7-2-android.yaml', storeName: 'msgr-7-2-android.yaml' });
export const consumerFixtures = Object.freeze([{ key: 'MSGR-12.5-DESKTOP', coverage: 'expectation-fixture',
  file: 'test/fixtures/contracts/msgr-12-5-desktop.expectation.yaml', storeName: 'msgr-12-5-desktop.yaml' }]);

const root = fileURLToPath(new URL('../', import.meta.url));
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const wire = (field, nullable = false, optional = false) =>
  `      ${field}:\n        name: ${field}\n        nullable: ${nullable}\n        optional: ${optional}\n`;

/** Mutations of THIS ticket's producer proposal (exposed name): each must break the 12.5 expectation fixture or be unverifiable. */
export const producerMutations = Object.freeze([
  { scenario: 'context required-field removal', name: 'msgr-linked-device-context-v1', expectedExit: 1,
    from: '    - registrationId\n    - identityKeyPair\n', to: '    - identityKeyPair\n' },
  { scenario: 'context wire-name mismatch', name: 'msgr-linked-device-context-v1', expectedExit: 1,
    from: '      aci:\n        name: aci\n', to: '      aci:\n        name: accountId\n' },
  { scenario: 'context nullable boundary', name: 'msgr-linked-device-context-v1', expectedExit: 1,
    from: wire('identityKeyPair', false, true), to: wire('identityKeyPair', true, true) },
  { scenario: 'context optional boundary', name: 'msgr-linked-device-context-v1', expectedExit: 1,
    from: '      state:\n        name: state\n        nullable: false\n        optional: false\n',
    to: '      state:\n        name: state\n        nullable: false\n        optional: true\n' },
  { scenario: 'context enum boundary', name: 'msgr-linked-device-context-v1', expectedExit: 1,
    from: '        - ready-for-initial-sync\n', to: '        - ready-for-initial-sync\n        - linking\n' },
  { scenario: 'context unverifiable wire assertion', name: 'msgr-linked-device-context-v1', expectedExit: 2, from: wire('deviceAuth', false, true), to: '' },
]);
/** Mutations of the selected upstream producer record (consumed names): each must name this ticket as the broken consumer. */
export const upstreamMutations = Object.freeze([
  { scenario: 'provisioning-plaintext required-field removal (upstream producer)', name: 'provisioning-plaintext', expectedExit: 1,
    from: '    - linkCode\n', to: '' },
  { scenario: 'link-qr wire-name mismatch (upstream producer)', name: 'link-qr', expectedExit: 1,
    from: '      key:\n        name: key\n', to: '      key:\n        name: publicKey\n' },
  { scenario: 'provisioning-put nullable boundary (upstream producer)', name: 'provisioning-put', expectedExit: 1,
    from: wire('nonce'), to: wire('nonce', true) },
  { scenario: 'provisioning-plaintext optional boundary (upstream producer)', name: 'provisioning-plaintext', expectedExit: 1,
    from: wire('aci'), to: wire('aci', false, true) },
]);
/** Mutations of THIS ticket's consumer requirements: a changed consumer participates against the unchanged producer. */
export const consumerMutations = Object.freeze([
  { scenario: 'consumer requires profileKey present (candidate consumer change)', name: 'provisioning-plaintext', expectedExit: 1,
    from: wire('profileKey', false, true), to: wire('profileKey', false, false) },
  { scenario: 'consumer asserts a field the producer never publishes (unverifiable)', name: 'provisioning-plaintext', expectedExit: 2,
    from: wire('profileKey', false, true), to: wire('profileKey', false, true) + wire('deviceCredential') },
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
  for (const [file, text] of candidates) await writeFile(join(dir, 'contracts', file), text);
}
function run(command, args) {
  const r = spawnSync(command, args, { encoding: 'utf8', timeout: 120000 });
  return { exit: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

export async function collectLinkReceipts({ kit, instance }) {
  const engine = join(kit, '.claude/skills/run-ticket-lane/engine');
  const gate = join(engine, 'contract_gate.py');
  const proposal = await readFile(join(root, proposalFile), 'utf8');
  const fixtures = await Promise.all(consumerFixtures.map(async (f) => ({ ...f, text: await readFile(join(root, f.file), 'utf8') })));
  const store = await storeRecords(instance);
  if (store.some((r) => r.key === ticket)) throw new Error(`${ticket} already has a published record: receipts must name it as the stored producer`);
  for (const f of fixtures) if (store.some((r) => r.key === f.key)) throw new Error(`${f.key} is registered: label it registered-store`);
  const upstreamText = await readFile(join(instance, upstream.record), 'utf8');
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'msgr-link-receipts-')));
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
    const noConsumerLine = (name) => `${name}: no consumers in the store — nothing can break`;
    const scenarios = [];

    // Exposed direction: candidate producer proposal vs the expectation fixture.
    const iso = join(tmp, 'instance');
    await isolate(instance, iso, [[storeName, proposal], ...fixtures.map((f) => [f.storeName, f.text])]);
    const resolvedExposed = resolvePairs(iso, ticket, exposedNames);
    const exposedCoverage = (name) => resolvedExposed[name].consumers.map((c) => {
      const fixture = fixtures.find((f) => f.key === c.key);
      const stored = store.find((r) => r.key === c.key);
      return fixture ? { key: c.key, coverage: fixture.coverage, record: fixture.file, sha256: sha256(fixture.text) }
        : { key: c.key, coverage: 'registered-store', record: stored?.file ?? null, sha256: stored?.sha256 ?? null };
    });
    const compatible = gateRun(iso, ticket, root);
    scenarios.push({ scenario: 'exposed: compatible candidate pair', direction: 'exposed', names: [...exposedNames], expectedExit: 0,
      producer: { key: ticket, source: 'candidate-proposal', record: proposalFile, sha256: sha256(proposal) },
      consumers: Object.fromEntries(exposedNames.map((n) => [n, exposedCoverage(n)])), ...compatible,
      pass: compatible.exit === 0 && exposedNames.every((n) => !compatible.verdict?.details?.includes(noConsumerLine(n))
        && compatible.verdict?.contracts?.some((c) => c.name === n && c.type === 'mock')) });
    for (const m of producerMutations) {
      const text = mutateEntry(proposal, m.name, m.from, m.to);
      const r = gateRun(iso, ticket, await worktreeWith(`producer-mutant-${scenarios.length}`, storeName, text));
      const couldNotRun = r.verdict?.details?.some((d) => d.startsWith(`${m.name}: could not run`)) === true;
      scenarios.push({ scenario: m.scenario, direction: 'exposed', names: [m.name], expectedExit: m.expectedExit,
        producer: { key: ticket, source: 'mutant-of-candidate-proposal', mutation: { from: m.from, to: m.to }, sha256: sha256(text) },
        consumers: { [m.name]: exposedCoverage(m.name) }, ...r,
        pass: r.exit === m.expectedExit && (m.expectedExit === 1
          ? r.verdict?.breaking === true && consumerFixtures.every((f) => r.verdict?.breaking_consumers?.includes(f.key))
          : couldNotRun && r.verdict?.error === true) });
    }
    const bare = join(tmp, 'instance-no-consumer');
    await isolate(instance, bare, [[storeName, proposal]]);
    const noop = gateRun(bare, ticket, root);
    scenarios.push({ scenario: 'exposed: no consumer in the store (rejected as a no-op, never compatibility evidence)', direction: 'exposed',
      names: [...exposedNames], expectedExit: 0, countsAsEvidence: false,
      producer: { key: ticket, source: 'candidate-proposal', record: proposalFile, sha256: sha256(proposal) }, consumers: {}, ...noop,
      pass: noop.exit === 0 && exposedNames.every((n) => noop.verdict?.details?.includes(noConsumerLine(n))) });

    // Consumed direction: the exact selected upstream producer record vs this round's candidate consumer.
    const consumedCoverage = (resolved, name, consumerText) => resolved[name].consumers.map((c) => {
      if (c.key === ticket) return { key: c.key, coverage: 'implemented-candidate-proposal', record: proposalFile, sha256: sha256(consumerText) };
      const stored = store.find((r) => r.key === c.key);
      return { key: c.key, coverage: 'registered-store', record: stored?.file ?? null, sha256: stored?.sha256 ?? null };
    });
    const upstreamWt = await worktreeWith('upstream', upstream.storeName, upstreamText);
    const resolvedConsumed = resolvePairs(iso, upstream.key, consumedNames);
    const consumedOk = gateRun(iso, upstream.key, upstreamWt);
    scenarios.push({ scenario: 'consumed: compatible pair (published upstream producer vs candidate consumer)', direction: 'consumed',
      names: [...consumedNames], expectedExit: 0,
      producer: { key: upstream.key, source: 'published-record', record: upstream.record, sha256: sha256(upstreamText) },
      consumers: Object.fromEntries(consumedNames.map((n) => [n, consumedCoverage(resolvedConsumed, n, proposal)])), ...consumedOk,
      pass: consumedOk.exit === 0 && consumedNames.every((n) => resolvedConsumed[n].consumers.some((c) => c.key === ticket)
        && consumedOk.verdict?.contracts?.some((c) => c.name === n && c.type === 'mock')) });
    for (const m of upstreamMutations) {
      const text = mutateEntry(upstreamText, m.name, m.from, m.to);
      const r = gateRun(iso, upstream.key, await worktreeWith(`upstream-mutant-${scenarios.length}`, upstream.storeName, text));
      scenarios.push({ scenario: m.scenario, direction: 'consumed', names: [m.name], expectedExit: m.expectedExit,
        producer: { key: upstream.key, source: 'mutant-of-published-record', mutation: { from: m.from, to: m.to }, sha256: sha256(text) },
        consumers: { [m.name]: consumedCoverage(resolvedConsumed, m.name, proposal) }, ...r,
        pass: r.exit === m.expectedExit && r.verdict?.breaking === true && r.verdict?.breaking_consumers?.includes(ticket) });
    }
    for (const m of consumerMutations) {
      const text = mutateEntry(proposal, m.name, m.from, m.to);
      const mutantIso = join(tmp, `consumer-mutant-${scenarios.length}`);
      await isolate(instance, mutantIso, [[storeName, text], ...fixtures.map((f) => [f.storeName, f.text])]);
      const r = gateRun(mutantIso, upstream.key, upstreamWt);
      const couldNotRun = r.verdict?.details?.some((d) => d.startsWith(`${m.name}: could not run`)) === true;
      scenarios.push({ scenario: m.scenario, direction: 'consumed', names: [m.name], expectedExit: m.expectedExit,
        producer: { key: upstream.key, source: 'published-record', record: upstream.record, sha256: sha256(upstreamText) },
        consumers: { [m.name]: [{ key: ticket, coverage: 'implemented-candidate-proposal', source: 'mutant-of-candidate-proposal',
          mutation: { from: m.from, to: m.to }, sha256: sha256(text) }] }, ...r,
        pass: r.exit === m.expectedExit && (m.expectedExit === 1
          ? r.verdict?.breaking === true && r.verdict?.breaking_consumers?.includes(ticket) : couldNotRun && r.verdict?.error === true) });
    }
    const engineFiles = await Promise.all(['contract_gate.py', 'contract_checkers.py', 'lane_contracts.py'].map(async (file) =>
      ({ file, sha256: sha256(await readFile(join(engine, file), 'utf8')) })));
    return { ticket, generatedBy: 'scripts/link-contract-receipts.mjs',
      command: 'python3 <gantry>/.claude/skills/run-ticket-lane/engine/contract_gate.py <isolated>/<instance> <MSGR-12.6-DESKTOP|MSGR-7.2-ANDROID> --worktree <worktree|mutant>',
      engine: engineFiles, assignedNames: { exposes: [...exposedNames], dependsOn: [...consumedNames] },
      producerProposal: { record: proposalFile, sha256: sha256(proposal) },
      upstreamProducer: { key: upstream.key, record: upstream.record, sha256: sha256(upstreamText) },
      consumerFixtures: fixtures.map((f) => ({ key: f.key, coverage: f.coverage, record: f.file, sha256: sha256(f.text) })),
      isolatedStore: { publishedRecords: store, candidates: [{ record: proposalFile, as: `contracts/${storeName}` },
        ...fixtures.map((f) => ({ record: f.file, as: `contracts/${f.storeName}` }))] },
      resolved: { exposed: resolvedExposed, consumed: resolvedConsumed }, scenarios, allPass: scenarios.every((s) => s.pass) };
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const arg = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : undefined; };
  const kit = arg('--kit') && resolve(arg('--kit')), instance = arg('--instance') && resolve(arg('--instance'));
  if (!kit || !instance || !(await stat(join(instance, 'contracts')).catch(() => null))) {
    console.error('usage: node scripts/link-contract-receipts.mjs --kit <gantry checkout> --instance <MSGR board dir>'); process.exit(2);
  }
  const receipts = await collectLinkReceipts({ kit, instance });
  await writeFile(join(root, receiptsFile), JSON.stringify(receipts, null, 2) + '\n');
  for (const s of receipts.scenarios) console.log(`${s.pass ? 'ok' : 'FAIL'} - ${s.scenario}: exit ${s.exit} (want ${s.expectedExit})`);
  process.exit(receipts.allPass ? 0 : 1);
}
