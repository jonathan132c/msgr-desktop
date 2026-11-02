// MSGR-14.10-DESKTOP: the consumer proposal (contracts/msgr-14-10-desktop.yaml) against the production codec and its retained
// contract-gate receipts (test/fixtures/contracts/attachment-receipts.json, `npm run contract:attachment-receipts`): every
// consumed fact is the codec's own constant, and the receipts were produced for exactly this proposal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { attachmentMaxBytes, chunkPlaintextBytes, keyBytes, nonceBytes, tagBytes, uploadUrlPath, uploadUrlRequest } from '../dist/main/attachments-codec.js';
import { consumedNames, consumerMutations, upstreamMutations } from '../scripts/attachment-contract-receipts.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const sha = (text) => createHash('sha256').update(text).digest('hex');

test('the proposal consumes exactly the two published MSGR-5.5-IOS names and exposes nothing', async () => {
  const proposal = await read('contracts/msgr-14-10-desktop.yaml');
  assert.match(proposal, /^key: MSGR-14\.10-DESKTOP$/m);
  assert.match(proposal, /^exposes: \[\]$/m);
  assert.deepEqual([...proposal.matchAll(/^- name: (\S+)$/gm)].map((m) => m[1]), [...consumedNames]);
  assert.match(proposal, /- name: chunked-aead-v1\n {2}requires:\n {4}fields:\n {4}- algorithm\n {4}- keyBytes\n {4}- baseNonceBytes\n {4}- tagBytes\n {4}- chunkPlaintextBytes\n {4}- chunkNonce\n {4}- associatedData\n {4}- output\n {4}- vector\n/);
  assert.match(proposal, /- name: upload-url-request\n {2}requires:\n {4}fields:\n {4}- contentLength\n {4}wire:\n {6}contentLength:\n {8}name: contentLength\n {8}nullable: false\n {8}optional: false\n/);
});

test('every consumed fact is the production codec\'s constant (schemas/chunked-aead-v1.json and MSGR-5.1-SERVER, transcribed)', () => {
  assert.deepEqual([keyBytes, nonceBytes, tagBytes, chunkPlaintextBytes], [32, 12, 16, 1048576]);
  assert.equal(attachmentMaxBytes, 104_857_600, 'msgr-server ATTACHMENT_MAX_BYTES');
  assert.equal(uploadUrlPath, '/v1/attachments/upload-url');
  assert.deepEqual(Object.keys(JSON.parse(uploadUrlRequest(16))), ['contentLength'], 'the wire name the proposal requires');
});

test('the retained receipts were produced for THIS proposal, all pass, and retain no host path', async () => {
  const [proposal, raw] = await Promise.all([read('contracts/msgr-14-10-desktop.yaml'), read('test/fixtures/contracts/attachment-receipts.json')]);
  const receipts = JSON.parse(raw);
  assert.equal(receipts.ticket, 'MSGR-14.10-DESKTOP');
  assert.equal(receipts.consumerProposal.sha256, sha(proposal), 'a proposal change needs a fresh `npm run contract:attachment-receipts`');
  assert.deepEqual(receipts.assignedNames, { exposes: [], dependsOn: [...consumedNames] });
  assert.equal(receipts.allPass, true);
  assert.equal(receipts.scenarios.length, 2 + upstreamMutations.length + consumerMutations.length);
  assert.deepEqual(receipts.scenarios.map((s) => [s.expectedExit, s.exit]), receipts.scenarios.map((s) => [s.expectedExit, s.expectedExit]));
  const compatible = receipts.scenarios[0];
  assert.deepEqual([compatible.exit, compatible.producer.key], [0, 'MSGR-5.5-IOS']);
  for (const name of consumedNames) assert.ok(compatible.consumers[name].some((c) => c.key === 'MSGR-14.10-DESKTOP' && c.coverage === 'implemented-candidate-proposal'));
  assert.equal(receipts.scenarios.at(-1).countsAsEvidence, false, 'the no-op run is retained, never counted');
  assert.doesNotMatch(raw, /\/Users\/|\/home\/|\/tmp\/|[A-Z]:\\\\/);
});
