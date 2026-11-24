// MSGR-16.1-DESKTOP local wire receipts. This is a desktop-PROPOSED contract with no published phone counterpart: these
// receipts pin the proposal, independent vector and compiled codec, NOT cross-repo contract-gate or live phone acceptance.
// Run after the controller builds: node scripts/privacy-contract-receipts.mjs. Writes only under this worktree.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { accountFamilies, accountStateWire, decodeAccountDocument, encodeAccountDocument, numberPrivacyEnums, numberPrivacyNullable,
  numberPrivacyOptional, numberPrivacyWire } from '../dist/main/account-sync-codec.js';
import { parseYamlSubset } from '../test/fixtures/contracts/yaml-subset.mjs';

export const ticket = 'MSGR-16.1-DESKTOP';
export const proposalFile = 'contracts/msgr-16-1-desktop.yaml';
export const receiptsFile = 'test/fixtures/privacy/retained/contract.json';
const root = new URL('../', import.meta.url);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const read = (file) => readFile(new URL(file, root));

export async function collectPrivacyReceipts() {
  const proposal = await read(proposalFile), vectorBytes = await read('test/fixtures/privacy/number-vector.json');
  const record = parseYamlSubset(proposal.toString('utf8')), vector = JSON.parse(vectorBytes.toString('utf8'));
  const spec = record.exposes[0].spec;
  assert.equal(record.key, ticket);
  assert.deepEqual(spec.fields, Object.keys(numberPrivacyWire));
  for (const [field, name] of Object.entries(numberPrivacyWire)) {
    assert.deepEqual(spec.wire[field], { name, nullable: numberPrivacyNullable.includes(field), optional: numberPrivacyOptional.includes(field),
      ...(numberPrivacyEnums[field] ? { enum: [...numberPrivacyEnums[field]] } : {}) });
  }
  const expected = Buffer.alloc(vector.paddedBytes);
  expected.write(vector.canonicalJson, 'utf8');
  assert.equal(vector.paddingBlock, 160);
  assert.equal(vector.paddedBytes, Math.ceil(Buffer.byteLength(vector.canonicalJson) / 160) * 160);
  const encoded = encodeAccountDocument(vector.document);
  assert.deepEqual(encoded, expected);
  assert.deepEqual(decodeAccountDocument(expected), vector.document);
  assert.equal(accountFamilies.length, 10);
  assert.equal(Object.keys(accountStateWire).some((key) => key.startsWith('numberPrivacySync.')), false);
  return { ticket, generatedBy: 'scripts/privacy-contract-receipts.mjs', coverage: 'local proposal/compiled codec/independent vector only',
    proposal: { file: proposalFile, sha256: digest(proposal) },
    vector: { file: 'test/fixtures/privacy/number-vector.json', sha256: digest(vectorBytes), paddedSha256: digest(encoded) },
    codec: { sourceSha256: digest(await read('src/main/account-sync-codec.ts')), compiledSha256: digest(await read('dist/main/account-sync-codec.js')) },
    wire: numberPrivacyWire, enums: numberPrivacyEnums, publishedFamilies: accountFamilies,
    deferred: ['live privacySync phone convergence', 'live numberPrivacySync phone convergence', 'workflow contract publication', 'OS screen reader/device/signing/release checks'] };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const receipt = await collectPrivacyReceipts();
  await writeFile(new URL(receiptsFile, root), `${JSON.stringify(receipt, null, 2)}\n`);
  process.stdout.write('Local privacy wire receipt retained; live phone and workflow contract evidence remain pending.\n');
}
