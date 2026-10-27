// Contract-gate receipts (MSGR-16.17-DESKTOP): `npm run contract:receipts -- --kit <gantry checkout> --instance
// <MSGR board dir>`. Runs the run-ticket-lane's own contract_gate.py against an ISOLATED copy of the instance
// contract store (never the live store) holding this round's exact candidate producer proposal
// (contracts/msgr-16-17-desktop.yaml) and the candidate consumer expectation fixture for MSGR-16.13-DESKTOP, then
// replays deliberate field/wire mutations of the proposal. Each receipt binds the exit code and verdict to SHA-256
// hashes of the exact producer/consumer/store records checked, and resolves the producer/name/consumer pairs through
// the lane's own readers (Lane.consumers_of / producers_of). Writes test/fixtures/contracts/receipts.json, which
// test/update-contract.test.mjs pins to the current proposal and fixture bytes. No host path is retained.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ticket = 'MSGR-16.17-DESKTOP';
export const proposalFile = 'contracts/msgr-16-17-desktop.yaml';
export const receiptsFile = 'test/fixtures/contracts/receipts.json';
/** Candidate consumers checked against the proposal: none is registered in the store, so each is an expectation fixture. */
export const consumerFixtures = Object.freeze([{ key: 'MSGR-16.13-DESKTOP', coverage: 'expectation-fixture',
  file: 'test/fixtures/contracts/msgr-16-13-desktop.expectation.yaml', storeName: 'msgr-16-13-desktop.yaml' }]);
export const assignedNames = Object.freeze(['msgr-update-manifest']);
export const preservedNames = Object.freeze(['desktop-capability-update-status', 'desktop-capability-update-install']);
export const exposedNames = Object.freeze([...preservedNames, ...assignedNames]);

const root = fileURLToPath(new URL('../', import.meta.url));
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
/** The text of one `- name: <name>` exposes entry, located exactly once. */
function entryBounds(text, name) {
  const start = text.indexOf(`\n- name: ${name}\n`);
  if (start < 0 || text.indexOf(`\n- name: ${name}\n`, start + 1) >= 0) throw new Error(`proposal must expose ${name} exactly once`);
  const ends = [text.indexOf('\n- name: ', start + 1), text.indexOf('\n\n', start + 1)].filter((i) => i > start);
  return [start, Math.min(...ends)];
}
/** Replaces `from` with `to` exactly once inside the named exposes entry; refuses a mutation that does not apply. */
export function mutateEntry(text, name, from, to) {
  const [start, end] = entryBounds(text, name);
  const section = text.slice(start, end);
  const at = section.indexOf(from);
  if (at < 0 || section.indexOf(from, at + 1) >= 0) throw new Error(`mutation target not unique in ${name}: ${JSON.stringify(from)}`);
  return text.slice(0, start) + section.slice(0, at) + to + section.slice(at + from.length) + text.slice(end);
}
const wire = (field, nullable = false, optional = false) =>
  `      ${field}:\n        name: ${field}\n        nullable: ${nullable}\n        optional: ${optional}\n`;

/** The deliberate mutations: each names its contract, its edit and the exit contract_gate.py must return. */
export const mutations = Object.freeze([
  { scenario: 'manifest required-field removal', name: 'msgr-update-manifest', expectedExit: 1, from: '    - platform\n    - notes\n', to: '    - platform\n' },
  { scenario: 'manifest wire-name mismatch', name: 'msgr-update-manifest', expectedExit: 1,
    from: '      version:\n        name: version\n', to: '      version:\n        name: releaseVersion\n' },
  { scenario: 'manifest nullable boundary', name: 'msgr-update-manifest', expectedExit: 1, from: wire('notes'), to: wire('notes', true) },
  { scenario: 'manifest optional boundary', name: 'msgr-update-manifest', expectedExit: 1, from: wire('artifact'), to: wire('artifact', false, true) },
  { scenario: 'manifest enum boundary', name: 'msgr-update-manifest', expectedExit: 1,
    from: '        - msgr-update-manifest/1\n', to: '        - msgr-update-manifest/1\n        - msgr-update-manifest/2\n' },
  { scenario: 'manifest unverifiable wire assertion', name: 'msgr-update-manifest', expectedExit: 2, from: wire('platform'), to: '' },
  { scenario: 'update.status required-field removal', name: 'desktop-capability-update-status', expectedExit: 1,
    from: '    - reason\n    - offeredVersion\n', to: '    - reason\n' },
  { scenario: 'update.status enum boundary', name: 'desktop-capability-update-status', expectedExit: 1,
    from: '        - failed\n      reason:', to: '        - failed\n        - paused\n      reason:' },
  { scenario: 'update.install required-field removal', name: 'desktop-capability-update-install', expectedExit: 1,
    from: '    - schemaVersion\n    - state\n    wire:', to: '    - schemaVersion\n    wire:' },
]);

