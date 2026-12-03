// Contract-gate receipts for MSGR-15.9-DESKTOP: `npm run contract:call-receipts -- --kit <gantry checkout> --instance
// <MSGR board dir>`. This ticket exposes no handoff and consumes three published contracts, so every receipt runs the
// run-ticket-lane's own contract_gate.py for an UPSTREAM PRODUCER against an ISOLATED copy of the instance contract store
// (never the live store) that holds this round's candidate consumer proposal (contracts/msgr-15-9-desktop.yaml):
//   - turn-credentials-response and content-document-call: the exact published MSGR-8.2-ANDROID record;
//   - msgr-linked-device-context-v1: the exact published MSGR-12.6-DESKTOP record.
// Each producer is run unchanged (compatible), with deliberate field/wire/nullable/optional/enum mutations of its copy
// (each must break this consumer and name it), and against deliberate mutations of THIS consumer's requirements; a store
// without this consumer is retained as a rejected no-op. The collector is the MSGR-12.12-DESKTOP one
// (scripts/delivery-contract-receipts.mjs collectConsumerReceipts) with this ticket's parameters. Writes
// test/fixtures/contracts/call-receipts.json, which test/call-contract.test.mjs pins. No host path is retained.
import { stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { collectConsumerReceipts } from './delivery-contract-receipts.mjs';

export const ticket = 'MSGR-15.9-DESKTOP';
export const proposalFile = 'contracts/msgr-15-9-desktop.yaml';
export const storeName = 'msgr-15-9-desktop.yaml';
export const receiptsFile = 'test/fixtures/contracts/call-receipts.json';
export const exposedNames = Object.freeze([]);
export const consumedNames = Object.freeze(['turn-credentials-response', 'content-document-call', 'msgr-linked-device-context-v1']);
export const upstreams = Object.freeze([
  { key: 'MSGR-8.2-ANDROID', record: 'contracts/msgr-8-2-android.yaml', storeName: 'msgr-8-2-android.yaml', names: ['turn-credentials-response', 'content-document-call'] },
  { key: 'MSGR-12.6-DESKTOP', record: 'contracts/msgr-12-6-desktop.yaml', storeName: 'msgr-12-6-desktop.yaml', names: ['msgr-linked-device-context-v1'] },
]);

const root = fileURLToPath(new URL('../', import.meta.url));
const wire = (field, nullable = false, optional = false) =>
  `      ${field}:\n        name: ${field}\n        nullable: ${nullable}\n        optional: ${optional}\n`;
const turn = 'turn-credentials-response', doc = 'content-document-call', context = 'msgr-linked-device-context-v1';
const android = 'MSGR-8.2-ANDROID', linker = 'MSGR-12.6-DESKTOP';

/** Mutations of the selected upstream producer records: each must break this consumer (exit 1, naming it). */
export const upstreamMutations = Object.freeze([
  { scenario: 'turn required-field removal: password (upstream producer)', upstream: android, name: turn, expectedExit: 1, from: '    - password\n', to: '' },
  { scenario: 'turn wire-name mismatch: uris -> urls (upstream producer)', upstream: android, name: turn, expectedExit: 1,
    from: '      uris:\n        name: uris\n', to: '      uris:\n        name: urls\n' },
  { scenario: 'turn nullable boundary: username may be null (upstream producer)', upstream: android, name: turn, expectedExit: 1,
    from: wire('username'), to: wire('username', true) },
  { scenario: 'call document required-field removal: video (upstream producer)', upstream: android, name: doc, expectedExit: 1, from: '    - video\n', to: '' },
  { scenario: 'call document wire-name mismatch: sdp -> description (upstream producer)', upstream: android, name: doc, expectedExit: 1,
    from: '      sdp:\n        name: sdp\n', to: '      sdp:\n        name: description\n' },
  { scenario: 'call document optional boundary: callId may be absent (upstream producer)', upstream: android, name: doc, expectedExit: 1,
    from: wire('callId'), to: wire('callId', false, true) },
  { scenario: 'context required-field removal: identityKeyPair (upstream producer)', upstream: linker, name: context, expectedExit: 1,
    from: '    - identityKeyPair\n', to: '' },
  { scenario: 'context enum boundary: a new state (upstream producer)', upstream: linker, name: context, expectedExit: 1,
    from: '        - ready-for-initial-sync\n', to: '        - ready-for-initial-sync\n        - linking\n' },
]);
/** Mutations of THIS consumer's requirements, checked against the unchanged published producers. */
export const consumerMutations = Object.freeze([
  { scenario: 'consumer optional boundary: requires sdp present (candidate consumer change)', upstream: android, name: doc, expectedExit: 1,
    from: wire('sdp', false, true), to: wire('sdp', false, false) },
  { scenario: 'consumer renames a field it decodes: callId -> id (candidate consumer change)', upstream: android, name: doc, expectedExit: 1,
    from: '      callId:\n        name: callId\n', to: '      callId:\n        name: id\n' },
  { scenario: 'consumer asserts a field the producer never publishes (unverifiable)', upstream: android, name: turn, expectedExit: 2,
    from: wire('username'), to: wire('username') + wire('realm') },
]);
export const callSpec = Object.freeze({ ticket, proposalFile, storeName, upstreams, upstreamMutations, consumerMutations, exposedNames, consumedNames,
  generatedBy: 'scripts/call-contract-receipts.mjs', tmpPrefix: 'msgr-call-receipts-' });

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const arg = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : undefined; };
  const kit = arg('--kit') && resolve(arg('--kit')), instance = arg('--instance') && resolve(arg('--instance'));
  if (!kit || !instance || !(await stat(join(instance, 'contracts')).catch(() => null))) {
    console.error('usage: node scripts/call-contract-receipts.mjs --kit <gantry checkout> --instance <MSGR board dir>'); process.exit(2);
  }
  const receipts = await collectConsumerReceipts(callSpec, { kit, instance });
  await writeFile(join(root, receiptsFile), JSON.stringify(receipts, null, 2) + '\n');
  for (const s of receipts.scenarios) console.log(`${s.pass ? 'ok' : 'FAIL'} - ${s.scenario}: exit ${s.exit} (want ${s.expectedExit})`);
  process.exit(receipts.allPass ? 0 : 1);
}
