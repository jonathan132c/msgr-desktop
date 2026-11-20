// MSGR-16.17-DESKTOP: the release update configuration seam. The build step (scripts/release-config.mjs
// writeReleaseConfig, run by `npm run build`) writes dist/release-config.json; the app reads it with
// loadReleaseConfig() and composes its updater with composeUpdater() (src/main/main.ts). These tests drive exactly
// those production functions: a configured FIXTURE build (test signer, fixture feed) reaches a verified offer, and a
// missing or invalid file is an explicit unconfigured updater that never touches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeUpdater, loadReleaseConfig, parseReleaseConfig, releaseConfigFile, releaseConfigFormat, releaseSchedule }
  from '../dist/main/release-config.js';
import { writeReleaseConfig } from '../scripts/release-config.mjs';
import { currentVersion, feedUrl, platform, stranger, trusted, updateCases } from './fixtures/update/make-fixtures.mjs';
import { fakeTimer, fixtureFetch } from './fixtures/update/run-case.mjs';

const trustedCase = updateCases().find((c) => c.name === 'trusted');
const fixtureConfig = { format: releaseConfigFormat, trustRoot: trusted.trustRoot, feedUrl };
const staged = { write: async (file) => `/staged/${file}`, discard: async () => {} };
const compose = (release, requests = [], timer = fakeTimer()) => composeUpdater(release,
  { currentVersion, platform, fetch: fixtureFetch(trustedCase, requests), stage: staged, install: async () => {}, timer: timer.port });
async function withDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-release-config-'));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

