// MSGR-16.12-DESKTOP AC2: Help and About's capabilities through the PRODUCTION dispatcher (security.ts dispatchCapability) over the
// production about-boundary.ts with controlled ports: the version echo, the closed named-link table opened only through the
// validated external-browser path (links.ts allowedLinkUrl, a spy opener), whole-call refusals, the throttle, and no account /
// device secret in any answer or link.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { aboutBoundary, aboutLinks, minOpenIntervalMs, versionGrammar } from '../dist/main/about-boundary.js';
import { allowedLinkUrl } from '../dist/main/links.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';

const entry = 'file:///app/dist/renderer/index.html';
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
function harness({ version = '0.1.0', fail = false } = {}) {
  const opened = [];
  let clock = 10_000;
  const handlers = aboutBoundary({ version: () => version, open: async (url) => { opened.push(url); if (fail) throw new Error('no browser'); }, now: () => clock });
  const call = (channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  return { handlers, opened, call, advance: (ms) => { clock += ms; } };
}

test('MSGR-16.12 AC2: the registry holds about.status {} -> {version} and about.openLink {link} -> {opened}, exactly', () => {
  assert.deepEqual(capabilities['about.status'], { request: {}, response: { schemaVersion: 'number', version: 'string' } });
  assert.deepEqual(capabilities['about.openLink'], { request: { link: 'string' }, response: { schemaVersion: 'number', opened: 'boolean' } });
  assert.deepEqual(Object.keys(harness().handlers), ['about.status', 'about.openLink']);
  assert.equal(Object.isFrozen(harness().handlers), true);
});

test('MSGR-16.12 AC2: about.status answers the main process\'s own version, exactly, and refuses a value outside the version grammar', async () => {
  assert.deepEqual(await harness({ version: '0.1.0' }).call('about.status', {}), { schemaVersion: 1, version: '0.1.0' });
  assert.deepEqual(await harness({ version: '2.14.3-beta.2' }).call('about.status', {}), { schemaVersion: 1, version: '2.14.3-beta.2' });
  for (const version of ['', '1.2', 'v1.2.3', '1.2.3 aci=0f0f', '1.2.3\n', `1.2.3-${'x'.repeat(65)}`, 'https://example.com/1.2.3']) {
    await assert.rejects(harness({ version }).call('about.status', {}), /capability refused/, JSON.stringify(version));
  }
  await assert.rejects(harness().call('about.status', { verbose: true }), /capability refused/, 'an extra field refuses whole');
});

test('MSGR-11.171 AC1: about.status accepts a hyphenated pre-release version (1.2.0-rc-1), the grammar the release-notes build step shares', async () => {
  for (const version of ['1.2.0-rc-1', '1.2.0-rc.1-hotfix', '10.0.0-alpha-beta.2']) {
    assert.deepEqual(await harness({ version }).call('about.status', {}), { schemaVersion: 1, version }, version);
    assert.equal(versionGrammar.test(version), true, version);
  }
});

test('MSGR-11.171 AC2: a version outside the shared grammar is still refused: "about refused" at the boundary, refused whole by the dispatcher', async () => {
  for (const version of ['1.2.0-rc_1', '1.2.0-rc 1', '1.2.0-rc~1', '1.2.0-', 'v1.2.0-rc-1', '1.2.0-rc-1\n', `1.2.0-${'a-'.repeat(33)}`]) {
    assert.throws(() => harness({ version }).handlers['about.status']({}), /^Error: about refused$/, JSON.stringify(version));
    await assert.rejects(harness({ version }).call('about.status', {}), /capability refused/, JSON.stringify(version));
  }
});

test('MSGR-16.12 AC2: about.openLink opens ONLY the fixed license URL, through allowedLinkUrl, in the injected external opener', async () => {
  const h = harness();
  assert.deepEqual(await h.call('about.openLink', { link: 'license' }), { schemaVersion: 1, opened: true });
  assert.deepEqual(h.opened, ['https://www.gnu.org/licenses/agpl-3.0.html']);
  assert.deepEqual(Object.keys(aboutLinks), ['license'], 'a closed table of named links');
  for (const url of Object.values(aboutLinks)) {
    assert.equal(allowedLinkUrl(url), url, 'every fixed URL passes the message-link policy unchanged');
    const parsed = new URL(url);
    assert.deepEqual([parsed.protocol, parsed.username, parsed.password, parsed.search, parsed.hash], ['https:', '', '', '', ''], 'no credential, query or fragment can carry anything');
  }
});

test('MSGR-16.12 AC2: an unknown name, a renderer-supplied URL or a malformed payload refuses the whole call and never reaches the opener', async () => {
  const h = harness();
  for (const payload of [{ link: 'source' }, { link: 'https://evil.example/' }, { link: 'License' }, { link: '' }, { link: 'toString' }, { link: '__proto__' },
    { link: 'hasOwnProperty' }, { link: 'license', url: 'https://evil.example/' }, { url: 'https://www.gnu.org/licenses/agpl-3.0.html' }, { link: 1 }, {}, null, []]) {
    await assert.rejects(h.call('about.openLink', payload), /capability refused/, JSON.stringify(payload));
  }
  assert.deepEqual(h.opened, []);
});

test('MSGR-16.12 AC2: one open per second on the monotonic clock; a failed open answers opened: false', async () => {
  const h = harness();
  assert.equal((await h.call('about.openLink', { link: 'license' })).opened, true);
  h.advance(minOpenIntervalMs - 1);
  assert.deepEqual(await h.call('about.openLink', { link: 'license' }), { schemaVersion: 1, opened: false }, 'throttled');
  h.advance(1);
  assert.equal((await h.call('about.openLink', { link: 'license' })).opened, true);
  assert.equal(h.opened.length, 2);
  const broken = harness({ fail: true });
  assert.deepEqual(await broken.call('about.openLink', { link: 'license' }), { schemaVersion: 1, opened: false });
});

test('MSGR-16.12 AC2: no account or device secret can cross: closed field names, answers carry only the version / flag, the boundary holds no store or link port', async () => {
  for (const channel of ['about.status', 'about.openLink']) {
    for (const field of [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)]) {
      assert.doesNotMatch(field, /aci|device|password|token|key|secret|identity|credential|url/i, `${channel}.${field}`);
    }
  }
  const h = harness();
  const answers = JSON.stringify([await h.call('about.status', {}), await h.call('about.openLink', { link: 'license' })]);
  assert.equal(answers, '[{"schemaVersion":1,"version":"0.1.0"},{"schemaVersion":1,"opened":true}]');
  const source = await read('src/main/about-boundary.ts');
  assert.deepEqual([...source.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]), ['./links.js', './security.js'], 'imports only the link policy and the registry types');
  assert.doesNotMatch(source, /device-store|link-native|identity-adapter|provisioning|unlink|console\.|createDiagnosticLog/);
});

