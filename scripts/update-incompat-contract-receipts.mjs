// Contract-gate receipts for MSGR-16.13-DESKTOP: `npm run contract:update-incompat-receipts -- --kit <gantry checkout>
// --instance <MSGR board dir>`. This ticket exposes nothing and consumes published contracts, so every receipt runs the
// run-ticket-lane's own contract_gate.py for an UPSTREAM PRODUCER against an ISOLATED copy of the instance contract store
// (never the live store) that holds this round's candidate consumer proposal (contracts/msgr-16-13-desktop.yaml):
//   - msgr-protocol-compatibility-v1: the exact published MSGR-1.11-SERVER record;
//   - msgr-update-manifest, desktop-capability-update-status, desktop-capability-update-install: the exact published
//     MSGR-16.17-DESKTOP record.
// Each producer is run unchanged (compatible), with deliberate field/wire/nullable/optional/enum mutations of its copy (each
// must break this consumer and name it), and against deliberate mutations of THIS consumer's requirements (the changed
// consumer participates; an unverifiable assertion must be could-not-run, exit 2). A run against a store without this
// consumer is retained as a rejected no-op. The collector is scripts/delivery-contract-receipts.mjs (MSGR-12.12-DESKTOP)
// parameterized for this ticket. Writes test/fixtures/contracts/update-incompat-receipts.json, which
// test/update-incompat-contract.test.mjs pins. The receipt also binds the referenced schemas: every `vectors` path of the
// candidate proposal and of each published producer record, hashed (referencedSchemas; per compatible pair, schemas). No host path is retained. Publication (contract_gate.py --publish) is the lane's.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mutateEntry } from './contract-receipts.mjs';

export const ticket = 'MSGR-16.13-DESKTOP';
export const proposalFile = 'contracts/msgr-16-13-desktop.yaml';
export const storeName = 'msgr-16-13-desktop.yaml';
export const receiptsFile = 'test/fixtures/contracts/update-incompat-receipts.json';
export const exposedNames = Object.freeze([]);
const compat = 'msgr-protocol-compatibility-v1', manifest = 'msgr-update-manifest';
const status = 'desktop-capability-update-status', install = 'desktop-capability-update-install';
export const consumedNames = Object.freeze([compat, manifest, status, install]);
export const upstreams = Object.freeze([
  { key: 'MSGR-1.11-SERVER', record: 'contracts/msgr-1-11-server.yaml', storeName: 'msgr-1-11-server.yaml', names: [compat] },
  { key: 'MSGR-16.17-DESKTOP', record: 'contracts/msgr-16-17-desktop.yaml', storeName: 'msgr-16-17-desktop.yaml', names: [manifest, status, install] },
]);

const root = fileURLToPath(new URL('../', import.meta.url));
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const wire = (field, name, nullable = false, optional = false) =>
  `      ${field}:\n        name: ${name}\n        nullable: ${nullable}\n        optional: ${optional}\n`;
