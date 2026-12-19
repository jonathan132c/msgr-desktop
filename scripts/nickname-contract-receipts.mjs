// Contract-gate receipts for MSGR-18.6-DESKTOP: `node scripts/nickname-contract-receipts.mjs --kit <gantry checkout> --instance <MSGR
// board dir>`. This ticket exposes no handoff and consumes the published MSGR-18.5-IOS record (msgr-nickname-sync-v1: the
// own-account nicknameSync), so every receipt runs the run-ticket-lane's own contract_gate.py for that UPSTREAM PRODUCER against
// an ISOLATED copy of the instance contract store (never the live store) holding this round's candidate consumer proposal
// (contracts/msgr-18-6-desktop.yaml): the producer unchanged (compatible), deliberate field / wire / nullable / optional / enum
// mutations of its copy (each must break this consumer and name it), mutations of THIS consumer's requirements (a rename breaks,
// an assertion the producer never publishes is unverifiable: exit 2) and a store without this consumer (a rejected no-op). The
// machinery is scripts/quote-contract-receipts.mjs collectConsumerReceipts (with this upstream); only the ticket, the proposal,
// the upstream and the scenarios differ. The fixed key order, the grapheme rule and the own-aci / newest-timestamp rules are NOT
// mock-checkable: test/nickname-sync.test.mjs proves them on the production path. Writes
// test/fixtures/contracts/nickname-receipts.json, which test/nickname-contract.test.mjs pins. No host path is retained.
import { stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { collectConsumerReceipts } from './quote-contract-receipts.mjs';

export const ticket = 'MSGR-18.6-DESKTOP';
export const proposalFile = 'contracts/msgr-18-6-desktop.yaml';
export const receiptsFile = 'test/fixtures/contracts/nickname-receipts.json';
const name = 'msgr-nickname-sync-v1';
export const upstream = Object.freeze({ key: 'MSGR-18.5-IOS', record: 'contracts/msgr-18-5-ios.yaml', storeName: 'msgr-18-5-ios.yaml', names: [name] });
const wire = (field, wireName, nullable = false, optional = false) =>
  `      ${field}:\n        name: ${wireName}\n        nullable: ${nullable}\n        optional: ${optional}\n`;

/** Mutations of the published producer record: each must break this consumer (exit 1, naming it). */
export const upstreamMutations = Object.freeze([
  { scenario: 'nickname required-field removal (upstream producer)', name, expectedExit: 1, from: '    - nicknameSync.nickname\n', to: '' },
  { scenario: 'peerAci wire-name mismatch (upstream producer)', name, expectedExit: 1,
    from: '      nicknameSync.peerAci:\n        name: peerAci\n', to: '      nicknameSync.peerAci:\n        name: peer\n' },
  { scenario: 'nickname nullable boundary (upstream producer)', name, expectedExit: 1,
    from: wire('nicknameSync.nickname', 'nickname'), to: wire('nicknameSync.nickname', 'nickname', true, false) },
  { scenario: 'timestamp optional boundary (upstream producer)', name, expectedExit: 1,
    from: wire('nicknameSync.timestamp', 'timestamp'), to: wire('nicknameSync.timestamp', 'timestamp', false, true) },
  { scenario: 'kind enum spelling boundary (upstream producer)', name, expectedExit: 1,
    from: '        enum:\n        - nicknameSync\n', to: '        enum:\n        - nicknameSyncV2\n' },
]);
/** Mutations of THIS consumer's requirements, checked against the unchanged published producer. */
export const consumerMutations = Object.freeze([
  { scenario: 'consumer renames the nickname field it reads (candidate consumer change)', name, expectedExit: 1,
    from: '      nicknameSync.nickname:\n        name: nickname\n', to: '      nicknameSync.nickname:\n        name: name\n' },
  { scenario: 'consumer asserts a field the producer record never publishes (unverifiable)', name, expectedExit: 2,
    from: wire('nicknameSync.nickname', 'nickname').trimEnd(), to: `${wire('nicknameSync.nickname', 'nickname')}${wire('nicknameSync.label', 'label').trimEnd()}` },
]);

export const collectNicknameReceipts = ({ kit, instance }) => collectConsumerReceipts({ kit, instance, ticket, proposalFile,
  storeName: 'msgr-18-6-desktop.yaml', generatedBy: 'scripts/nickname-contract-receipts.mjs', upstreamMutations, consumerMutations,
  tmpPrefix: 'msgr-nickname-receipts-', upstream });

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const arg = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : undefined; };
  const kit = arg('--kit') && resolve(arg('--kit')), instance = arg('--instance') && resolve(arg('--instance'));
  if (!kit || !instance || !(await stat(join(instance, 'contracts')).catch(() => null))) {
    console.error('usage: node scripts/nickname-contract-receipts.mjs --kit <gantry checkout> --instance <MSGR board dir>'); process.exit(2);
  }
  const receipts = await collectNicknameReceipts({ kit, instance });
  await writeFile(join(root, receiptsFile), JSON.stringify(receipts, null, 2) + '\n');
  for (const s of receipts.scenarios) console.log(`${s.pass ? 'ok' : 'FAIL'} - ${s.scenario}: exit ${s.exit} (want ${s.expectedExit})`);
  process.exit(receipts.allPass ? 0 : 1);
}
