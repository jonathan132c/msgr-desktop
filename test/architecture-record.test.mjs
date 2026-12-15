import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const record = await readFile(new URL('../docs/adr/0001-electron-architecture.md', import.meta.url), 'utf8');
const section = (heading) => {
  const start = record.indexOf(`## ${heading}`);
  assert.notEqual(start, -1, `missing section: ${heading}`);
  const next = record.indexOf('\n## ', start + 3);
  return record.slice(start, next === -1 ? undefined : next);
};

test('the record cites the MSGR-10.1-XREPO decision and states Electron as chosen', () => {
  assert.match(record, /MSGR-10\.1-XREPO/); assert.match(record, /MSGR-12\.1-DESKTOP/);
  assert.match(section('Decision'), /Electron is chosen/);
});
test('the record names the Tauri and native alternatives with why each was rejected', () => {
  const alternatives = section('Alternatives considered');
  assert.match(alternatives, /Tauri/); assert.match(alternatives, /[Nn]ative per-OS/); assert.match(alternatives, /[Rr]ejected/);
});
test('the record names every OS floor', () => {
  const floors = section('OS floors');
  for (const floor of [/macOS 13\+/, /Windows 10/, /Windows 11/, /Debian/, /Ubuntu/, /x64/]) assert.match(floors, floor);
});
test('the record states the AGPL implications', () => {
  assert.match(section('License'), /AGPL-3\.0-only/);
});
test('the record defines the native protocol/storage module boundary outside the renderer', () => {
  const boundary = section('Native module boundary');
  for (const fact of [/native module/, /never in the renderer/, /validateCapabilityRequest/, /fail closed/]) assert.match(boundary, fact);
});
test('the 400 MB budget is recorded as unresolved, never as met', () => {
  const budget = section('Memory budget');
  assert.match(budget, /400 MB/); assert.match(budget, /UNRESOLVED/);
  assert.doesNotMatch(budget, /\b(is met|was met|meets the budget|verified under)\b/i);
});
test('the record states no standalone registration or recovery-key API is exposed', () => {
  const surface = section('Exposed surface');
  assert.match(surface, /no standalone registration/); assert.match(surface, /no recovery-key API/);
  assert.match(surface, /boundary\.status/);
});

// The MSGR-10.1-XREPO decision output hand-off: the board contract record carries every decided item.
const contract = await readFile(new URL('../contracts/msgr-12-1-desktop.yaml', import.meta.url), 'utf8');
const { capabilities } = await import('../dist/main/security.js');
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const block = (name) => {
  const match = contract.match(new RegExp(`^([ ]*)${name}:\\n((?:\\1[ -].*\\n)+)`, 'm'));
  assert.ok(match, `contract is missing block: ${name}`);
  return match[2];
};
const items = (name) => [...block(name).matchAll(/^\s*- (\S.*)$/gm)].map((m) => m[1]);
test('the contract record is this ticket\'s hand-off of the MSGR-10.1-XREPO decision and cites this ADR', () => {
  assert.match(contract, /^key: MSGR-12\.1-DESKTOP$/m); assert.match(section('Decision output hand-off'), /contracts\/msgr-12-1-desktop\.yaml/);
  const decision = block('decision');
  for (const fact of [/decisionSource: MSGR-10\.1-XREPO\n/, /record: docs\/adr\/0001-electron-architecture\.md\n/,
    /status: accepted\n/, /chosen: Electron\n/]) assert.match(decision, fact);
});
test('the contract record names the Tauri and native alternatives as rejected', () => {
  const alternatives = block('alternatives');
  for (const option of ['Tauri', 'native per-OS apps']) assert.match(alternatives, new RegExp(`option: ${option}\\n\\s+outcome: rejected\\n`));
});
test('the contract record carries every OS floor the ADR names', () => {
  assert.deepEqual(items('osFloors'), ['macOS 13+', 'Windows 10', 'Windows 11', 'Debian/Ubuntu x64']);
});
test('the contract record carries the AGPL license and its implications, matching package.json', () => {
  const license = block('license');
  assert.match(license, new RegExp(`spdx: ${pkg.license.replace(/[.]/g, '\\.')}\\n`)); assert.match(license, /implications: .*AGPL/);
});
test('the contract record carries the native module boundary with no protocol keys in the renderer', () => {
  const boundary = block('nativeModuleBoundary');
  for (const fact of [/never in the renderer/, /seam: src\/main\/native-boundary\.ts\n/, /rendererBridge: window\.msgr\.invoke\n/,
    /fail closed/, /protocolKeysInRenderer: false\n/]) assert.match(boundary, fact);
});
test('the contract record carries the 400 MB budget as unresolved', () => {
  const budget = block('memoryBudget');
  assert.match(budget, /400 MB/); assert.match(budget, /status: unresolved\n/);
});
test('the contract record exposes exactly the registry capabilities and no registration or recovery-key API', async () => {
  // Each capability is owned by exactly one ticket's contract record (MSGR-12.1-DESKTOP's here, every other record's own list);
  // a record that `widens:` an existing channel re-lists it without owning it. Together the owners are the whole registry, with
  // no overlap. A list may sit at its key's indent or deeper (the lane's published yaml.safe_dump form).
  assert.deepEqual(items('capabilities'), ['boundary.status']);
  const owned = [], widened = [];
  for (const file of (await readdir(new URL('../contracts/', import.meta.url))).filter((f) => f.endsWith('.yaml'))) {
    const text = await readFile(new URL(`../contracts/${file}`, import.meta.url), 'utf8');
    const listed = [...(text.match(/^ *capabilities:\n((?: *- .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
    (/^widens:/m.test(text) ? widened : owned).push(...listed);
  }
  assert.deepEqual(owned.sort(), Object.keys(capabilities).sort());
  for (const channel of widened) assert.ok(Object.hasOwn(capabilities, channel), `widens a registered channel: ${channel}`);
  assert.match(section('Exposed surface'), /MSGR-11\.126-DESKTOP.*sync\.conversations/);
  assert.match(block('exposedSurface'), /registrationApi: false\n/); assert.match(block('exposedSurface'), /recoveryKeyApi: false\n/);
  assert.deepEqual(items('fields'), Object.keys(capabilities['boundary.status'].response));
  for (const field of Object.keys(capabilities['boundary.status'].response)) {
    assert.match(contract, new RegExp(`\\n      ${field}:\\n        name: ${field}\\n        nullable: false\\n        optional: false\\n`));
  }
});
