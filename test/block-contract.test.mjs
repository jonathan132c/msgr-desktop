// MSGR-15.7-DESKTOP: the blackboard proposal contracts/msgr-15-7-desktop.yaml against the PRODUCTION codec
// (dist/main/account-sync-codec.js), the retained MSGR-7.5-IOS blockSync bytes, the production block-list client and the shipped
// renderer. Block / Unblock add no wire: they emit the PUBLISHED blockSync unchanged (every dependsOn fact is the decoder's
// exported name, nullability, optionality and enum spelling; the inventory gains no kind or field), the server route facts are
// transcribed (no published producer record) and pinned to the client's constants, and the copy is the shipped markup's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountEventKinds, accountFamilies, accountStateEnums, accountStateNullable, accountStateOptional, accountStateWire, decodeAccountDocument,
  encodeAccountDocument } from '../dist/main/account-sync-codec.js';
import { blocksPath } from '../dist/main/chat-block-ports.js';
import { pad } from '../dist/main/sync-codec.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const record = parseYamlSubset(await read('contracts/msgr-15-7-desktop.yaml'));
const vectors = JSON.parse(await read('test/fixtures/account-sync/ios-vectors.json'));

test('the proposal exposes only the three block channels and no wire; it depends on the published msgr-linked-account-state-v1', () => {
  assert.equal(record.key, 'MSGR-15.7-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['chats.blockStatus', 'chats.block', 'chats.unblock'], registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes, [], 'no new wire');
  assert.deepEqual(record.dependsOn.map((d) => d.name), ['msgr-linked-account-state-v1']);
  for (const fact of ['requests', 'accountSync', 'calls', 'launchReconcile', 'reportServerBlock', 'blockedRequestUnblock', 'designArtboard', 'deferredObservations']) {
    assert.ok(record.prerequisites[fact], fact);
  }
  assert.match(record.prerequisites.deferredObservations, /NOT passed/);
  assert.match(record.prerequisites.calls, /named gap/);
  for (const fact of ['block', 'enforcement', 'pendingRequest', 'noResurrection', 'explicitOnly', 'noLog']) assert.ok(record.localState[fact], fact);
});

test('every dependsOn fact is the production decoder\'s exported name, nullability, optionality and enum spelling', () => {
  const { requires } = record.dependsOn[0];
  assert.deepEqual(requires.fields, ['blockSync.kind', 'blockSync.timestamp', 'blockSync.peerAci', 'blockSync.blocked']);
  assert.deepEqual(Object.keys(requires.wire), requires.fields);
  for (const field of requires.fields) {
    const w = requires.wire[field];
    assert.equal(w.name, accountStateWire[field], `${field}: serialized name`);
    assert.equal(w.nullable, accountStateNullable.includes(field), `${field}: nullable`);
    assert.equal(w.optional, accountStateOptional.includes(field), `${field}: optional`);
    assert.deepEqual(w.enum, accountStateEnums[field] ? [...accountStateEnums[field]] : undefined, `${field}: enum`);
  }
});

test('the retained MSGR-7.5-IOS blockSync bytes decode through the production codec and re-encode byte-for-byte, in both polarities', () => {
  const producer = vectors.vectors.find((v) => v.name === 'blockSync').json;
  const decoded = decodeAccountDocument(pad(Buffer.from(producer, 'utf8')));
  assert.deepEqual(decoded, { v: 1, kind: 'blockSync', timestamp: 1800000000700, peerAci: vectors.peerAci, blocked: true });
  assert.equal(encodeAccountDocument(decoded).toString('utf8').replace(/\0+$/, ''), producer, 'the desktop writes the phone\'s exact bytes');
  const unblock = { ...decoded, timestamp: decoded.timestamp + 1, blocked: false };
  assert.equal(encodeAccountDocument(unblock).toString('utf8').replace(/\0+$/, ''), producer.replace('"blocked":true', '"blocked":false').replace('1800000000700', '1800000000701'));
});

test('the published inventory is unchanged: no unblock kind or field joins it', () => {
  assert.deepEqual([...accountEventKinds], ['sentSync', 'readSync', 'deleteSync', 'blockSync', 'folderSync', 'privacySync']);
  assert.equal(accountFamilies.length, 10);
  assert.equal(decodeAccountDocument(pad(Buffer.from('{"kind":"unblockSync","peerAci":"55555555-5555-4555-8555-555555555555","timestamp":1,"v":1}', 'utf8'))), null);
});

test('the transcribed MSGR-2.5 route facts match the production client, and the record names their source', () => {
  assert.equal(record.serverRoutes.path, blocksPath);
  assert.match(record.serverRoutes.source, /msgr-server src\/accounts\/block-routes\.ts/);
  assert.match(record.serverRoutes.block, /^PUT \/v1\/accounts\/blocks\/<aci> -> 204 done \| 409 limit/);
  assert.match(record.serverRoutes.unblock, /^DELETE \/v1\/accounts\/blocks\/<aci> -> 204 done/);
  assert.match(record.serverRoutes.list, /NOT called/);
  assert.match(record.consumes.serverBlocks, /TRANSCRIBED/);
});

test('the copy: the iOS strings of record verbatim, and the shipped renderer uses them', async () => {
  // msgr-ios Sources/MsgrConversationFeature/ConversationPresenter+Interactions.swift (MSGR-5.7-IOS), transcribed verbatim.
  assert.deepEqual([record.copy.blockTitle, record.copy.unblockTitle, record.copy.blockedText, record.copy.requestActionFailedText],
    ['Block', 'Unblock', 'You blocked this person', 'Could not complete that. Try again.']);
  const script = await read('src/renderer/block.js'), html = await read('src/renderer/index.html'), requests = await read('src/renderer/requests.js');
  assert.ok(script.includes(`stateNode.textContent = shown ? '${record.copy.blockedText}' : 'Not blocked';`));
  assert.ok(script.includes(`opener.textContent = shown ? '${record.copy.unblockTitle}' : '${record.copy.blockTitle}';`));
  assert.ok(script.includes(`offline: '${record.copy.requestActionFailedText}'`));
  assert.ok(requests.includes(`block.textContent = '${record.copy.blockTitle}';`));
  assert.match(html, /<p id="block-copy-block" class="folder-confirm-copy">[^<]*Nothing is sent to them\.[^<]*<\/p>/, 'the confirm discloses that nothing reaches the person');
  assert.match(html, /<p id="block-copy-unblock" class="folder-confirm-copy" hidden>[^<]*don't come back[^<]*<\/p>/, 'and that Unblock resurrects nothing');
});
