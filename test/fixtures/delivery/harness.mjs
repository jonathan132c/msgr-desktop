// TEST BUILD ONLY (MSGR-12.12-DESKTOP): the delivery composition as main.ts wires it, with fakes at the network edge only.
// PRODUCTION parts: the link flow's real linked store (unlink harness linkedDevice), the encrypted mailbox (outbox.ts), the
// delivery session (delivery.ts), the revocation watcher's reconnect loop (unlink.ts createUnlinkService over renewingPorts)
// and its socket factory (unlink-ports watchSocket with the session's SocketLink), and PUT /v1/messages (delivery-ports
// httpsSendMessages through observingCompat). FAKES: the platform WebSocket (a socket the test accepts/drops), msgr-server's
// mailbox semantics (delete-on-ack only; every unacked envelope is pushed again on the next connect), the HTTPS sender
// (records every request; answers from a script), the reconnect delay (released by the test) and the probe. Every wait is
// on a fake's own signal (a socket dialed, an ack received, a delay requested, the session's settled()), bounded and named.
import { createDeliverySession } from '../../../dist/main/delivery.js';
import { protocolHeaders } from '../../../dist/main/delivery-codec.js';
import { httpsSendMessages, observingCompat } from '../../../dist/main/delivery-ports.js';
import { renewingPorts } from '../../../dist/main/idle-expiry.js';
import { createMailbox } from '../../../dist/main/outbox.js';
import { httpsProbe, watchSocket } from '../../../dist/main/unlink-ports.js';
import { createUnlinkService } from '../../../dist/main/unlink.js';
import { linkedDevice, within } from '../unlink/harness.mjs';

export const origin = 'https://chat.example.test';
export const headers = protocolHeaders('0.1.0', 'darwin');

/** A signal queue: push() records an item and wakes waiters; next(i) resolves once item i exists. */
export function signals() {
  const items = [], waiters = [];
  return {
    items,
    push(item) { items.push(item); for (const w of waiters.splice(0)) w(); },
    next(i, name) {
      return within(new Promise((resolve) => {
        const check = () => { if (items.length > i) resolve(items[i]); else waiters.push(check); };
        check();
      }), name);
    },
  };
}

/** msgr-server's mailbox for this device: envelopes stay until acked; a connect pushes every unacked one, oldest first. */
export function fakeServer(order = []) {
  const pending = new Map(), acks = signals(), ignored = [];
  return {
    pending, acks, ignored, order,
    deposit(frame) { pending.set(JSON.parse(frame).guid.toLowerCase(), frame); },
    drainTo(socket) { for (const frame of pending.values()) socket.push(frame); },
    // parseAck(): exactly {"ack": "<guid>"}; anything else is ignored, never deletes.
    clientFrame(text) {
      let frame; try { frame = JSON.parse(text); } catch { ignored.push(text); return; }
      if (!frame || Object.keys(frame).length !== 1 || typeof frame.ack !== 'string') { ignored.push(text); return; }
      pending.delete(frame.ack.toLowerCase()); order.push(`ack ${frame.ack}`); acks.push(frame.ack);
    },
  };
}

/** Wraps a store so a chosen put can be failed (fault injection) and every landed put is signalled and ordered. */
function faultableStore(current, order) {
  const faults = { put: null }, landed = signals();
  return { faults, landed, store: () => {
    const s = current();
    return { ids: (ns) => s.ids(ns), get: (ns, id) => s.get(ns, id), put: async (ns, id, v) => {
      if (faults.put?.(ns, id)) throw new Error('disk full');
      await s.put(ns, id, v); order.push(`persisted ${ns}/${id}`); landed.push({ ns, id });
    } };
  } };
}

/**
 * `answer(request, n)` answers the n-th HTTPS request ({status, body}); default 200 {}. Returns the composed pieces plus
 * the fakes. `device` reuses an already linked device (a restart over the same store directory). `probeAnswer: 'http'`
 * composes the PRODUCTION revocation probe (unlink-ports httpsProbe through observingCompat, as main.ts does) over the
 * same scripted HTTPS fake, so GET /v1/devices is answered by `answer` too. `update` is the session's update port
 * (MSGR-16.13-DESKTOP; main.ts passes the verified updater's check); every call is also signalled on `updates`.
 */
