// MSGR-15.18-DESKTOP AC5 (the static half; the driven half is test/profile.test.mjs's relay / at-rest / log scans and
// test/profile-ui.test.mjs's protection): the ONE new capability is typed and carries no aci, key or URL; the preload and main.ts
// compose it; the renderer script has no authority but the bridge; profile crypto stays in the main process (node:crypto in
// profile-codec.ts only) and the avatar is decoded only by the isolated media worker; nothing in the new modules logs, and the
// profile read path has no route that publishes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities } from '../dist/main/security.js';
import { passMs, profileBoundary } from '../dist/main/profile-boundary.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const imports = (source) => [...source.matchAll(/^import [^;]*? from '([^']+)';/gm)].map((m) => m[1]);

test('MSGR-15.18 AC5 profiles.view is the one new channel: an opaque ref and an index in; strings, counts and RGBA out; no aci, key, URL or ciphertext field', () => {
  assert.deepEqual(Object.keys(capabilities).slice(-1), ['profiles.view']);
  assert.deepEqual(capabilities['profiles.view'], { request: { ref: 'string', index: 'number' }, response: { schemaVersion: 'number', found: 'boolean', name: 'string',
    about: 'string', members: 'number', state: 'string', width: 'number', height: 'number', rgba: 'string', revision: 'number' } });
  for (const field of [...Object.keys(capabilities['profiles.view'].request), ...Object.keys(capabilities['profiles.view'].response)]) {
    assert.doesNotMatch(field, /aci|key|url|cipher|hash|number|phone|uuid|^id$|conversation|token/i, field);
  }
});

test('MSGR-15.18 the proposed contract keeps the producer dependencies and describes the actual read-only capability', async () => {
  const record = parseYamlSubset(await read('contracts/msgr-15-18-desktop.yaml'));
  assert.equal(record.key, 'MSGR-15.18-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['profiles.view'], registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes, [], 'the read piece publishes no wire schema');
  assert.deepEqual(record.dependsOn.map((d) => d.name), ['profile-cipher-v1', 'content-profile-key', 'msgr-server-profile-get-response-v1']);
  const profileKey = record.dependsOn[1].requires;
  assert.deepEqual(profileKey.fields, ['profileKey']);
  assert.deepEqual(profileKey.wire.profileKey, { name: 'profileKey', nullable: false, optional: true });
  const response = record.dependsOn[2].requires;
  assert.deepEqual(response.fields, ['nameCiphertext', 'aboutCiphertext', 'identityKey', 'updatedAt', 'avatarUrl']);
  for (const field of response.fields) assert.deepEqual(response.wire[field], { name: field, nullable: field === 'avatarUrl', optional: field === 'avatarUrl' });
  assert.match(record.localBoundary.view, /^profiles\.view \{ref, index\}/);
  assert.match(record.storage.record, /inbox\/profile\/<aci> msgr-profile\/1/);
});

test('MSGR-15.18 AC5 the preload bridges profiles.view and main.ts composes the boundary under the ONE media protection and folds the profile revision in', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  assert.match(preload, /'profiles\.view'\]\);/);
  assert.match(main, /\.\.\.profileBoundary\(\(\) => profiles, \(\) => chats, \(\) => openStore, \(\) => protection\)/);
  assert.match(main, /chatsBoundary\(\(\) => chats, Date\.now, \(\) => profiles\)/);
  assert.match(main, /syncBoundary\(\(\) => initialSync, \{ store: \(\) => openStore, profiles: \(\) => profiles \}\)/, 'the sync summary resolves the same names');
  assert.match(main, /previews: \(\) => linkPreviews, stories: \(\) => stories, profiles: \(\) => profiles,/, 'the message path hands received keys to the profile service');
  assert.match(main, /exclusive: \(work\) => initialSync\.exclusive\(work\), profiles: \(\) => profiles \}\);/, 'the account sync hands own-profile changes over');
  assert.match(main, /applied: \(\) => \{ void profiles\.refreshKnown\(\); \}/, 'newly applied snapshots trigger profiles without blocking the session queue');
  assert.match(main, /decode: async \(jpeg\) => \{ const r = await media\.prepare\(jpeg\);/, 'the avatar is decoded by the isolated media worker');
  assert.match(main, /createMediaProtection\(\{ linked: \(\) => openStore !== null && profiles\.own\(\) !== null \}\)/,
    'the per-picture media guard reuses the versioned, key-free account identity cache');
  assert.match(main, /profiles\.stop\(\); await profiles\.settled\(\); profiles = composeProfiles\(\);/, 'the one wipe stops and recomposes it');
});