async function storeRecords(instance) {
  const names = (await readdir(join(instance, 'contracts'))).filter((n) => n.endsWith('.yaml')).sort();
  return Promise.all(names.map(async (file) => {
    const text = await readFile(join(instance, 'contracts', file), 'utf8');
    return { file: `contracts/${file}`, key: /^key: (\S+)$/m.exec(text)?.[1] ?? null, sha256: sha256(text) };
  }));
}
/** A private copy of the instance (config, normalized stories/dependencies, the whole contract store) plus candidates. */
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

export async function collectReceipts({ kit, instance }) {
  const engine = join(kit, '.claude/skills/run-ticket-lane/engine');
  const gate = join(engine, 'contract_gate.py');
  const proposal = await readFile(join(root, proposalFile), 'utf8');
  const fixtures = await Promise.all(consumerFixtures.map(async (f) => ({ ...f, text: await readFile(join(root, f.file), 'utf8') })));
  const store = await storeRecords(instance);
  for (const f of fixtures) {
    if (store.some((r) => r.key === f.key)) throw new Error(`${f.key} now has a registered store record: label it registered-store, not a fixture`);
  }
  if (store.some((r) => r.key === ticket)) throw new Error(`${ticket} already has a published record: receipts must name it as the stored producer`);
  // realpath: the lane resolves its instance dir, so a /var -> /private/var alias must not leak a host path.
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'msgr-contract-receipts-')));
  // The worktree may live under the gantry checkout, so it is replaced first.
  const scrub = (text) => text.split(tmp).join('<isolated>').split(root.replace(/\/$/, '')).join('<worktree>').split(kit.replace(/\/$/, '')).join('<gantry>');
  try {
    const iso = join(tmp, 'instance'), bare = join(tmp, 'instance-no-consumer');
    await isolate(instance, iso, [['msgr-16-17-desktop.yaml', proposal], ...fixtures.map((f) => [f.storeName, f.text])]);
    await isolate(instance, bare, [['msgr-16-17-desktop.yaml', proposal]]);
    const resolved = JSON.parse(run('python3', [join(root, 'test/fixtures/contracts/resolve_pair.py'), engine, iso, ticket, ...exposedNames]).stdout);
    const coverage = (name) => resolved[name].consumers.map((c) => {
      const fixture = fixtures.find((f) => f.key === c.key);
      return fixture ? { key: c.key, coverage: fixture.coverage, record: fixture.file, sha256: sha256(fixture.text) }
        : { key: c.key, coverage: 'registered-store', record: store.find((r) => r.key === c.key)?.file ?? null,
          sha256: store.find((r) => r.key === c.key)?.sha256 ?? null };
    });
    const gateRun = (instanceDir, worktree) => {
      const r = run('python3', [gate, instanceDir, ticket, '--worktree', worktree]);
      let verdict = null; try { verdict = JSON.parse(r.stdout); } catch { verdict = null; }
      return { exit: r.exit, verdict: verdict && JSON.parse(scrub(JSON.stringify(verdict))), stderr: scrub(r.stderr).slice(0, 2000) };
    };
    const scenarios = [];
    const compatible = gateRun(iso, root);
    const noConsumerLine = (name) => `${name}: no consumers in the store — nothing can break`;
    scenarios.push({ scenario: 'compatible candidate pair', names: [...exposedNames], expectedExit: 0, producer: { key: ticket, source: 'candidate-proposal',
      record: proposalFile, sha256: sha256(proposal) }, consumers: Object.fromEntries(exposedNames.map((n) => [n, coverage(n)])), ...compatible,
      pass: compatible.exit === 0 && exposedNames.every((n) => !compatible.verdict?.details?.includes(noConsumerLine(n))
        && compatible.verdict?.contracts?.some((c) => c.name === n && c.type === 'mock')) });
    for (const m of mutations) {
      const text = mutateEntry(proposal, m.name, m.from, m.to);
      const wt = join(tmp, `mutant-${scenarios.length}`); await mkdir(join(wt, 'contracts'), { recursive: true });
      await writeFile(join(wt, proposalFile), text);
      const r = gateRun(iso, wt);
      const named = consumerFixtures.every((f) => r.verdict?.breaking_consumers?.includes(f.key));
      const couldNotRun = r.verdict?.details?.some((d) => d.startsWith(`${m.name}: could not run`)) === true;
      scenarios.push({ scenario: m.scenario, names: [m.name], expectedExit: m.expectedExit,
        producer: { key: ticket, source: 'mutant-of-candidate-proposal', mutation: { from: m.from, to: m.to }, sha256: sha256(text) },
        consumers: { [m.name]: coverage(m.name) }, ...r,
        pass: r.exit === m.expectedExit && (m.expectedExit === 1 ? named && r.verdict?.breaking === true : couldNotRun && r.verdict?.error === true) });
    }
    const noop = gateRun(bare, root);
    scenarios.push({ scenario: 'no consumer in the store (rejected as a no-op, never compatibility evidence)', names: [...exposedNames],
      expectedExit: 0, countsAsEvidence: false, producer: { key: ticket, source: 'candidate-proposal', record: proposalFile, sha256: sha256(proposal) },
      consumers: {}, ...noop, pass: noop.exit === 0 && exposedNames.every((n) => noop.verdict?.details?.includes(noConsumerLine(n))) });
    const engineFiles = await Promise.all(['contract_gate.py', 'contract_checkers.py', 'lane_contracts.py'].map(async (file) =>
      ({ file, sha256: sha256(await readFile(join(engine, file), 'utf8')) })));
    return { ticket, generatedBy: 'scripts/contract-receipts.mjs', command: 'python3 <gantry>/.claude/skills/run-ticket-lane/engine/contract_gate.py <isolated>/instance MSGR-16.17-DESKTOP --worktree <worktree|mutant>',
      engine: engineFiles, assignedNames, preservedNames, consumedNames: [], referencedFiles: [],
      producerProposal: { record: proposalFile, sha256: sha256(proposal) },
      consumerFixtures: fixtures.map((f) => ({ key: f.key, coverage: f.coverage, record: f.file, sha256: sha256(f.text) })),
      isolatedStore: { publishedRecords: store, candidates: [{ record: proposalFile, as: 'contracts/msgr-16-17-desktop.yaml' },
        ...fixtures.map((f) => ({ record: f.file, as: `contracts/${f.storeName}` }))] },
      registeredStoreConsumers: Object.fromEntries(exposedNames.map((n) => [n, coverage(n).filter((c) => c.coverage === 'registered-store')])),
      resolved, scenarios, allPass: scenarios.every((s) => s.pass) };
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const arg = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : undefined; };
  const kit = arg('--kit') && resolve(arg('--kit')), instance = arg('--instance') && resolve(arg('--instance'));
  if (!kit || !instance ||!(await stat(join(instance, 'contracts')).catch(() => null))) {
    console.error('usage: node scripts/contract-receipts.mjs --kit <gantry checkout> --instance <MSGR board dir>'); process.exit(2);
  }
  const receipts = await collectReceipts({ kit, instance });
  await writeFile(join(root, receiptsFile), JSON.stringify(receipts, null, 2) + '\n');
  for (const s of receipts.scenarios) console.log(`${s.pass ? 'ok' : 'FAIL'} - ${s.scenario}: exit ${s.exit} (want ${s.expectedExit})`);
  process.exit(receipts.allPass ? 0 : 1);
}