test('MSGR-16.12 AC2: main.ts serves the about pair over app.getVersion(), shell.openExternal and the monotonic clock; the preload bridges both channels', async () => {
  const main = await read('src/main/main.ts');
  assert.match(main, /\.\.\.aboutBoundary\(\{ version: \(\) => app\.getVersion\(\), open: \(url\) => shell\.openExternal\(url\), now: \(\) => performance\.now\(\) \}\)/);
  const preload = await read('src/preload/preload.cjs');
  assert.match(preload, /'about\.status', 'about\.openLink', 'backups\.status',\n {2}'appearance\.status', 'appearance\.set', 'voice\.play', 'voice\.pause', 'voice\.setSpeed', 'voice\.stop', 'voice\.status',\n {2}'voice\.recordStatus', 'voice\.recordList', 'voice\.recordDevice', 'voice\.recordChoose',\n {2}'voice\.recordStart', 'voice\.recordStop', 'voice\.recordCancel', 'voice\.recordSend',\n {2}'stories\.status', 'stories\.list', 'stories\.setEnabled', 'stories\.post', 'stories\.postMedia', 'stories\.ownMedia',\n {2}'stories\.customLists', 'stories\.customList', 'stories\.listCandidates', 'stories\.listCandidate', 'stories\.createList', 'stories\.groupAudiences', 'stories\.groupAudience',\n {2}'privacy\.status', 'privacy\.set', 'notify\.next', 'profiles\.view',\n {2}'profiles\.editView', 'profiles\.editSave', 'profiles\.pickPicture',\n {2}'groups\.create', 'groups\.info', 'groups\.pickPicture', 'groups\.edit',\n {2}'groups\.members', 'groups\.setRole', 'groups\.remove', 'groups\.setPermission', 'groups\.leave', 'groups\.disband',\n {2}'groups\.addCandidates', 'groups\.addMembers',\n {2}'call\.status', 'call\.place', 'call\.accept', 'call\.end', 'call\.mute', 'call\.peer',\n {2}'calls\.devices', 'calls\.device', 'calls\.allow', 'calls\.choose'\]\);/);
  const html = await read('src/renderer/index.html');
  assert.doesNotMatch(html, /gnu\.org|https?:\/\//, 'no URL in the page: the renderer names the link only');
});
