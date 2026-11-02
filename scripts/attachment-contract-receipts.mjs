// Contract-gate receipts for MSGR-14.10-DESKTOP: `npm run contract:attachment-receipts -- --kit <gantry checkout> --instance
// <MSGR board dir>`. This ticket exposes nothing and consumes the published MSGR-5.5-IOS record (chunked-aead-v1 and
// upload-url-request), so every receipt runs the run-ticket-lane's own contract_gate.py for that UPSTREAM PRODUCER against an
// ISOLATED copy of the instance contract store (never the live store) holding this round's candidate consumer proposal
// (contracts/msgr-14-10-desktop.yaml). The producer is run unchanged (compatible), with deliberate field/wire mutations of its
// copy (each must break this consumer and name it), and against deliberate mutations of THIS consumer's requirements. A run
// against a store without this consumer is retained as a rejected no-op. Every receipt binds the exit code and verdict to
// SHA-256 hashes of the exact records checked (test/fixtures/contracts/resolve_pair.py resolves the pairs through the lane's
// own readers). Writes test/fixtures/contracts/attachment-receipts.json, which test/attachment-contract.test.mjs pins. No host
// path is retained (scrubbed to <isolated>, <worktree>, <gantry>).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mutateEntry } from './contract-receipts.mjs';

export const ticket = 'MSGR-14.10-DESKTOP';
export const proposalFile = 'contracts/msgr-14-10-desktop.yaml';
export const storeName = 'msgr-14-10-desktop.yaml';
export const receiptsFile = 'test/fixtures/contracts/attachment-receipts.json';
export const exposedNames = Object.freeze([]);
export const consumedNames = Object.freeze(['chunked-aead-v1', 'upload-url-request']);
export const upstream = Object.freeze({ key: 'MSGR-5.5-IOS', record: 'contracts/msgr-5-5-ios.yaml', storeName: 'msgr-5-5-ios.yaml', names: [...consumedNames] });

const root = fileURLToPath(new URL('../', import.meta.url));
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const wire = (field, nullable = false, optional = false) =>
  `      ${field}:\n        name: ${field}\n        nullable: ${nullable}\n        optional: ${optional}\n`;

