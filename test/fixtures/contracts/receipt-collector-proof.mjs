// Test-only staging and optional real-engine comparison. Never execute collectors in the source checkout.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
export const collectors = Object.freeze([
  ['contract-receipts.mjs', 'MSGR-16.17-DESKTOP', false],
  ['link-contract-receipts.mjs', 'MSGR-12.6-DESKTOP', false],
  ['prekey-contract-receipts.mjs', 'MSGR-12.5-DESKTOP', false],
  ['delivery-contract-receipts.mjs', 'MSGR-12.12-DESKTOP', true],
  ['sync-contract-receipts.mjs', 'MSGR-12.7-DESKTOP', true],
  ['update-incompat-contract-receipts.mjs', 'MSGR-16.13-DESKTOP', true],
  ['account-sync-contract-receipts.mjs', 'MSGR-12.11-DESKTOP', true],
  ['attachment-contract-receipts.mjs', 'MSGR-14.10-DESKTOP', false],
  ['history-contract-receipts.mjs', 'MSGR-12.8-DESKTOP', true],
  ['quote-contract-receipts.mjs', 'MSGR-14.4-DESKTOP', false],
  ['reaction-contract-receipts.mjs', 'MSGR-14.5-DESKTOP', false],
  ['pin-contract-receipts.mjs', 'MSGR-14.8-DESKTOP', false],
  ['release-contract-receipts.mjs', 'MSGR-16.14-DESKTOP', false],
].map(([script, ticket, supersedes]) => ({ script, ticket, supersedes })));
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

export async function put(root, file, bytes) {
  await mkdir(join(root, file, '..'), { recursive: true });
  await writeFile(join(root, file), bytes);
}

// All scratch files live under the worktree, outside the lint/source scans. The prefix is gitignored, so
// copies an interrupted (e.g. SIGKILLed) run leaves behind are never swept up by `git add -A`.
export const scratch = async () => realpath(await mkdtemp(join(repoRoot, '.receipt-collector-')));

/** Exact recursive file manifest, including nested schemas and non-YAML bytes. */
export async function manifest(root) {
  const files = [];
  const visit = async (dir, prefix = '') => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = prefix + entry.name;
      if (entry.isDirectory()) await visit(join(dir, entry.name), name + '/');
      else files.push({ file: name, sha256: digest(await readFile(join(dir, entry.name))) });
    }
  };
  await visit(root);
  return files.sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
}

/** Completion is the child's exit, bounded by execFile's timeout; no effect is checked on a sleep. */
export function execute(command, args, options = {}) {
  return new Promise((done) => {
    execFile(command, args, { cwd: repoRoot, encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024,
      ...options }, (error, stdout, stderr) => done({
      exit: error ? (Number.isInteger(error.code) ? error.code : null) : 0,
      signal: error?.signal ?? null, error: error?.message ?? null, stdout, stderr,
    }));
  });
}

export async function metadata(collector) {
  const data = await import(pathToFileURL(join(repoRoot, 'scripts', collector.script)).href);
  const upstreams = data.upstreams ?? (data.upstream ? [data.upstream] : []);
  if (['reaction-contract-receipts.mjs', 'pin-contract-receipts.mjs'].includes(collector.script)) {
    upstreams.push((await import('../../../scripts/quote-contract-receipts.mjs')).upstream);
  }
  return { ...collector, ...data, upstreams,
    storeName: data.storeName ?? collector.ticket.toLowerCase().replaceAll('.', '-') + '.yaml' };
}

// The staged helper delegates to the exact shipped function bodies and records completion/failure as well as calls.
export function tracedHelper(source) {
  let text = source;
  const wrappers = [];
  for (const [name, asynchronous] of [['storeRecords', true], ['isolate', true], ['run', false]]) {
    const declaration = `${asynchronous ? 'async ' : ''}function ${name}(`;
    assert.ok(text.includes(`export ${declaration}`), `shared owner exports ${name}`);
    text = text.replace(`export ${declaration}`, `${asynchronous ? 'async ' : ''}function proof_${name}(`);
    wrappers.push(`export ${asynchronous ? 'async ' : ''}function ${name}(...args) {
      proofTrace('${name}', 'call', args);
      try { const result = ${asynchronous ? 'await ' : ''}proof_${name}(...args);
        proofTrace('${name}', 'return'); return result;
      } catch (error) { proofTrace('${name}', 'throw'); throw error; }
    }`);
  }
  return text + `\nimport { appendFileSync as proofAppend } from 'node:fs';
    const proofTrace = (helper, event, args) => proofAppend(process.env.RECEIPT_HELPER_TRACE,
      JSON.stringify({ helper, event, args }) + '\\n');\n` + wrappers.join('\n') + '\n';
}

/** Per-process staging count; the entrypoint suite pins that it stages one shared checkout. */
export const counters = { stagings: 0 };

