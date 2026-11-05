// TEST BUILD ONLY (MSGR-12.8-DESKTOP): the pre-fix red run's driver for the provisioning key-lifecycle revision, kept so the
// retained logs can be reproduced. It links a fresh real store through the link flow of the build named by `--dist <dir>`
// (default: this worktree's dist/) with a `history` port composed, then reports whether that port received the provisioning
// channel still open and a link-session key holder that opens the phone's decision. Before MSGR-12.8-DESKTOP the flow knew
// no such port: it closed the channel and discarded the only key the decision is sealed to, so no decision could ever be
// read (exit 1, RED). Run: `node test/fixtures/history/prefix-red.mjs --dist <pre-fix checkout>/dist`; retained output:
// fixtures/history/retained/prefix-red-provisioning.log (pre-fix build) and prefix-green-provisioning.log (this build).
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fakeSecretStore } from '../fake-secret-store.mjs';
import { aci, controlledPorts, linkCode, newIdentity, plaintextJson, respondWith, seal, serverResponses } from '../provisioning/phone.mjs';
import { decisionJson, sealDecision } from './phone.mjs';

const at = process.argv.indexOf('--dist');
const dist = resolve(at > 0 ? process.argv[at + 1] : new URL('../../../dist', import.meta.url).pathname);
const load = (file) => import(pathToFileURL(join(dist, 'main', file)).href);
const [{ openDeviceStore }, { createLinkFlow }, { linkNative }, { decodeEnvelope, parseLinkUri }] = await Promise.all(
  ['device-store.js', 'provisioning.js', 'link-native.js', 'link-codec.js'].map(load));
const dir = await mkdtemp(join(tmpdir(), 'msgr-history-prefix-'));
try {
  const opened = await openDeviceStore(dir, fakeSecretStore().store);
  if (!opened.ok) throw new Error('store did not open');
  const handoffs = [];
  const controlled = controlledPorts({ native: linkNative, store: opened.store, respond: respondWith(serverResponses.linked) });
  const flow = createLinkFlow({ ...controlled.ports, history: (h) => handoffs.push(h) });
  const shown = await flow.newCode();
  const scanned = parseLinkUri(shown.uri), code = linkCode('B');
  controlled.channels[0].deliver(seal(plaintextJson({ aci, identityKeyPair: newIdentity(), linkCode: code }), scanned.key));
  const done = await flow.settled();
  const decision = decisionJson({ decision: 'startFresh', aci, deviceId: serverResponses.linked.body.deviceId, linkCode: code });
  const opens = handoffs[0]?.key?.open(decodeEnvelope(sealDecision(decision, scanned.key)))?.equals(decision) === true;
  const shownState = { build: at > 0 ? 'the --dist build (pre-fix checkout)' : 'this worktree dist', linked: done.state, handedOver: handoffs.length, channelOpen: controlled.channels[0].closed === false,
    decisionOpens: opens };
  process.stdout.write(`${JSON.stringify(shownState)}\n`);
  if (!(done.state === 'ready-for-initial-sync' && handoffs.length === 1 && shownState.channelOpen && opens)) {
    process.stdout.write('RED: after the link no history decision can be read (channel closed, link-session key discarded)\n');
    process.exitCode = 1;
  } else process.stdout.write('GREEN: the history import holds the open channel and a key that opens exactly the phone\'s decision\n');
  opened.store.close();
} finally { await rm(dir, { recursive: true, force: true }); }
