import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { storeRecords, isolate, run } from '../scripts/contract-receipt-helpers.mjs';
import { collectors, digest, execute, manifest, put, repoRoot, scratch, syntheticInstance }
  from './fixtures/contracts/receipt-collector-proof.mjs';

async function fixture(t) {
  const dir = await scratch();
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('scratch directories under the worktree are gitignored, so an interrupted run is never committed', async () => {
  const dir = await scratch();
  await rm(dir, { recursive: true, force: true });
  const name = basename(dir), prefix = name.slice(0, name.lastIndexOf('-') + 1);
  assert.equal(prefix, '.receipt-collector-');
  const lines = (await readFile(join(repoRoot, '.gitignore'), 'utf8')).split('\n').map((line) => line.trim());
  assert.ok(lines.includes(`${prefix}*`), '.gitignore lists the scratch() prefix');
});

test('all ten direct collectors import the sole helper owner; reaction and pin delegate through quote', async () => {
  const implementations = [];
  for (const file of await readdir(join(repoRoot, 'scripts'))) {
    if (!file.endsWith('.mjs')) continue;
    const text = await readFile(join(repoRoot, 'scripts', file), 'utf8');
    for (const [, helper] of text.matchAll(/(?:async )?function (storeRecords|isolate|run)\(/g)) {
      implementations.push([file, helper]);
    }
  }
  assert.deepEqual(implementations.sort(), ['storeRecords', 'isolate', 'run']
    .map((helper) => ['contract-receipt-helpers.mjs', helper]).sort(), 'each helper has exactly one implementation in scripts');
  for (const { script } of collectors) {
    const text = await readFile(join(repoRoot, 'scripts', script), 'utf8');
    if (['reaction-contract-receipts.mjs', 'pin-contract-receipts.mjs'].includes(script)) {
      assert.match(text, /import \{ collectConsumerReceipts \} from '\.\/quote-contract-receipts\.mjs'/);
    } else assert.match(text, /import \{ storeRecords, isolate, run \} from '\.\/contract-receipt-helpers\.mjs'/, script);
    assert.doesNotMatch(text, /(?:async )?function (?:storeRecords|isolate|run)\(/, script);
    assert.doesNotMatch(text, /spawnSync/, script);
  }
});

test('storeRecords sorts top-level .yaml names and hashes exact UTF-8 text with the existing key extraction', async (t) => {
  const dir = await fixture(t);
  const files = { 'z.yaml': 'key: MSGR-9.1-DESKTOP\nvalue: 雪 📨\n', 'a.yaml': 'key: MSGR-1.1-DESKTOP\n',
    'b.yaml': 'key: MSGR-1.1-DESKTOP\r\n', 'c.yaml': '  key: nested-only\n',
    'd.yaml': 'key: has spaces\n', 'e.yaml': 'key: FIRST\nkey: SECOND\n' };
  for (const [file, text] of Object.entries(files)) await put(dir, `contracts/${file}`, text);
  for (const file of ['ignored.yml', 'ignored.YAML', 'ignored.json', 'schemas/nested.yaml']) {
    await put(dir, `contracts/${file}`, 'key: ignored\n');
  }
  const before = await manifest(dir);
  assert.deepEqual(await storeRecords(dir), [
    { file: 'contracts/a.yaml', key: 'MSGR-1.1-DESKTOP', sha256: digest(files['a.yaml']) },
    { file: 'contracts/b.yaml', key: 'MSGR-1.1-DESKTOP', sha256: digest(files['b.yaml']) },
    { file: 'contracts/c.yaml', key: null, sha256: digest(files['c.yaml']) },
    { file: 'contracts/d.yaml', key: null, sha256: digest(files['d.yaml']) },
    { file: 'contracts/e.yaml', key: 'FIRST', sha256: digest(files['e.yaml']) },
    { file: 'contracts/z.yaml', key: 'MSGR-9.1-DESKTOP', sha256: digest(files['z.yaml']) },
  ]);
  assert.deepEqual(await manifest(dir), before, 'record enumeration is read-only');
  await assert.rejects(storeRecords(join(dir, 'missing')), { code: 'ENOENT' });
});

test('isolate copies required input bytes and the entire contract tree before ordered overlays', async (t) => {
  const dir = await fixture(t), source = join(dir, 'source'), copy = join(dir, 'copy');
  await syntheticInstance(source, { upstreams: [] });
  await put(source, 'config.json', Buffer.from([0, 10, 13, 255]));
  await put(source, 'contracts/a.yaml', 'key: ORIGINAL\r\n');
  await put(source, 'contracts/remove.yaml', 'key: REMOVE\n');
  await put(source, 'contracts/schemas/binary.bin', Buffer.from([0, 255, 128]));
  const before = await manifest(source);
  await isolate(source, copy, [['a.yaml', 'first'], ['new.yaml', 'added'], ['remove.yaml', null],
    ['absent.yaml', null], ['a.yaml', null], ['a.yaml', 'last 雪\r\n']]);
  const expected = before.filter((r) => !['contracts/a.yaml', 'contracts/remove.yaml'].includes(r.file));
  expected.push({ file: 'contracts/a.yaml', sha256: digest('last 雪\r\n') },
    { file: 'contracts/new.yaml', sha256: digest('added') });
  expected.sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
  assert.deepEqual(await manifest(copy), expected);
  assert.deepEqual(await manifest(source), before, 'overlays never write to the source store');
  await put(copy, 'contracts/schemas/nested/unchanged.json', 'changed in copy');
  assert.deepEqual(await manifest(source), before, 'nested schemas are independent copies');
});

test('isolate rejects missing required inputs and failed overlays without touching the source', async (t) => {
  const dir = await fixture(t);
  for (const missing of ['config.json', 'impl/config.json', 'normalized/stories.yaml', 'normalized/dependencies.yaml', 'contracts']) {
    const source = join(dir, missing.replaceAll('/', '-'));
    await syntheticInstance(source, { upstreams: [] });
    await rm(join(source, missing), { recursive: true });
    const before = await manifest(source);
    await assert.rejects(isolate(source, source + '-copy', []), { code: 'ENOENT' });
    assert.deepEqual(await manifest(source), before, missing);
  }
  const source = join(dir, 'overlay-failure');
  await syntheticInstance(source, { upstreams: [] });
  const before = await manifest(source);
  await assert.rejects(isolate(source, source + '-copy', [['missing-parent/record.yaml', 'candidate']]), { code: 'ENOENT' });
  assert.deepEqual(await manifest(source), before);
});

test('run completes synchronously with literal argument arrays, UTF-8 output and exits 0, 1 and 2', async (t) => {
  const dir = await fixture(t), completed = join(dir, 'child-completed');
  const literals = ['spaces stay together', '$() `literal` ; & |', '雪 📨', '--flag', ''];
  for (const exit of [0, 1, 2]) {
    const result = run(process.execPath, ['--input-type=module', '--eval',
      "import { writeFileSync } from 'node:fs'; const [file, exit, ...args] = process.argv.slice(1); " +
      "writeFileSync(file, 'complete'); process.stdout.write(JSON.stringify(args)); process.stderr.write('é 雪'); process.exit(Number(exit));",
      '--', completed, String(exit), ...literals]);
    assert.deepEqual(result, { exit, stdout: JSON.stringify(literals), stderr: 'é 雪' });
    assert.equal(await readFile(completed, 'utf8'), 'complete', 'child exited after its effect completed');
    await rm(completed);
  }
  assert.deepEqual(run(join(dir, 'nonexistent-command'), []), { exit: null, stdout: '', stderr: '' });
});

test('run preserves exact spawn options, nullable status, partial output and empty-stream fallbacks', async () => {
  const helper = pathToFileURL(join(repoRoot, 'scripts/contract-receipt-helpers.mjs')).href;
  // Built-in mocks live in a separate Node process so they cannot affect other tests or collector proofs.
  const result = await execute(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import childProcess from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const args = ['literal', '雪'], calls = [];
    let response;
    childProcess.spawnSync = (...call) => { calls.push(call); if (response instanceof Error) throw response; return response; };
    syncBuiltinESMExports();
    const { run } = await import(${JSON.stringify(helper)});
    for (const value of [
      { status: 0, stdout: '雪', stderr: 'é' },
      { status: 1, stdout: '', stderr: '' },
      { status: 2, stdout: '', stderr: '' },
      { status: null, stdout: null, error: { code: 'ENOENT' } },
      { status: null, stdout: 'partial', stderr: null, error: { code: 'ETIMEDOUT' } },
      { status: null, stdout: '', stderr: 'signal', signal: 'SIGTERM' },
    ]) {
      response = value;
      assert.deepEqual(run('command', args), { exit: value.status, stdout: value.stdout ?? '', stderr: value.stderr ?? '' });
      const call = calls.at(-1);
      assert.equal(call[0], 'command'); assert.equal(call[1], args);
      assert.deepEqual(call[2], { encoding: 'utf8', timeout: 120000 });
    }
    response = new Error('spawn throws');
    assert.throws(() => run('command', args), /spawn throws/);
    console.log('spawn preservation complete');
  `]);
  assert.equal(result.exit, 0, result.stderr || result.error);
  assert.equal(result.stdout, 'spawn preservation complete\n');
});