export async function stageCollectors(dir, { baseline, trace = true } = {}) {
  counters.stagings += 1;
  await mkdir(join(dir, 'scripts'), { recursive: true });
  await cp(join(repoRoot, 'contracts'), join(dir, 'contracts'), { recursive: true });
  const fixtures = 'test/fixtures/contracts';
  await mkdir(join(dir, fixtures), { recursive: true });
  for (const name of await readdir(join(repoRoot, fixtures))) {
    if (name.endsWith('.yaml') || name === 'resolve_pair.py') {
      await copyFile(join(repoRoot, fixtures, name), join(dir, fixtures, name));
    }
  }
  // update-incompat binds these local vectors as well as contracts/schemas; copy their exact source bytes.
  await cp(join(repoRoot, 'test/fixtures/update'), join(dir, 'test/fixtures/update'), { recursive: true });
  // MSGR-16.14-DESKTOP binds its evidence fixture as a referenced vector the same way.
  await put(dir, 'test/fixtures/release/make-evidence.mjs', await readFile(join(repoRoot, 'test/fixtures/release/make-evidence.mjs')));
  await put(dir, 'test/fixtures/delivery/server-compat-vectors.json',
    await readFile(join(repoRoot, 'test/fixtures/delivery/server-compat-vectors.json')));
  for (const { script } of collectors) {
    let source;
    if (baseline) {
      const result = await execute('git', ['show', `${baseline}:scripts/${script}`]);
      assert.equal(result.exit, 0, `baseline ${script}: ${result.stderr || result.error}`);
      source = result.stdout;
    } else source = await readFile(join(repoRoot, 'scripts', script), 'utf8');
    await writeFile(join(dir, 'scripts', script), source);
  }
  if (!baseline) {
    const source = await readFile(join(repoRoot, 'scripts/contract-receipt-helpers.mjs'), 'utf8');
    await writeFile(join(dir, 'scripts/contract-receipt-helpers.mjs'), trace ? tracedHelper(source) : source);
  }
}

export async function syntheticInstance(dir, info) {
  for (const [file, text] of Object.entries({ 'config.json': '{}\n', 'impl/config.json': '{}\n',
    'normalized/stories.yaml': 'stories: []\n', 'normalized/dependencies.yaml': 'dependencies: []\n',
    'contracts/schemas/nested/unchanged.json': '{"unicode":"雪"}\n' })) await put(dir, file, text);
  for (const upstream of info.upstreams) {
    await put(dir, upstream.record, `key: ${upstream.key}\nexposes: []\ndependsOn: []\n`);
    for (const file of upstream.schemas ?? []) await put(dir, file, '{}\n');
  }
}

export async function launch(staged, info, instance, { kit = staged, preload, args } = {}) {
  const temp = join(staged, 'tmp');
  await mkdir(temp, { recursive: true });
  const trace = join(staged, 'helper-trace.jsonl');
  // A staged checkout may be shared across launches; each launch reads only its own helper trace.
  await rm(trace, { force: true });
  const result = await execute(process.execPath, [...(preload ? ['--import', preload] : []),
    join(staged, 'scripts', info.script), ...(args ?? ['--kit', kit, '--instance', instance])], {
    cwd: staged, env: { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp, PYTHONDONTWRITEBYTECODE: '1',
      RECEIPT_HELPER_TRACE: trace },
  });
  const calls = (await readFile(trace, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  })).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { ...result, trace: calls, remainingTemp: await readdir(temp) };
}

/** Each entrypoint gets independent input bytes, even if an earlier invocation failed or mutated its source. */
export async function launchSnapshot(staged, info, source, copy, options) {
  await cp(source, copy, { recursive: true });
  const sourceBefore = await manifest(copy);
  const result = await launch(staged, info, copy, options);
  return { ...result, sourceBefore, sourceAfter: await manifest(copy) };
}

/** Keep only this pair's published upstreams and (where supported) its superseded consumer. Copy every schema. */
async function snapshot(instance, dir, info) {
  for (const file of ['config.json', 'impl/config.json', 'normalized/stories.yaml', 'normalized/dependencies.yaml']) {
    await put(dir, file, await readFile(join(instance, file)));
  }
  await cp(join(instance, 'contracts'), join(dir, 'contracts'), { recursive: true });
  const retained = new Set(info.upstreams.map((u) => u.storeName));
  if (info.supersedes) retained.add(info.storeName);
  const selection = [];
  for (const name of (await readdir(join(dir, 'contracts'))).filter((n) => n.endsWith('.yaml')).sort()) {
    const keep = retained.has(name);
    selection.push({ file: `contracts/${name}`, retained: keep,
      reason: keep ? 'selected published upstream or superseded consumer' : 'outside selected collector pair' });
    if (!keep) await rm(join(dir, 'contracts', name));
  }
  return selection;
}

async function sourceManifest(instance) {
  const files = ['config.json', 'impl/config.json', 'normalized/stories.yaml', 'normalized/dependencies.yaml'];
  return [...await Promise.all(files.map(async (file) => ({ file, sha256: digest(await readFile(join(instance, file))) }))),
    ...(await manifest(join(instance, 'contracts'))).map((row) => ({ ...row, file: `contracts/${row.file}` }))];
}

