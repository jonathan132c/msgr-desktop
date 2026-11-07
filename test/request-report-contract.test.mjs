// MSGR-15.8-DESKTOP: the blackboard proposal contracts/msgr-15-8-desktop.yaml against the PRODUCTION codec
// (dist/main/account-sync-codec.js) and the shipped renderer. Report adds no wire: it emits the PUBLISHED MSGR-7.5-IOS
// blockSync unchanged, so every dependsOn fact is the decoder's exported name, nullability, optionality and enum spelling,
// the production encoder writes the independently written canonical bytes, and the published inventory gains no kind or
// field. The copy the renderer shows is the proposal's (the iOS strings of record, transcribed verbatim, plus the desktop's
// confirm copy), so copy drift on either side fails here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountEventKinds, accountFamilies, accountStateEnums, accountStateNullable, accountStateOptional, accountStateWire, decodeAccountDocument,
  encodeAccountDocument } from '../dist/main/account-sync-codec.js';
import { pad, paddingBlock } from '../dist/main/sync-codec.js';
import { canonical } from './fixtures/account-sync/phone.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const record = parseYamlSubset(await read('contracts/msgr-15-8-desktop.yaml'));

test('the proposal exposes only chats.report and no wire; it depends on the published msgr-linked-account-state-v1', () => {
  assert.equal(record.key, 'MSGR-15.8-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['chats.report'], registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes, [], 'no new wire: the iOS Report has no server route');
  assert.deepEqual(record.dependsOn.map((d) => d.name), ['msgr-linked-account-state-v1']);
  for (const fact of ['requests', 'accountSync', 'serverBlock', 'designArtboard', 'blockAndUnblock', 'deferredObservations']) assert.ok(record.prerequisites[fact], fact);
  assert.match(record.prerequisites.deferredObservations, /NOT passed/);
  for (const fact of ['report', 'purge', 'order', 'listing', 'hiddenFromSender', 'noLog']) assert.ok(record.localState[fact], fact);
});

test('every dependsOn fact is the production decoder\'s exported name, nullability, optionality and enum spelling', () => {
  const { requires } = record.dependsOn[0];
  assert.deepEqual(requires.fields, ['blockSync.kind', 'blockSync.timestamp', 'blockSync.peerAci', 'blockSync.blocked']);
  assert.deepEqual(Object.keys(requires.wire), requires.fields, 'one wire entry per field, in order');
  for (const field of requires.fields) {
    const w = requires.wire[field];
    assert.equal(w.name, accountStateWire[field], `${field}: serialized name`);
    assert.equal(w.nullable, accountStateNullable.includes(field), `${field}: nullable`);
    assert.equal(w.optional, accountStateOptional.includes(field), `${field}: optional`);
    assert.deepEqual(w.enum, accountStateEnums[field] ? [...accountStateEnums[field]] : undefined, `${field}: enum`);
  }
});

test('the published MSGR-7.5-IOS inventory is unchanged: no report kind or field joins it', () => {
  assert.deepEqual([...accountEventKinds], ['sentSync', 'readSync', 'deleteSync', 'blockSync', 'folderSync', 'privacySync']);
  assert.equal(accountFamilies.length, 10);
  assert.equal(Object.keys(accountStateWire).some((k) => /report/i.test(k)), false);
  assert.equal(decodeAccountDocument(pad(Buffer.from(canonical({ v: 1, kind: 'reportSync', timestamp: 1, peerAci: '55555555-5555-4555-8555-555555555555' }), 'utf8'))), null,
    'there is no report document to send');
});

test('the production encoder writes the independently written canonical blockSync bytes, padded, and decodes them back', () => {
  const doc = { v: 1, kind: 'blockSync', timestamp: 1800000900000, peerAci: '55555555-5555-4555-8555-555555555555', blocked: true };
  const bytes = encodeAccountDocument(doc);
  assert.equal(bytes.length % paddingBlock, 0);
  assert.deepEqual(bytes, pad(Buffer.from(canonical(doc), 'utf8')));
  assert.equal(bytes.toString('utf8').replace(/\0+$/, ''), '{"blocked":true,"kind":"blockSync","peerAci":"55555555-5555-4555-8555-555555555555","timestamp":1800000900000,"v":1}');
  assert.deepEqual(decodeAccountDocument(bytes), doc);
});

test('the disclosed copy: the iOS strings of record verbatim, and the renderer shows exactly the proposal\'s copy', async () => {
  // msgr-ios Sources/MsgrConversationFeature/ConversationPresenter+Interactions.swift (MSGR-5.7-IOS), transcribed verbatim.
  assert.deepEqual([record.copy.reportTitle, record.copy.reportedText, record.copy.requestActionFailedText],
    ['Report', 'Blocked and removed. Reports stay on this device for now.', 'Could not complete that. Try again.']);
  const script = await read('src/renderer/requests.js'), html = await read('src/renderer/index.html');
  assert.ok(script.includes(`const reportedText = '${record.copy.reportedText}', failedText = '${record.copy.requestActionFailedText}';`));
  assert.ok(script.includes(`report.textContent = '${record.copy.reportTitle}';`));
  assert.ok(html.includes(`<p id="report-copy" class="folder-confirm-copy">${record.copy.confirmCopy}</p>`), 'the confirm discloses the proposal\'s copy');
  assert.ok(html.includes(`<button id="report-ok" class="devices-button unlink-confirm" type="button">${record.copy.reportTitle}</button>`));
  assert.match(record.copy.confirmCopy, /Reports stay on this device for now\./, 'the confirm carries the iOS disclosure');
});
