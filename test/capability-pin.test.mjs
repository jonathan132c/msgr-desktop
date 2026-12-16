// MSGR-17.15-DESKTOP: the capability pins' own good / bad controls, and the two source scans that keep the pattern from
// coming back: (i) the preload == registry equality is asserted in exactly one test file; (ii) no capability test copies the
// registry's or the preload's TAIL, where every new feature's channel lands and every feature PR would conflict.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { capabilities } from '../dist/main/security.js';
import { assertOwnedOnce, assertPreloadIsRegistry, assertPreloadRun, assertRegistryRun, preloadChannels } from './capability-pin.mjs';

const synthetic = { 'a.one': {}, 'a.two': {}, 'b.one': {}, 'b.two': {}, 'c.one': {} };
const preload = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
const preloadOf = (names) => `const channels = Object.freeze([\n  ${names.map((n) => `'${n}'`).join(', ')}\n]);\n`;
const listRe = /(const channels = Object\.freeze\(\[)([^\]]*)\]\);/;
const appended = (src) => src.replace(listRe, "$1$2, 'evil.channel']);");
const inserted = (src) => src.replace(listRe, "$1'evil.channel', $2]);");
const smuggled = (src) => src.replace(listRe, '$1$2, ...extra]);');

test('assertRegistryRun: a run anchored mid-list passes, and nothing before or after it is compared', () => {
  assertRegistryRun(synthetic, ['b.one', 'b.two']);
  assertRegistryRun({ 'z.new': {}, ...synthetic, 'y.new': {} }, ['b.one', 'b.two']);
  assertRegistryRun({ ...synthetic, 'appended.tail': {} }, ['a.two', 'b.one']);
});

test('assertRegistryRun: a missing first channel, a broken, reordered or truncated run, and an empty run fail', () => {
  assert.throws(() => assertRegistryRun(synthetic, ['x.missing', 'a.one']));
  assert.throws(() => assertRegistryRun(synthetic, ['a.one', 'b.one']), 'a gap inside the run');
  assert.throws(() => assertRegistryRun(synthetic, ['b.two', 'b.one']), 'reordered');
  assert.throws(() => assertRegistryRun(synthetic, ['c.one', 'd.new']), 'the run runs past the end');
  assert.throws(() => assertRegistryRun({ 'a.one': {}, 'x.in': {}, 'a.two': {} }, ['a.one', 'a.two']), 'a channel inserted in the run');
  assert.throws(() => assertRegistryRun(synthetic, []));
});

test('assertPreloadRun: independent of line wrapping and neighbours; a smuggled list or a broken run fails', () => {
  const names = Object.keys(synthetic);
  assertPreloadRun(preloadOf(names), ['b.one', 'b.two']);
  assertPreloadRun(preloadOf(['x.new', ...names, 'y.new']), ['b.one', 'b.two']);
  assert.throws(() => assertPreloadRun(preloadOf(['b.two', 'b.one']), ['b.one', 'b.two']));
  assert.throws(() => assertPreloadRun(preloadOf(['a.one', 'b.two']), ['b.one', 'b.two']));
  assert.throws(() => assertPreloadRun('const channels = Object.freeze([...extra, \'b.one\', \'b.two\']);', ['b.one', 'b.two']));
});

test('assertOwnedOnce: order-independent coverage; an unowned, a twice-owned or an unregistered channel fails', () => {
  assertOwnedOnce(synthetic, [['c.one', 'a.one'], ['b.two', 'a.two', 'b.one']]);
  assertOwnedOnce(synthetic, [['b.one', 'b.two'], [], ['a.one', 'c.one', 'a.two']]);
  assert.throws(() => assertOwnedOnce(synthetic, [['a.one', 'a.two', 'b.one', 'b.two']]), 'c.one unowned');
  assert.throws(() => assertOwnedOnce(synthetic, [['a.one', 'a.two', 'b.one'], ['b.one', 'b.two', 'c.one']]), 'b.one owned twice');
  assert.throws(() => assertOwnedOnce(synthetic, [Object.keys(synthetic), ['x.extra']]), 'x.extra is not registered');
  assert.throws(() => assertOwnedOnce(synthetic, []));
});