function assertSuccessful(result, receipts) {
  assert.equal(result.exit, 0, result.stderr || result.error || result.stdout);
  assert.deepEqual(result.remainingTemp, [], 'collector cleaned its temporary stores');
  assert.equal(receipts.allPass, true, 'all expected compatibility, breaking and unverifiable cases ran');
  assert.ok(receipts.scenarios.some((s) => s.expectedExit === 0 && s.countsAsEvidence !== false && s.pass));
  for (const exit of [1, 2]) assert.ok(receipts.scenarios.some((s) => s.expectedExit === exit && s.exit === exit && s.pass));
  assert.ok(receipts.scenarios.some((s) => s.countsAsEvidence === false && s.pass), 'no-op is labelled non-evidence');
  if (receipts.publish) assert.equal(receipts.publish.published, true, 'isolated publication and schema read-back');
}

/** Optional integration proof: missing Python/engine/baseline data is incomplete, never a successful skip. */
export async function compareCollectors({ kit, instance, baseline }) {
  const report = { baseline, complete: false, comparisons: [] };
  const tmp = await scratch();
  try {
    report.sourceBefore = await sourceManifest(instance);
    const oldRoot = join(tmp, 'baseline'), newRoot = join(tmp, 'candidate');
    await stageCollectors(oldRoot, { baseline });
    await stageCollectors(newRoot);
    for (const collector of collectors) {
      const info = await metadata(collector), dir = join(tmp, info.ticket);
      const comparison = { script: info.script, complete: false };
      report.comparisons.push(comparison);
      try {
        comparison.selection = await snapshot(instance, dir, info);
        comparison.sourceBefore = await manifest(dir);
        const results = [], receipts = [];
        for (const [label, staged] of [['baseline', oldRoot], ['candidate', newRoot]]) {
          await rm(join(staged, info.receiptsFile), { force: true });
          await rm(join(staged, 'helper-trace.jsonl'), { force: true });
          const result = await launchSnapshot(staged, info, dir, join(tmp, `${info.ticket}-${label}-source`), { kit });
          results.push(result);
          receipts.push(await readFile(join(staged, info.receiptsFile), 'utf8').then(JSON.parse).catch((error) => ({ readError: error.message })));
          // Retain each completed invocation even if staging or reading the next invocation fails.
          comparison[label] = { result, receipts: receipts.at(-1) };
        }
        comparison.sourceAfter = await manifest(dir);
        assert.deepEqual(comparison.sourceAfter, comparison.sourceBefore, 'private source snapshot is immutable');
        // Matching unexpected failures are incomplete. Compare all receipt fields, hashes, ordering and CLI output.
        for (let i = 0; i < 2; i++) {
          assert.deepEqual(results[i].sourceBefore, comparison.sourceBefore, 'each invocation receives identical snapshot bytes');
          assert.deepEqual(results[i].sourceAfter, results[i].sourceBefore, 'each invocation preserves its source, including failures');
          assertSuccessful(results[i], receipts[i]);
        }
        assert.deepEqual(receipts[1], receipts[0]);
        assert.equal(results[1].stdout, results[0].stdout);
        assert.equal(results[1].stderr, results[0].stderr);
        for (const helper of ['storeRecords', 'isolate', 'run']) {
          assert.ok(results[1].trace.some((r) => r.helper === helper && r.event === 'return'), `${info.script} executes ${helper}`);
        }
        comparison.complete = true;
      } catch (error) { comparison.error = error.stack; }
    }
  } catch (error) { report.error = error.stack; }
  finally {
    try {
      report.sourceAfter = await sourceManifest(instance);
      assert.deepEqual(report.sourceAfter, report.sourceBefore, 'published board remains immutable');
    } catch (error) { report.error = error.stack; }
    await rm(tmp, { recursive: true, force: true });
  }
  // Scrub host/staging paths in diagnostics and traces only; receipt equality above is exact.
  const scrub = (value) => JSON.parse(JSON.stringify(value).split(tmp).join('<staging>')
    .split(repoRoot.replace(/\/$/, '')).join('<worktree>').split(kit).join('<gantry>').split(instance).join('<source-instance>'));
  report.complete = !report.error && report.comparisons.length === collectors.length && report.comparisons.every((r) => r.complete);
  return scrub(report);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const arg = (flag) => { const at = process.argv.indexOf(flag); return at < 0 ? undefined : process.argv[at + 1]; };
  const kit = arg('--kit'), instance = arg('--instance'), baseline = arg('--baseline');
  if (!kit || !instance || !/^[a-f0-9]{40}$/.test(baseline ?? '')) {
    console.error('usage: node test/fixtures/contracts/receipt-collector-proof.mjs --kit <gantry> --instance <board> --baseline <commit-sha>');
    process.exitCode = 2;
  } else {
    const report = await compareCollectors({ kit: resolve(kit), instance: resolve(instance), baseline });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.complete ? 0 : 1;
  }
}