test('MSGR-15.18 AC5 protection is consulted before profile/list reads and a protected answer never reads picture pixels', () => {
  const events = [], ref = 'a'.repeat(32);
  const profiles = { own: () => 'own', revision: () => 0, name: () => null, about: () => '', picture: () => { throw new Error('protected picture read'); } };
  const chats = { members: () => { events.push('list'); return [{ row: { ref, kind: 'direct', title: 'A person' }, aci: 'peer', groupId: null }]; }, pending: () => [] };
  const boundary = profileBoundary(() => profiles, () => chats, () => null, () => ({ revealAllowed: () => { events.push('protection'); return false; } }));
  const answer = boundary['profiles.view']({ ref, index: -1 });
  assert.equal(events[0], 'protection');
  assert.deepEqual([answer.state, answer.width, answer.height, answer.rgba], ['protected', 0, 0, '']);
});

test('MSGR-15.18 AC5 protection answers `protected` for an unlisted or blocked ref too, so any probe row sees a lock; reveal allowed keeps found: false / none', () => {
  const ref = 'a'.repeat(32), other = 'b'.repeat(32);
  let allowed = false;
  const store = { get: (ns, id) => ns === 'profile' && id === 'account-state' ? { format: 'msgr-account-state/1', versions: { 'block:peer': [1, '1'] } } : undefined };
  const profiles = { own: () => 'own', revision: () => 0, name: () => null, about: () => '', picture: () => { throw new Error('picture read'); } };
  const chats = { members: () => [{ row: { ref, kind: 'direct', title: 'A person' }, aci: 'peer', groupId: null }], pending: () => [] };
  const handler = profileBoundary(() => profiles, () => chats, () => store, () => ({ revealAllowed: () => allowed }), () => 0)['profiles.view'];
  for (const r of [ref, other]) {
    const answer = handler({ ref: r, index: -1 });
    assert.deepEqual([answer.found, answer.state, answer.name, answer.rgba], [false, 'protected', '', ''], r === ref ? 'blocked while protected' : 'unlisted while protected');
  }
  allowed = true;
  for (const r of [ref, other]) assert.deepEqual([handler({ ref: r, index: -1 }).found, handler({ ref: r, index: -1 }).state], [false, 'none']);
});