/** Mutations of the published producer record: each must break this consumer (exit 1, naming it). */
export const upstreamMutations = Object.freeze([
  { scenario: 'chunked AEAD required-field removal (upstream producer)', name: 'chunked-aead-v1', expectedExit: 1, from: '    - chunkNonce\n', to: '' },
  { scenario: 'upload-url wire-name mismatch (upstream producer)', name: 'upload-url-request', expectedExit: 1,
    from: '      contentLength:\n        name: contentLength\n', to: '      contentLength:\n        name: size\n' },
  { scenario: 'upload-url nullable boundary (upstream producer)', name: 'upload-url-request', expectedExit: 1,
    from: '      contentLength:\n        name: contentLength\n        nullable: false\n', to: '      contentLength:\n        name: contentLength\n        nullable: true\n' },
  { scenario: 'upload-url optional boundary (upstream producer)', name: 'upload-url-request', expectedExit: 1,
    from: '        nullable: false\n        optional: false\n', to: '        nullable: false\n        optional: true\n' },
]);
/** Mutations of THIS consumer's requirements, checked against the unchanged published producer. */
export const consumerMutations = Object.freeze([
  { scenario: 'consumer renames the field it writes (candidate consumer change)', name: 'upload-url-request', expectedExit: 1,
    from: '      contentLength:\n        name: contentLength\n', to: '      contentLength:\n        name: length\n' },
  { scenario: 'consumer asserts a field the producer never publishes (unverifiable)', name: 'upload-url-request', expectedExit: 2,
    // The proposal's entry ends at its blank line, so the edit anchors on the block without its last newline.
    from: wire('contentLength').trimEnd(), to: `${wire('contentLength')}${wire('maxBytes').trimEnd()}` },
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

export async function collectAttachmentReceipts({ kit, instance }) {
  const engine = join(kit, '.claude/skills/run-ticket-lane/engine');
  const gate = join(engine, 'contract_gate.py');
  const proposal = await readFile(join(root, proposalFile), 'utf8');
  const store = await storeRecords(instance);
  if (store.some((r) => r.key === ticket)) throw new Error(`${ticket} already has a published record: label it registered-store, not a candidate`);
  const producer = await readFile(join(instance, upstream.record), 'utf8');
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'msgr-attachment-receipts-')));
  const scrub = (text) => text.split(tmp).join('<isolated>').split(root.replace(/\/$/, '')).join('<worktree>').split(kit.replace(/\/$/, '')).join('<gantry>');
  try {
    const gateRun = (instanceDir, worktree) => {
      const r = run('python3', [gate, instanceDir, upstream.key, '--worktree', worktree]);
      let verdict = null; try { verdict = JSON.parse(r.stdout); } catch { verdict = null; }
      return { exit: r.exit, verdict: verdict && JSON.parse(scrub(JSON.stringify(verdict))), stderr: scrub(r.stderr).slice(0, 2000) };
    };
    const worktreeWith = async (label, text) => {
      const wt = join(tmp, label); await mkdir(join(wt, 'contracts'), { recursive: true });
      await writeFile(join(wt, 'contracts', upstream.storeName), text); return wt;
    };
    const resolvePairs = (iso) => JSON.parse(run('python3', [join(root, 'test/fixtures/contracts/resolve_pair.py'), engine, iso, upstream.key, ...upstream.names]).stdout);
    const coverage = (resolved, name, consumerText) => resolved[name].consumers.map((c) => {
      if (c.key === ticket) return { key: c.key, coverage: 'implemented-candidate-proposal', record: proposalFile, sha256: sha256(consumerText) };
      const stored = store.find((r) => r.key === c.key);
      return { key: c.key, coverage: 'registered-store', record: stored?.file ?? null, sha256: stored?.sha256 ?? null };
    });
    const published = { key: upstream.key, source: 'published-record', record: upstream.record, sha256: sha256(producer) };
    const iso = join(tmp, 'instance');
    await isolate(instance, iso, [[storeName, proposal]]);
    const resolved = resolvePairs(iso), scenarios = [];
    const ok = gateRun(iso, await worktreeWith('upstream', producer));
    scenarios.push({ scenario: `consumed: compatible pair (published ${upstream.key} vs candidate consumer)`, direction: 'consumed', names: [...upstream.names], expectedExit: 0,
      producer: published, consumers: Object.fromEntries(upstream.names.map((n) => [n, coverage(resolved, n, proposal)])), ...ok,
      pass: ok.exit === 0 && upstream.names.every((n) => resolved[n].consumers.some((c) => c.key === ticket) && resolved[n].producers.includes(upstream.key)
        && ok.verdict?.contracts?.some((c) => c.name === n && c.type === 'mock')) });
    for (const m of upstreamMutations) {
      const text = mutateEntry(producer, m.name, m.from, m.to);
      const r = gateRun(iso, await worktreeWith(`upstream-mutant-${scenarios.length}`, text));
      scenarios.push({ scenario: m.scenario, direction: 'consumed', names: [m.name], expectedExit: m.expectedExit,
        producer: { key: upstream.key, source: 'mutant-of-published-record', mutation: { from: m.from, to: m.to }, sha256: sha256(text) },
        consumers: { [m.name]: coverage(resolved, m.name, proposal) }, ...r,
        pass: r.exit === m.expectedExit && r.verdict?.breaking === true && r.verdict?.breaking_consumers?.includes(ticket) });
    }
    for (const m of consumerMutations) {
      const text = mutateEntry(proposal, m.name, m.from, m.to);
      const mutantIso = join(tmp, `consumer-mutant-${scenarios.length}`);
      await isolate(instance, mutantIso, [[storeName, text]]);
      const r = gateRun(mutantIso, await worktreeWith(`consumer-mutant-wt-${scenarios.length}`, producer));
      const couldNotRun = r.verdict?.details?.some((d) => d.startsWith(`${m.name}: could not run`)) === true;
      scenarios.push({ scenario: m.scenario, direction: 'consumed', names: [m.name], expectedExit: m.expectedExit, producer: published,
        consumers: { [m.name]: [{ key: ticket, coverage: 'implemented-candidate-proposal', source: 'mutant-of-candidate-proposal', mutation: { from: m.from, to: m.to }, sha256: sha256(text) }] },
        ...r, pass: r.exit === m.expectedExit && (m.expectedExit === 1
          ? r.verdict?.breaking === true && r.verdict?.breaking_consumers?.includes(ticket) : couldNotRun && r.verdict?.error === true) });
    }
    // A store WITHOUT this consumer: the producer's gate exits 0 having checked nothing of ours. Never evidence.
    const bare = join(tmp, 'instance-without-consumer');
    await isolate(instance, bare, [[storeName, null]]);
    const noopResolved = resolvePairs(bare), noop = gateRun(bare, await worktreeWith('noop', producer));
    scenarios.push({ scenario: 'consumed: store without this consumer (rejected as a no-op, never compatibility evidence)', direction: 'consumed', names: [...upstream.names],
      expectedExit: 0, countsAsEvidence: false, producer: published,
      consumers: Object.fromEntries(upstream.names.map((n) => [n, coverage(noopResolved, n, proposal)])), ...noop,
      pass: noop.exit === 0 && upstream.names.every((n) => !noopResolved[n].consumers.some((c) => c.key === ticket)) });
    const engineFiles = await Promise.all(['contract_gate.py', 'contract_checkers.py', 'lane_contracts.py'].map(async (file) =>
      ({ file, sha256: sha256(await readFile(join(engine, file), 'utf8')) })));
    return { ticket, generatedBy: 'scripts/attachment-contract-receipts.mjs',
      command: 'python3 <gantry>/.claude/skills/run-ticket-lane/engine/contract_gate.py <isolated>/<instance> MSGR-5.5-IOS --worktree <upstream|mutant>',
      engine: engineFiles, assignedNames: { exposes: [...exposedNames], dependsOn: [...consumedNames] },
      consumerProposal: { record: proposalFile, sha256: sha256(proposal) },
      upstreamProducers: [{ key: upstream.key, record: upstream.record, names: upstream.names, sha256: sha256(producer) }],
      isolatedStore: { publishedRecords: store, candidates: [{ record: proposalFile, as: `contracts/${storeName}` }] },
      resolved: { [upstream.key]: resolved }, scenarios, allPass: scenarios.every((s) => s.pass) };
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const arg = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : undefined; };
  const kit = arg('--kit') && resolve(arg('--kit')), instance = arg('--instance') && resolve(arg('--instance'));
  if (!kit || !instance || !(await stat(join(instance, 'contracts')).catch(() => null))) {
    console.error('usage: node scripts/attachment-contract-receipts.mjs --kit <gantry checkout> --instance <MSGR board dir>'); process.exit(2);
  }
  const receipts = await collectAttachmentReceipts({ kit, instance });
  await writeFile(join(root, receiptsFile), JSON.stringify(receipts, null, 2) + '\n');
  for (const s of receipts.scenarios) console.log(`${s.pass ? 'ok' : 'FAIL'} - ${s.scenario}: exit ${s.exit} (want ${s.expectedExit})`);
  process.exit(receipts.allPass ? 0 : 1);
}
