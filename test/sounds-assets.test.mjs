// MSGR-20.3-DESKTOP: the message sounds' static checks (bundled assets, lint list, script authority), split out of
// test/sounds-ui.test.mjs for the source-size gate; the behavior through the production renderer stays there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url));

test('MSGR-20.3 AC4 npm run build puts exactly the three files in dist/renderer/sounds/, byte-identical to the board assets', async () => {
  const sums = { 'notification.wav': '7323c6ced9605a9b8a406cd088550d06d1a39dc8d37c9abfe52b536482468ad5',
    'message_incoming.mp3': 'a5bff45cc4ce9af02afc9a0eb3c9b70fa1b5c31b8f686d5483fb43ffb9440f91',
    'message_outgoing.wav': '551c9e9a322d29efb24582b7465d8c5605338bd263d5c84eb93c148cf0648d48' };
  assert.deepEqual((await readdir(new URL('../dist/renderer/sounds/', import.meta.url))).sort(), Object.keys(sums).sort());
  for (const [name, sum] of Object.entries(sums)) {
    assert.equal(createHash('sha256').update(await read(`dist/renderer/sounds/${name}`)).digest('hex'), sum, `dist ${name}`);
    assert.equal(createHash('sha256').update(await read(`src/renderer/sounds/${name}`)).digest('hex'), sum, `src ${name}`);
  }
  const notice = (await read('docs/third-party.md')).toString('utf8');
  for (const origin of ['mixkit-software-interface-start-2574.wav', 'mixkit-message-pop-alert-2354.mp3', 'mixkit-long-pop-2358.wav', 'https://mixkit.co/license/#sfxFree']) assert.ok(notice.includes(origin), origin);
});

test('MSGR-20.3 AC5 sounds.js and its test are in the lint list; the script holds no authority and logs nothing', async () => {
  const { scripts } = JSON.parse((await read('package.json')).toString('utf8'));
  for (const file of ['src/renderer/sounds.js', 'test/sounds-ui.test.mjs', 'test/sounds-assets.test.mjs', 'test/fixtures/sounds/sounds-ui.mjs', 'src/renderer/sounds-settings.js']) assert.match(scripts.lint, new RegExp(`node --check ${file.replace(/\./g, '\\.')}( |$)`), file);
  const source = (await read('src/renderer/sounds.js')).toString('utf8');
  assert.doesNotMatch(source, /console\.|window\.msgr|invoke\(|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|innerHTML|textContent\s*=/, 'no bridge, other storage, network, logging or text writes');
  // MSGR-20.6-DESKTOP: exactly one storage use, a read of the Message sounds key (sounds-settings.js is its only writer).
  assert.deepEqual([...source.matchAll(/localStorage\.?(\w*)\(?([^)]*)/g)].map((m) => `${m[1]}(${m[2]})`), ["getItem('msgr-sounds')"], 'one read of msgr-sounds, never a write');
  assert.match(source, /new Audio\(`\.\/sounds\/\$\{file\}`\)/, 'relative URLs only');
});