test('MSGR-15.18 AC5 the renderer script has no authority but the bridge: no network, file, storage or Node access, no image URL', async () => {
  const source = await read('src/renderer/profile.js');
  assert.doesNotMatch(source, /\bfetch\(|XMLHttpRequest|WebSocket|require\(|import\(|localStorage|indexedDB|\.src\s*=|createObjectURL|innerHTML|eval\(|new Function/);
  assert.deepEqual([...source.matchAll(/bridge\.invoke\('([^']+)'/g)].map((m) => m[1]), ['profiles.view'], 'its only channel');
  assert.match(source, /putImageData/, 'pixels are painted, never loaded from a URL');
});

/** Counting fakes for profileBoundary: `n` listed direct rows, a Note to Self row and a controlled clock. */
function countingBoundary(n) {
  const calls = { members: 0, pending: 0 }, ref = (i) => i.toString(16).padStart(32, '0');
  let rows = Array.from({ length: n }, (_, i) => ({ row: { ref: ref(i), kind: 'direct', title: `Person ${i}` }, aci: `aci-${i}`, groupId: null }));
  let revision = 0, listingVersion = 0, now = 1000;
  const profiles = { own: () => 'own-aci', name: () => null, about: () => null, picture: () => null, revision: () => revision };
  const chats = { members: () => { calls.members++; return rows; }, pending: () => { calls.pending++; return []; } };
  const store = { get: () => undefined, version: () => listingVersion };
  const handler = profileBoundary(() => profiles, () => chats, () => store, () => ({ revealAllowed: () => true }), () => now)['profiles.view'];
  return { calls, ref, handler, list: (next) => { rows = next(rows); listingVersion++; }, bump: () => { revision++; }, advance: (ms) => { now += ms; } };
}

test('MSGR-15.18 profiles.view derives the listing ONCE per renderer pass (one full rebuild, not one per row), and a change or the pass window re-derives', () => {
  const b = countingBoundary(500);
  for (let i = 0; i < 500; i++) assert.equal(b.handler({ ref: b.ref(i), index: -1 }).name, `Person ${i}`);
  assert.deepEqual(b.calls, { members: 1, pending: 1 }, '500 row views over one pass: one chat-list derivation');
  b.bump();
  assert.equal(b.handler({ ref: b.ref(0), index: -1 }).found, true);
  assert.equal(b.calls.members, 2, 'a moved profile revision re-derives at once');
  b.advance(passMs);
  b.handler({ ref: b.ref(1), index: -1 });
  assert.equal(b.calls.members, 3, 'the pass window expired: re-derived');
  b.list((rows) => [...rows, { row: { ref: b.ref(600), kind: 'direct', title: 'Newly listed' }, aci: 'aci-600', groupId: null }]);
  assert.equal(b.handler({ ref: b.ref(600), index: -1 }).name, 'Newly listed', 'a ref the pass does not list re-derives before answering');
  assert.equal(b.calls.members, 4);
  assert.equal(b.handler({ ref: b.ref(700), index: -1 }).found, false, 'an unlisted ref is still found: false');
});

test('MSGR-15.18 AC5 a listing change withdraws a cached profile immediately, inside the same renderer pass', () => {
  const b = countingBoundary(2);
  assert.equal(b.handler({ ref: b.ref(0), index: -1 }).found, true);
  b.list((rows) => rows.slice(1));
  const removed = b.handler({ ref: b.ref(0), index: -1 });
  assert.equal(removed.found, false, 'no clock advance or profile revision is needed to withdraw a delisted chat');
  assert.deepEqual([removed.name, removed.about, removed.rgba], ['', '', '']);
  assert.equal(b.calls.members, 2, 'the landed listing write invalidated the cached pass');
});

for (const versioned of [true, false]) test(`MSGR-15.18 AC5 a block withdraws a still-listed profile before metadata or pixels are read (${versioned ? 'versioned' : 'unversioned'} store)`, () => {
  const ref = 'a'.repeat(32);
  let account, version = 0, reads = 0;
  const store = { get: (ns, id) => ns === 'profile' && id === 'account-state' ? account : undefined,
    ...(versioned ? { version: () => version } : {}) };
  const profiles = { own: () => 'own', revision: () => 0,
    about: () => { reads++; return 'About'; }, picture: () => { reads++; return { width: 1, height: 1, rgba: Uint8Array.of(1, 2, 3, 255) }; } };
  const chats = { members: () => [{ row: { ref, kind: 'direct', title: 'A person' }, aci: 'peer', groupId: null }], pending: () => [] };
  const handler = profileBoundary(() => profiles, () => chats, () => store, () => ({ revealAllowed: () => true }), () => 0)['profiles.view'];
  assert.equal(handler({ ref, index: -1 }).state, 'ready');
  const before = reads;
  account = { format: 'msgr-account-state/1', versions: { 'block:peer': [1, '1'] } }; version++;
  const blocked = handler({ ref, index: -1 });
  assert.deepEqual([blocked.found, blocked.name, blocked.about, blocked.rgba], [false, '', '', '']);
  assert.equal(reads, before, 'a listed blocked chat cannot read profile metadata or pixels');
  account = { format: 'msgr-account-state/1', versions: { 'block:peer': [2, '0'] } }; version++;
  assert.equal(handler({ ref, index: -1 }).state, 'ready', 'Unblock restores access without a profile revision or clock advance');
  assert.equal(reads, before + 2);
  account = { format: 'unreadable' }; version++;
  assert.throws(() => handler({ ref, index: -1 }), 'unreadable authorization fails closed');
  assert.equal(reads, before + 2, 'unreadable authorization cannot read profile metadata or pixels');
});

test('MSGR-15.18 AC5 an unversioned store never caches listing authorization between picture requests', () => {
  const ref = 'a'.repeat(32), store = { get: () => undefined };
  let listed = true, reads = 0;
  const profiles = { own: () => 'own', revision: () => 0, about: () => '', picture: () => { reads++; return null; } };
  const chats = { members: () => listed ? [{ row: { ref, kind: 'direct', title: 'A person' }, aci: 'peer', groupId: null }] : [], pending: () => [] };
  const handler = profileBoundary(() => profiles, () => chats, () => store, () => ({ revealAllowed: () => true }), () => 0)['profiles.view'];
  assert.equal(handler({ ref, index: -1 }).found, true);
  listed = false;
  assert.equal(handler({ ref, index: -1 }).found, false);
  assert.equal(reads, 1, 'a removed ref cannot read picture pixels from an old pass');
});

test('MSGR-15.18 AC5 profile crypto stays in the main process codec and the avatar decode in the media worker; the read path cannot publish; nothing logs', async () => {
  const codec = await read('src/main/profile-codec.ts'), service = await read('src/main/profile.ts'), ports = await read('src/main/profile-ports.ts'), boundary = await read('src/main/profile-boundary.ts');
  assert.deepEqual(imports(codec), ['node:crypto'], 'the codec is node:crypto only');
  assert.equal(imports(service).some((m) => /image-decode|image-metadata|image-gif|node:crypto/.test(m)), false, 'the service neither decodes pixels nor does crypto of its own');
  assert.equal(imports(boundary).some((m) => /profile-codec|node:crypto|image-/.test(m)), false);
  for (const renderer of ['profile.js', 'chats.js', 'ui.js']) assert.doesNotMatch(await read(`src/renderer/${renderer}`), /profile-codec|hkdf|aes-256/i, renderer);
  assert.doesNotMatch(ports, /'PUT'|'POST'|'DELETE'/, 'the profile client only GETs');
  assert.match(ports, /send\('GET', profilePath\(aci\), a\)/);
  for (const [name, source] of [['profile-codec.ts', codec], ['profile.ts', service], ['profile-ports.ts', ports], ['profile-boundary.ts', boundary]]) {
    assert.doesNotMatch(source, /console\.|process\.std(out|err)|diagnostics/, `${name} logs nothing`);
  }
});
