// Contract-gate receipts for MSGR-14.5-DESKTOP: `npm run contract:reaction-receipts -- --kit <gantry checkout> --instance <MSGR
// board dir>`. This ticket exposes no wire and consumes the published MSGR-7.5-IOS record (msgr-linked-account-state-v1: the
// sentSync whose nested `reaction` carries this account's reactions both ways), so every receipt runs the run-ticket-lane's own
// contract_gate.py for that UPSTREAM PRODUCER against an ISOLATED copy of the instance contract store (never the live store)
// holding this round's candidate consumer proposal (contracts/msgr-14-5-desktop.yaml): the producer unchanged (compatible),
// deliberate field / wire / nullable / optional mutations of its reaction entries (each must break this consumer and name it),
// mutations of THIS consumer's requirements, and a store without this consumer (a rejected no-op). The machinery is the
// MSGR-14.4-DESKTOP receipts script's (scripts/quote-contract-receipts.mjs, collectConsumerReceipts); only the ticket, the
// proposal and the scenarios differ. The peer reaction itself (msgr-ios docs/content-schema.md, MSGR-5.7-IOS) has no published
// store record: test/message-reaction-contract.test.mjs pins it against the verbatim vectors instead. Writes
// test/fixtures/contracts/reaction-receipts.json, which test/message-reaction-contract.test.mjs pins. No host path is retained.
import { stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { collectConsumerReceipts } from './quote-contract-receipts.mjs';

export const ticket = 'MSGR-14.5-DESKTOP';
export const receiptsFile = 'test/fixtures/contracts/reaction-receipts.json';
const name = 'msgr-linked-account-state-v1';
const wire = (field, wireName, nullable = false, optional = false) =>
  `      ${field}:\n        name: ${wireName}\n        nullable: ${nullable}\n        optional: ${optional}\n`;

/** Mutations of the published producer record: each must break this consumer (exit 1, naming it). */
export const upstreamMutations = Object.freeze([
  { scenario: 'reaction emoji required-field removal (upstream producer)', name, expectedExit: 1, from: '    - reaction.emoji\n', to: '' },
  { scenario: 'reaction targetAuthorAci wire-name mismatch (upstream producer)', name, expectedExit: 1,
    from: '      reaction.targetAuthorAci:\n        name: targetAuthorAci\n', to: '      reaction.targetAuthorAci:\n        name: authorAci\n' },
  { scenario: 'reaction remove nullable boundary (upstream producer)', name, expectedExit: 1,
    from: '      reaction.remove:\n        name: remove\n        nullable: false\n', to: '      reaction.remove:\n        name: remove\n        nullable: true\n' },
  { scenario: 'reaction targetTimestamp optional boundary (upstream producer)', name, expectedExit: 1,
    from: wire('reaction.targetTimestamp', 'targetTimestamp'), to: wire('reaction.targetTimestamp', 'targetTimestamp', false, true) },
]);
/** Mutations of THIS consumer's requirements, checked against the unchanged published producer. */
export const consumerMutations = Object.freeze([
  { scenario: 'consumer renames the emoji field it writes (candidate consumer change)', name, expectedExit: 1,
    from: '      reaction.emoji:\n        name: emoji\n', to: '      reaction.emoji:\n        name: reaction\n' },
  { scenario: 'consumer asserts a reaction field the producer record never publishes (unverifiable)', name, expectedExit: 2,
    from: wire('reaction.remove', 'remove').trimEnd(), to: `${wire('reaction.remove', 'remove')}${wire('reaction.reactorAci', 'reactorAci').trimEnd()}` },
]);

export const collectReactionReceipts = ({ kit, instance }) => collectConsumerReceipts({ kit, instance, ticket, proposalFile: 'contracts/msgr-14-5-desktop.yaml',
  storeName: 'msgr-14-5-desktop.yaml', generatedBy: 'scripts/reaction-contract-receipts.mjs', upstreamMutations, consumerMutations, tmpPrefix: 'msgr-reaction-receipts-' });

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const arg = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : undefined; };
  const kit = arg('--kit') && resolve(arg('--kit')), instance = arg('--instance') && resolve(arg('--instance'));
  if (!kit || !instance || !(await stat(join(instance, 'contracts')).catch(() => null))) {
    console.error('usage: node scripts/reaction-contract-receipts.mjs --kit <gantry checkout> --instance <MSGR board dir>'); process.exit(2);
  }
  const receipts = await collectReactionReceipts({ kit, instance });
  await writeFile(join(root, receiptsFile), JSON.stringify(receipts, null, 2) + '\n');
  for (const s of receipts.scenarios) console.log(`${s.pass ? 'ok' : 'FAIL'} - ${s.scenario}: exit ${s.exit} (want ${s.expectedExit})`);
  process.exit(receipts.allPass ? 0 : 1);
}