test('the tail scan catches a whole-registry concatenation pin (not vacuous)', () => {
  const planted = "assert.deepEqual([...items('capabilities'), ...aOwned,\n  ...callsOwned, ...shotsOwned], Object.keys(capabilities));";
  assert.match(planted, /\.\.\.[\w.()[\]']+\]\s*,\s*Object\.keys\(capabilities\)\s*\)/);
});

test('MSGR-11.109 AC1 carried forward: the one full pin rejects an appended, an inserted or a smuggled preload channel; the parser refuses a spread', () => {
  assertPreloadIsRegistry(preload, capabilities);
  for (const [name, doctor] of [['appended', appended], ['inserted', inserted], ['smuggled', smuggled]]) {
    const doctored = doctor(preload);
    assert.notEqual(doctored, preload, `${name}: the control really changed the source`);
    assert.throws(() => assertPreloadIsRegistry(doctored, capabilities), name);
  }
  assert.equal(preloadChannels(smuggled(preload)), null, 'an identifier / spread in the list parses to null');
  assert.deepEqual(preloadChannels(appended(preload)).slice(-2), [Object.keys(capabilities).at(-1), 'evil.channel']);
});

test('a channel added to or removed from only ONE of the registry and the preload fails the full pin', () => {
  const names = Object.keys(capabilities);
  assert.throws(() => assertPreloadIsRegistry(preload, { ...capabilities, 'unit.control': {} }), 'registry-only add');
  assert.throws(() => assertPreloadIsRegistry(appended(preload), capabilities), 'preload-only add');
  const { 'about.status': removed, ...rest } = capabilities;
  assert.ok(removed, 'the control channel exists');
  assert.throws(() => assertPreloadIsRegistry(preload, rest), 'registry-only removal');
  const without = preload.replace(/'about\.status',\s*/, '');
  assert.notEqual(without, preload);
  assert.throws(() => assertPreloadIsRegistry(without, capabilities), 'preload-only removal');
  assert.ok(names.includes('about.status'));
});

test('why the full pin stays: an own-run pin accepts a channel inserted elsewhere, the full pin does not', () => {
  const doctored = inserted(preload);
  assertPreloadRun(doctored, ['messages.react']);
  assert.throws(() => assertPreloadIsRegistry(doctored, capabilities));
});

const testDir = new URL('./', import.meta.url);
const sources = new Map();
for (const file of (await readdir(testDir)).filter((f) => f.endsWith('.test.mjs') && f !== 'capability-pin.test.mjs')) {
  sources.set(file, await readFile(new URL(file, testDir), 'utf8'));
}

test('the preload == registry equality is asserted in exactly one test file (capabilities.test.mjs)', () => {
  const callers = [...sources].filter(([, text]) => /assertPreloadIsRegistry\(/.test(text)).map(([file]) => file);
  assert.deepEqual(callers, ['capabilities.test.mjs']);
});

test('no capability test pins the registry\'s or the preload\'s tail, where every feature appends', () => {
  const tail = [
    ['a negative registry slice', /Object\.keys\(capabilities\)\.slice\(\s*-/],
    ['a negative registry index', /Object\.keys\(capabilities\)\.at\(\s*-/],
    ['an open-ended slice of the registry from a channel to the end', /(?:keys|channels)\.slice\(at \+ \d+\)/],
    ['a preload regex anchored on the list\'s closing bracket', /'\\\]\\\);\//],
    ['a hand-ordered concatenation of feature lists compared to the whole registry', /\.\.\.[\w.()[\]']+\]\s*,\s*Object\.keys\(capabilities\)\s*\)/],
  ];
  const found = [];
  for (const [file, text] of sources) for (const [what, re] of tail) if (re.test(text)) found.push(`${file}: ${what}`);
  assert.deepEqual(found, []);
});