const server = 'MSGR-1.11-SERVER', updater = 'MSGR-16.17-DESKTOP';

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
  { scenario: 'manifest required-field removal: notes (upstream producer)', upstream: updater, name: manifest, expectedExit: 1,
    from: '    - platform\n    - notes\n', to: '    - platform\n' },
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
/** Mutations of THIS consumer's requirements, checked against the unchanged published producers. */
export const consumerMutations = Object.freeze([
  { scenario: 'consumer nullable boundary: requires updateUrl non-null (candidate consumer change)', upstream: server, name: compat, expectedExit: 1,
    // updateUrl is the last entry of its dependsOn section, whose bounds exclude the final newline: match without it.
    from: wire('compat.updateUrl', 'updateUrl', true).slice(0, -1), to: wire('compat.updateUrl', 'updateUrl', false).slice(0, -1) },
  { scenario: 'consumer optional boundary: requires x-msgr-client present (candidate consumer change)', upstream: server, name: compat, expectedExit: 1,
    from: wire('x-msgr-client', 'x-msgr-client', false, true), to: wire('x-msgr-client', 'x-msgr-client', false, false) },
  { scenario: 'consumer renames a manifest field it reads (candidate consumer change)', upstream: updater, name: manifest, expectedExit: 1,
    from: '      version:\n        name: version\n', to: '      version:\n        name: releaseVersion\n' },
  { scenario: 'consumer asserts a field the producer never publishes (unverifiable)', upstream: server, name: compat, expectedExit: 2,
    from: wire('compat.acceptedMax', 'acceptedMax'), to: wire('compat.acceptedMax', 'acceptedMax') + wire('compat.retryAfter', 'retryAfter') },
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
// Hash the referenced schema bytes that stood behind the checked pair. A path from another repository's record cannot be read
// here, so it is retained unbound (sha256 null) and fails schemasBound rather than being skipped or guessed.
async function bindSchemas(referencedBy, record, text) {
  const local = referencedBy.endsWith(`-${repoTag}`);
  return Promise.all(referencedVectors(text).map(async (file) => {
    const bytes = local ? await readFile(join(root, file), 'utf8').catch(() => null) : null;
    return { referencedBy, record, file, resolvedIn: local ? 'worktree' : 'unresolvable-other-repo', sha256: bytes === null ? null : sha256(bytes) };
  }));
}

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

export async function collectUpdateIncompatReceipts({ kit, instance }) {
  const engine = join(kit, '.claude/skills/run-ticket-lane/engine');
  const gate = join(engine, 'contract_gate.py');
  const proposal = await readFile(join(root, proposalFile), 'utf8');
  const store = await storeRecords(instance);
  // A record this ticket published in an earlier round is REPLACED by this round's candidate in every isolated store (same
  // file), so the older stored consumer never participates; it is retained as superseded, never as coverage.
  const own = store.filter((r) => r.key === ticket);
  if (own.some((r) => r.file !== `contracts/${storeName}`)) throw new Error(`${ticket} has a published record outside ${storeName}: refusing a second consumer record`);
  const texts = Object.fromEntries(await Promise.all(upstreams.map(async (u) => [u.key, await readFile(join(instance, u.record), 'utf8')])));
  const consumerSchemas = await bindSchemas(ticket, proposalFile, proposal);
  const producerSchemas = Object.fromEntries(await Promise.all(upstreams.map(async (u) => [u.key, await bindSchemas(u.key, u.record, texts[u.key])])));
  const referencedSchemas = [...consumerSchemas, ...upstreams.flatMap((u) => producerSchemas[u.key])];
  const pairSchemas = (key) => [...consumerSchemas, ...producerSchemas[key]].map(({ referencedBy, file, sha256: digest }) => ({ referencedBy, file, sha256: digest }));
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'msgr-update-incompat-receipts-')));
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
        consumers: Object.fromEntries(u.names.map((n) => [n, coverage(resolved[u.key], n, proposal)])),
        schemas: pairSchemas(u.key), ...r,
        pass: r.exit === 0 && pairSchemas(u.key).every((s) => s.sha256 !== null) && u.names.every((n) => resolved[u.key][n].consumers.some((c) => c.key === ticket)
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
    // A store WITHOUT this consumer: each producer's gate exits 0 having checked nothing of ours. Never evidence.
    const bare = join(tmp, 'instance-without-consumer');
    await isolate(instance, bare, [[storeName, null]]);
    for (const u of upstreams) {
      const noopResolved = resolvePairs(bare, u.key, u.names);
      const noop = gateRun(bare, u.key, await worktreeWith(`noop-${u.storeName}`, u.storeName, texts[u.key]));
      scenarios.push({ scenario: `consumed: store without this consumer, ${u.key} (rejected as a no-op, never compatibility evidence)`, direction: 'consumed',
        names: [...u.names], expectedExit: 0, countsAsEvidence: false,
        producer: { key: u.key, source: 'published-record', record: u.record, sha256: sha256(texts[u.key]) },
        consumers: Object.fromEntries(u.names.map((n) => [n, coverage(noopResolved, n, proposal)])), ...noop,
        pass: noop.exit === 0 && u.names.every((n) => !noopResolved[n].consumers.some((c) => c.key === ticket)) });
    }
    const engineFiles = await Promise.all(['contract_gate.py', 'contract_checkers.py', 'lane_contracts.py'].map(async (file) =>
      ({ file, sha256: sha256(await readFile(join(engine, file), 'utf8')) })));
    return { ticket, generatedBy: 'scripts/update-incompat-contract-receipts.mjs',
      command: 'python3 <gantry>/.claude/skills/run-ticket-lane/engine/contract_gate.py <isolated>/<instance> <MSGR-1.11-SERVER|MSGR-16.17-DESKTOP> --worktree <upstream|mutant>',
      engine: engineFiles, assignedNames: { exposes: [...exposedNames], dependsOn: [compat, manifest] }, consumedNames: [...consumedNames],
      consumerProposal: { record: proposalFile, sha256: sha256(proposal) },
      upstreamProducers: upstreams.map((x) => ({ key: x.key, record: x.record, names: x.names, sha256: sha256(texts[x.key]) })),
      referencedSchemas, schemasBound: referencedSchemas.every((s) => s.sha256 !== null),
      isolatedStore: { publishedRecords: store.filter((r) => r.key !== ticket), candidates: [{ record: proposalFile, as: `contracts/${storeName}` }],
        supersededByCandidate: own },
      resolved, scenarios, allPass: referencedSchemas.every((s) => s.sha256 !== null) && scenarios.every((s) => s.pass) };
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const arg = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : undefined; };
  const kit = arg('--kit') && resolve(arg('--kit')), instance = arg('--instance') && resolve(arg('--instance'));
  if (!kit || !instance || !(await stat(join(instance, 'contracts')).catch(() => null))) {
    console.error('usage: node scripts/update-incompat-contract-receipts.mjs --kit <gantry checkout> --instance <MSGR board dir>'); process.exit(2);
  }
  const receipts = await collectUpdateIncompatReceipts({ kit, instance });
  await writeFile(join(root, receiptsFile), JSON.stringify(receipts, null, 2) + '\n');
  for (const s of receipts.scenarios) console.log(`${s.pass ? 'ok' : 'FAIL'} - ${s.scenario}: exit ${s.exit} (want ${s.expectedExit})`);
  process.exit(receipts.allPass ? 0 : 1);
}