export async function deliveryHarness({ answer = () => ({ status: 200, body: {} }), probeAnswer = 'linked', device = null, update = () => {}, calls = undefined } = {}) {
  const linked = device ?? await linkedDevice();
  const order = [], server = fakeServer(order), sockets = signals(), delays = signals(), requests = signals(), updates = signals();
  const store = faultableStore(() => linked.s.store, order);
  const mailbox = createMailbox(store.store);
  const http = async (method, path, auth, body) => {
    const request = { method, path, username: auth.username, body: body === undefined ? null : JSON.parse(body) };
    const reply = await answer(request, requests.items.length);
    requests.push(request);
    if (reply === 'network') throw new Error('request failed');
    return { status: reply.status, body: new Uint8Array(Buffer.from(JSON.stringify(reply.body))) };
  };
  const session = createDeliverySession({ context: () => linked.flow.context(), mailbox,
    send: httpsSendMessages(observingCompat(http, (advice) => session.incompatible(advice))),
    update: () => { updates.push({ state: session.status().state }); update(); },
    // MSGR-15.9-DESKTOP: the optional call sink, composed only when a test passes one (absent = the 12.12 behavior).
    ...(calls ? { calls } : {}) });
  const probe = probeAnswer === 'http' ? httpsProbe(observingCompat(http, (advice) => session.incompatible(advice))) : async () => probeAnswer;
  // The platform WebSocket, faked: accept() is the authenticated upgrade succeeding (then the server drains), drop() a close.
  const open = (url, sent) => {
    const listeners = {};
    const fire = (type, event) => { for (const fn of listeners[type] ?? []) fn(event); };
    const socket = { url, headers: sent, listeners, sent: [], closed: false,
      addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
      send: (text) => { socket.sent.push(text); server.clientFrame(text); },
      close() { socket.closed = true; },
      accept() { fire('open'); server.drainTo(socket); },
      push(frame) { fire('message', { data: frame }); },
      drop(code = 1006) { fire('close', { code }); } };
    sockets.push(socket);
    return socket;
  };
  const renewal = renewingPorts({ context: () => linked.flow.context(), watch: watchSocket(origin, open, Date.now, session.link(headers)),
    probe, markUnlink: async () => {}, deleteDevice: async () => 204, wipe: async () => {},
    delay: (ms) => { let release; const p = new Promise((r) => { release = r; });
      // `resumed` settles only after the watcher's own continuation of this delay ran (its reaction was registered first).
      delays.push({ ms, release: () => { release(); return p.then(() => undefined); } }); return p; },
    random: () => 1 }, async () => {});
  const service = createUnlinkService(renewal.ports);
  return { ...linked, linked, order, session, mailbox, server, sockets, delays, requests, updates, service, store, faults: store.faults,
    sends: () => requests.items.filter((r) => r.method === 'PUT'), cleanup: async () => { service.stop(); session.stop(); await linked.s.cleanup(); } };
}

/** A ciphertext batch for one recipient device (synthetic bytes; the session layer that encrypts is MSGR-12.7/12.8's). */
export const recipient = '6f1e2d3c-4b5a-4968-8776-655443322110';
export const batch = (n, device = 1) => [{ destinationDeviceId: device, destinationRegistrationId: 4242,
  type: 'ciphertext', content: Buffer.from(`queued-ciphertext-${n}`).toString('base64') }];
/** A server frame as DeviceConnection.drain() writes it. */
export const frame = (guid, n = 0, type = 'ciphertext') => JSON.stringify({ guid, type, sourceAci: recipient, sourceDeviceId: 1,
  timestamp: 1761700000000 + n, content: Buffer.from(`pushed-ciphertext-${n}`).toString('base64') });
export const guid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
