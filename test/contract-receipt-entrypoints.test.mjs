import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { collectors, counters, launch, launchSnapshot, manifest, metadata, put, scratch, stageCollectors,
  syntheticInstance } from './fixtures/contracts/receipt-collector-proof.mjs';

// The staged checkout takes no collector argument, so every collector test shares ONE staging per file
// (top-level tests run sequentially); each collector keeps its own synthetic instance and preload files.
let shared;
const stagedOnce = () => shared ??= scratch().then(async (root) => {
  await stageCollectors(join(root, 'checkout'));
  return root;
});
after(async () => {
  if (shared) await rm(await shared, { recursive: true, force: true });
  assert.equal(counters.stagings, shared ? 1 : 0, 'the collector checkout is staged once per file');
});

for (const collector of collectors) test(`${collector.script}: real CLI guards, shared delegation and resolver failure cleanup`, async (t) => {
  const root = await stagedOnce(), staged = join(root, 'checkout');
  const dir = join(root, collector.ticket), instance = join(dir, 'instance');
  const info = await metadata(collector);
  await syntheticInstance(instance, info);

  await t.test('missing arguments exit 2 with usage and no new receipt', async () => {
    const before = await manifest(instance);
    const result = await launch(staged, info, instance, { args: [] });
    assert.equal(result.exit, 2, result.stderr || result.error);
    assert.match(result.stderr, /usage: node scripts\//);
    assert.deepEqual(result.trace, []);
    assert.deepEqual(result.remainingTemp, []);
    assert.deepEqual(await manifest(instance), before);
    await assert.rejects(readFile(join(staged, info.receiptsFile)), { code: 'ENOENT' });
  });

  await t.test('published record guard executes storeRecords and refuses an incorrectly labelled duplicate', async () => {
    // Superseding collectors accept their canonical filename, so exercise their distinct duplicate-file guard.
    await put(instance, 'contracts/duplicate-own.yaml', `key: ${info.ticket}\nexposes: []\ndependsOn: []\n`);
    const before = await manifest(instance);
    const result = await launch(staged, info, instance);
    assert.equal(result.exit, 1, result.stderr || result.error);
    assert.match(result.stderr, info.supersedes ? /published record outside/ : /already has a published record/);
    assert.deepEqual(result.trace.map(({ helper, event }) => [helper, event]), [['storeRecords', 'call'], ['storeRecords', 'return']]);
    assert.deepEqual(result.remainingTemp, []);
    assert.deepEqual(await manifest(instance), before);
    await assert.rejects(readFile(join(staged, info.receiptsFile)), { code: 'ENOENT' });
    await rm(join(instance, 'contracts/duplicate-own.yaml'));
  });

  if (info.consumerFixtures?.length) await t.test('registered consumer cannot be relabelled as an expectation fixture', async () => {
    const consumer = info.consumerFixtures[0];
    await put(instance, `contracts/${consumer.storeName}`, `key: ${consumer.key}\nexposes: []\ndependsOn: []\n`);
    const before = await manifest(instance);
    const result = await launch(staged, info, instance);
    assert.equal(result.exit, 1, result.stderr || result.error);
    assert.match(result.stderr, /label it registered-store/);
    assert.deepEqual(result.trace.map(({ helper, event }) => [helper, event]), [['storeRecords', 'call'], ['storeRecords', 'return']]);
    assert.deepEqual(result.remainingTemp, []);
    assert.deepEqual(await manifest(instance), before);
    await assert.rejects(readFile(join(staged, info.receiptsFile)), { code: 'ENOENT' });
    await rm(join(instance, 'contracts', consumer.storeName));
  });

  await t.test('controlled subprocess failure follows real isolation/run paths and cleans without writing success', async () => {
    if (info.supersedes) {
      await put(instance, `contracts/${info.storeName}`, `key: ${info.ticket}\noldConsumer: superseded\n`);
    }
    const preload = join(dir, 'subprocess-failure.mjs');
    await put(dir, 'subprocess-failure.mjs', `
      import childProcess from 'node:child_process';
      import { appendFileSync } from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      childProcess.spawnSync = (command, args, options) => {
        appendFileSync(${JSON.stringify(join(dir, 'spawn-calls.jsonl'))}, JSON.stringify({ command, args, options }) + '\\n');
        return { status: 2, stdout: 'controlled resolver failure', stderr: 'controlled subprocess error' };
      };
      syncBuiltinESMExports();
    `);
    const before = await manifest(instance);
    const result = await launch(staged, info, instance, { preload });
    assert.equal(result.exit, 1, result.stderr || result.error);
    assert.match(result.stderr, /SyntaxError/);
    for (const helper of ['storeRecords', 'isolate', 'run']) {
      assert.ok(result.trace.some((r) => r.helper === helper && r.event === 'return'), `${info.script} completed ${helper}`);
    }
    if (['contract-receipts.mjs', 'link-contract-receipts.mjs'].includes(info.script)) {
      const overlays = result.trace.filter((r) => r.helper === 'isolate' && r.event === 'call').flatMap((r) => r.args[2]);
      assert.ok(overlays.length > 0);
      assert.ok(overlays.every(([, text]) => typeof text === 'string'), 'base and link retain text-only candidates');
    }
    if (info.supersedes) {
      assert.ok(result.trace.some((r) => r.helper === 'isolate' && r.event === 'call'
        && r.args[2].some(([file, text]) => file === info.storeName && !text.includes('oldConsumer: superseded'))),
      'the canonical stored consumer is accepted and overlaid with the candidate');
    }
    const spawnCalls = (await readFile(join(dir, 'spawn-calls.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(spawnCalls.length, 1, 'resolver failure prevents later gate commands');
    assert.equal(spawnCalls[0].command, 'python3');
    assert.match(spawnCalls[0].args[0], /resolve_pair\.py$/);
    assert.deepEqual(spawnCalls[0].options, { encoding: 'utf8', timeout: 120000 });
    assert.deepEqual(result.remainingTemp, [], 'collector finally removed every isolated store');
    assert.deepEqual(await manifest(instance), before, 'source bytes survive the controlled failure');
    await assert.rejects(readFile(join(staged, info.receiptsFile)), { code: 'ENOENT' });
  });
  assert.deepEqual(await readdir(join(staged, 'tmp')), []);
});

test('comparison input copies remain independent and record a failed entrypoint source mutation', async (t) => {
  const dir = await scratch(), staged = join(dir, 'checkout'), source = join(dir, 'source');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await syntheticInstance(source, { upstreams: [] });
  const before = await manifest(source);
  await put(staged, 'scripts/mutate-source.mjs', `
    import { writeFile } from 'node:fs/promises';
    import { join } from 'node:path';
    const instance = process.argv[process.argv.indexOf('--instance') + 1];
    await writeFile(join(instance, 'config.json'), 'changed by failed entrypoint');
    process.exitCode = 1;
  `);
  await put(staged, 'scripts/read-source.mjs', `
    import { readFile } from 'node:fs/promises';
    import { join } from 'node:path';
    const instance = process.argv[process.argv.indexOf('--instance') + 1];
    process.stdout.write(await readFile(join(instance, 'config.json'), 'utf8'));
  `);
  const failed = await launchSnapshot(staged, { script: 'mutate-source.mjs' }, source, join(dir, 'baseline-source'));
  assert.equal(failed.exit, 1, failed.stderr || failed.error);
  assert.deepEqual(failed.sourceBefore, before);
  assert.notDeepEqual(failed.sourceAfter, before, 'failure evidence includes the changed source bytes');
  const next = await launchSnapshot(staged, { script: 'read-source.mjs' }, source, join(dir, 'candidate-source'));
  assert.equal(next.exit, 0, next.stderr || next.error);
  assert.equal(next.stdout, '{}\n', 'the next entrypoint receives original input');
  assert.deepEqual(next.sourceBefore, before);
  assert.deepEqual(next.sourceAfter, before);
  assert.deepEqual(await manifest(source), before);
});
