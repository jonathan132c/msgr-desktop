// TEST BUILD ONLY (MSGR-16.13-DESKTOP): the named protocol-compatibility cases, each driven end to end through the
// PRODUCTION composition with controlled network, time and state:
//   the delivery session + mailbox + revocation watcher (fixtures/delivery/harness.mjs, as main.ts wires them), its
//   REQUIRED update port bound to the REAL MSGR-16.17 updater (dist/main/updater.js) over the production staging port
//   (update-ports fileStage) and the Ed25519-signed fixture feed (fixtures/update/make-fixtures.mjs), the production
//   capability dispatcher over the real delivery + update boundaries, and the production renderer script
//   (src/renderer/delivery.js) through fixtures/delivery/delivery-ui.mjs.
// FAKES only at the edge: the HTTPS sender (scripted answers), the platform socket, the reconnect delay, the updater's
// timer (never fires on its own) and the OS installer hand-off (records the path it would open).
// The 426 answers are the retained MSGR-1.11-SERVER vector (server-compat-vectors.json) and two variants of it: its
// error.code lower-cased (an off-schema peer answer: NOT an incompatibility) and its accepted range moved below this
// client's protocol (an attempted downgrade: the client must still stop, never retry with protocol 0 or without the header).
// runCompatCase() returns a host-independent transcript (no paths, credentials or timestamps): write-retained.mjs retains
// one per case under retained/, and test/delivery-update.test.mjs fails if the production path no longer produces it.
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { deliveryBoundary } from '../../../dist/main/delivery-boundary.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { updateBoundary } from '../../../dist/main/update-boundary.js';
import { fileStage } from '../../../dist/main/update-ports.js';
import { createUpdater } from '../../../dist/main/updater.js';
import { currentVersion, feedUrl, platform, trusted, updateCases } from '../update/make-fixtures.mjs';
import { fakeTimer, fixtureFetch } from '../update/run-case.mjs';
import { batch, deliveryHarness, frame, guid, recipient, signals } from './harness.mjs';
import { loadDeliveryUi } from './delivery-ui.mjs';

export const vectors = JSON.parse(await readFile(new URL('./server-compat-vectors.json', import.meta.url), 'utf8'));
const refusal = vectors.responses.incompatible;
const entry = 'file:///app/dist/renderer/index.html';

/** The named cases: the server's answer to every PUT /v1/messages and whether it is an incompatibility. */
export const compatCases = Object.freeze([
  { name: 'compatible', answer: { status: 200, body: {} }, incompatible: false },
  { name: 'too-old', answer: refusal, incompatible: true },
  { name: 'incompatible-peer-off-schema', incompatible: false,
    answer: { status: 426, body: { ...refusal.body, error: { ...refusal.body.error, code: refusal.body.error.code.toLowerCase() } } } },
  { name: 'attempted-downgrade', incompatible: true,
    answer: { status: 426, body: { ...refusal.body, compat: { acceptedMin: 0, acceptedMax: 0, updateUrl: 'https://downgrade.example.test/protocol-0' } } } },
]);

/** A real updater over fixture ports. `updateCase` names a fixtures/update case; `configured: false` has no feed/trust root. */
export async function fixtureUpdater({ updateCase = 'trusted', configured = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-16-13-update-'));
  const chosen = updateCases().find((c) => c.name === updateCase);
  const fetches = [], installs = [], timer = fakeTimer();
  const updater = createUpdater({ currentVersion, platform, feedUrl: configured ? feedUrl : null, trustRoot: configured ? trusted.trustRoot : null,
    fetch: fixtureFetch(chosen, fetches), stage: fileStage(join(dir, 'pending')), install: async (path) => { installs.push(path); },
    timer: timer.port, firstCheckMs: 1000, intervalMs: 3600000 });
  return { updater, fetches, installs, timer, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/**
 * Runs one case. Two queued sends, then the authenticated connect (the flush meets the case's answer), a pushed envelope,
 * a network drop and the reconnect (the attempted retry), then the Messages region through the production dispatcher;
 * when the prompt offers Install, the user clicks it.
 */
export async function runCompatCase(c, options = {}) {
  const u = await fixtureUpdater(options);
  const checks = signals();
  const h = await deliveryHarness({ answer: () => c.answer, update: () => { checks.push(u.updater.check()); } });
  const logged = [], methods = ['log', 'info', 'warn', 'error', 'debug', 'trace'], saved = methods.map((m) => console[m]);
  try {
    for (const m of methods) console[m] = () => { logged.push(m); };
    for (const n of [1, 2]) await h.session.enqueue({ id: `q${n}`, destinationAci: recipient, timestamp: n, messages: batch(n) });
    h.service.start(); const first = await h.sockets.next(0, 'socket'); first.accept();
    await h.requests.next(0, 'first PUT answered'); await h.session.settled();
    let offer = null;
    if (c.incompatible) offer = await checks.next(0, 'verified update check started by the incompatibility').then((p) => p);
    h.server.deposit(frame(guid(1), 1)); first.push(frame(guid(1), 1)); await h.session.settled();
    first.drop(1006); await (await h.delays.next(0, 'backoff')).release(); (await h.sockets.next(1, 'reconnect')).accept();
    await h.session.settled();
    const handlers = Object.freeze({ ...updateBoundary(u.updater), ...deliveryBoundary(() => h.session) });
    const ui = await loadDeliveryUi((channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload: structuredClone(payload) }));
    const shown = [await ui.rendered(1)];
    if (!ui.nodes['delivery-update-install'].hidden) { ui.click('delivery-update-install'); shown.push(await ui.rendered(2)); }
    for (const [i, m] of methods.entries()) console[m] = saved[i];
    return {
      case: c.name,
      serverAnswer: { status: c.answer.status, code: c.answer.body?.error?.code ?? null },
      requests: h.requests.items.map((r) => `${r.method} ${r.path}`),
      upgrades: h.sockets.items.map((s) => ({ 'x-msgr-protocol': s.headers['x-msgr-protocol'] ?? null, 'x-msgr-client': s.headers['x-msgr-client'] ?? null })),
      acks: h.server.acks.items.length,
      delivery: h.session.status(),
      outbox: h.mailbox.outbox().map((e) => [e.id, e.state]),
      updateStarts: h.updates.items.length,
      updaterTimer: u.timer.pending.size !== 0 ? 'scheduled, not fired' : 'never scheduled',
      updateRequests: u.fetches,
      offer: offer && { state: offer.state, reason: offer.reason, offeredVersion: offer.offeredVersion },
      ui: shown,
      uiChannels: ui.calls.map((call) => call.channel),
      installedArtifacts: u.installs.map((p) => basename(p)),
      consoleOutput: logged.length,
    };
  } finally {
    for (const [i, m] of methods.entries()) console[m] = saved[i];
    await h.cleanup(); await u.cleanup();
  }
}