test('a configured fixture build: the build step writes the file the app loads, and the composed updater verifies an offer', async () => {
  await withDir(async (dir) => {
    const source = join(dir, 'operator-release.json');
    await writeFile(source, JSON.stringify(fixtureConfig));
    assert.deepEqual(await writeReleaseConfig({ source, outDir: dir }), { status: 'configured' });
    const release = loadReleaseConfig(join(dir, releaseConfigFile));
    assert.deepEqual(release, { state: 'configured', trustRoot: trusted.trustRoot, feedUrl });
    const requests = []; const timer = fakeTimer();
    const updater = compose(release, requests, timer);
    assert.equal(updater.snapshot().state, 'idle');
    updater.start();
    assert.deepEqual([...timer.pending.values()].map((e) => e.ms), [releaseSchedule.firstCheckMs], 'the release schedule drives the first check');
    const fired = await timer.fire();
    assert.equal(fired.state, 'ready'); assert.equal(fired.offeredVersion, '1.1.0'); assert.deepEqual(requests, ['feed', 'artifact']);
    assert.deepEqual([...timer.pending.values()].map((e) => e.ms), [releaseSchedule.intervalMs]);
    updater.stop();
  });
});
test('a configured build trusts only its configured root: a fixture offer signed by another key is refused', async () => {
  const release = parseReleaseConfig(Buffer.from(JSON.stringify({ ...fixtureConfig, trustRoot: stranger.trustRoot })));
  assert.equal(release.state, 'configured');
  const snap = await compose(release).check();
  assert.deepEqual(snap, { state: 'failed', reason: 'verification', offeredVersion: '', notes: '' });
});
test('a missing configuration file is an explicit unconfigured updater with no schedule and no network request', async () => {
  await withDir(async (dir) => {
    assert.deepEqual(await writeReleaseConfig({ source: null, outDir: dir }), { status: 'unconfigured' });
    assert.deepEqual(await readdir(dir), [], 'an unconfigured build writes no file');
    const release = loadReleaseConfig(join(dir, releaseConfigFile));
    assert.deepEqual(release, { state: 'unconfigured', reason: 'missing' });
    const requests = []; const timer = fakeTimer();
    const updater = compose(release, requests, timer);
    updater.start();
    assert.equal(timer.pending.size, 0); assert.equal(updater.scheduled(), false);
    assert.equal((await updater.check()).state, 'unconfigured'); assert.deepEqual(requests, []);
  });
});
test('invalid configurations are refused by the build step and are unconfigured at launch (no network request)', async () => {
  const privatePem = trusted.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const invalid = [
    ['not JSON', 'nope'], ['array', '[]'], ['empty', ''], ['wrong format', JSON.stringify({ ...fixtureConfig, format: 'other/1' })],
    ['extra key', JSON.stringify({ ...fixtureConfig, channel: 'beta' })], ['missing feed', JSON.stringify({ format: releaseConfigFormat, trustRoot: trusted.trustRoot })],
    ['http feed', JSON.stringify({ ...fixtureConfig, feedUrl: 'http://updates.msgr.invalid/feed.json' })],
    ['feed with credentials', JSON.stringify({ ...fixtureConfig, feedUrl: 'https://user:pass@updates.msgr.invalid/feed.json' })],
    ['non-canonical feed', JSON.stringify({ ...fixtureConfig, feedUrl: 'HTTPS://updates.msgr.invalid/feed.json' })],
    ['private key as trust root', JSON.stringify({ ...fixtureConfig, trustRoot: privatePem })],
    // MSGR-11.55-DESKTOP: the stored trust root is the input string, so it must be exactly one public-key PEM block.
    ['public key with an appended private key', JSON.stringify({ ...fixtureConfig, trustRoot: trusted.trustRoot + privatePem })],
    ['public key with trailing text', JSON.stringify({ ...fixtureConfig, trustRoot: `${trusted.trustRoot}not part of the key\n` })],
    ['two public keys', JSON.stringify({ ...fixtureConfig, trustRoot: trusted.trustRoot + stranger.trustRoot })],
    ['not a key', JSON.stringify({ ...fixtureConfig, trustRoot: '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n' })],
    ['null trust root', JSON.stringify({ ...fixtureConfig, trustRoot: null })], ['oversize', ' '.repeat(16385)],
  ];
  await withDir(async (dir) => {
    for (const [name, text] of invalid) {
      const source = join(dir, 'operator-release.json');
      await writeFile(source, text);
      assert.deepEqual(parseReleaseConfig(Buffer.from(text)), { state: 'unconfigured', reason: 'invalid' }, name);
      const out = join(dir, 'out'); await rm(out, { recursive: true, force: true }); await mkdir(out);
      assert.deepEqual(await writeReleaseConfig({ source, outDir: out }), { status: 'refused', reason: 'invalid' }, name);
      assert.deepEqual(await readdir(out), [], `${name}: a refused build writes nothing`);
      await writeFile(join(out, releaseConfigFile), text); // a tampered packaged file is re-validated at launch
      const requests = [];
      const release = loadReleaseConfig(join(out, releaseConfigFile));
      assert.deepEqual(release, { state: 'unconfigured', reason: 'invalid' }, name);
      const updater = compose(release, requests);
      assert.equal((await updater.check()).state, 'unconfigured', name); assert.deepEqual(requests, [], name);
    }
    assert.deepEqual(await writeReleaseConfig({ source: join(dir, 'absent.json'), outDir: dir }), { status: 'refused', reason: 'unreadable' });
    assert.deepEqual(loadReleaseConfig(dir), { state: 'unconfigured', reason: 'invalid' }, 'an unreadable path (a directory) is invalid');
  });
});
test('a fixture signer is never a production default: no trust root, feed or test key in source or the built app', async () => {
  const source = await readFile(new URL('../src/main/release-config.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /BEGIN PUBLIC KEY|https:\/\//);
  assert.deepEqual(await readdir(new URL('../dist/', import.meta.url)).then((names) => names.filter((n) => n === releaseConfigFile)), [],
    'the gate build (no MSGR_RELEASE_CONFIG) ships no release configuration');
  const marker = trusted.trustRoot.split('\n')[1];
  for (const dir of ['main', 'renderer', 'preload']) {
    // Subdirectories included (MSGR-20.3-DESKTOP: dist/renderer/sounds/): every shipped file is scanned.
    const root = fileURLToPath(new URL(`../dist/${dir}/`, import.meta.url));
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const name = relative(root, join(entry.parentPath, entry.name)).split(sep).join('/');
      const text = await readFile(join(entry.parentPath, entry.name), 'utf8');
      // A PEM header alone is the parser's check (update-manifest.js); a header followed by key material is a key.
      assert.doesNotMatch(text, /BEGIN PUBLIC KEY-----(\\n|\s)*[A-Za-z0-9+/]{16}|msgr\.invalid/, `${dir}/${name}`);
      assert.ok(!text.includes(marker), `${dir}/${name}`);
    }
  }
  const main = await readFile(new URL('../dist/main/main.js', import.meta.url), 'utf8');
  assert.match(main, /loadReleaseConfig\(/); assert.match(main, /composeUpdater\(release,/);
  assert.doesNotMatch(main, /createUpdater\(/, 'the app composes its updater only through the release configuration');
});
