import { decodeEnvelopeFrame, encodeAck, type CompatAdvice, type DeliveredEnvelope, type OutgoingMessage, type SendAnswer } from './delivery-codec.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import type { FlushResult, Mailbox, OutboxEntry } from './outbox.js';
import type { DeliveryConnection, FrameSink, SocketLink } from './unlink-ports.js';
import type { DeviceAuth } from './unlink.js';

/**
 * The delivery session (MSGR-12.12-DESKTOP): desktop has no push service (no mobile push token is ever registered), so while
 * the app runs, including in the tray, the ONE authenticated per-device socket is the delivery channel. That socket is
 * owned by the MSGR-12.9-DESKTOP revocation watcher (unlink.ts): it reconnects with bounded, jittered backoff, stop()
 * cancels a pending reconnect for good, and a revocation close still wipes. This session attaches to each socket the
 * watcher opens (unlink-ports SocketLink) and, per opened socket:
 *   - every pushed envelope is decoded strictly, persisted to the encrypted inbox and only THEN acknowledged with
 *     {"ack": guid}; a failed persist sends no ack, so the server keeps it and redelivers it on the next connect. A
 *     redelivered guid already stored is a duplicate (no second record) and is acknowledged again;
 *   - the outbox is flushed oldest first over PUT /v1/messages/:aci, or PUT /v1/groups/:id/messages for a group entry
 *     (MSGR-14.1-DESKTOP; outbox.ts: sent is persisted, 409/410 park);
 *   - MSGR-14.3-DESKTOP: sendNow() sends one ephemeral batch (typing) once while online, bypassing the outbox entirely: no
 *     entry is written, nothing is retried or parked, and a reconnect can never send it; its answer still goes to `answered`;
 * A 426 PROTOCOL_INCOMPATIBLE answer (on a flush or on the watcher's probe) makes the session `incompatible` for good:
 * it stops flushing and acknowledging, exposes the server's accepted range and update destination, and never retries
 * with another protocol version. Messages are opaque ciphertext here; nothing decrypts, logs or reaches the renderer
 * but a state and two counts.
 * MSGR-16.13-DESKTOP: that 426 is the ONE incompatibility signal (msgr-protocol-compatibility-v1, MSGR-1.11-SERVER). The
 * first time it lands on a running session, the REQUIRED `update` port is called once, with no argument: main.ts starts
 * the MSGR-16.17-DESKTOP signature-verified updater check, whose verified offer the renderer's update prompt shows. The
 * server's compat.updateUrl is unauthenticated advice; it is never passed on, opened or logged.
 * MSGR-15.9-DESKTOP: call signaling rides the same socket. With the OPTIONAL `calls` port composed, a pushed envelope of
 * type `call` goes to that sink instead of the inbox (signaling is acted on, never kept as history, like msgr-android's
 * receiver) and is acknowledged only after the sink's promise resolved; a sink that throws gets no ack, so the server
 * redelivers it. The sink also hears whether the socket is up (connection(true) on each attach, false when none is
 * left). Without the port, every envelope, `call` included, is persisted-then-acked exactly as before.
 */
export interface CallEnvelopeSink {
  receive(envelope: DeliveredEnvelope): Promise<void>;
  connection?(online: boolean): void;
}
export type DeliveryState = 'unlinked' | 'offline' | 'online' | 'incompatible';
export const deliveryStates = Object.freeze(['unlinked', 'offline', 'online', 'incompatible'] as const);
export interface DeliveryPorts {
  context(): LinkedDeviceContext;
  mailbox: Mailbox;
  send(auth: DeviceAuth, entry: OutboxEntry): Promise<SendAnswer>;
  /** Starts the verified update flow; called once, when the running session first becomes incompatible. */
  update(): void;
  /**
   * MSGR-12.7-DESKTOP: told about each envelope newly persisted to the inbox (after the write landed, before the ack;
   * never for a duplicate). The inbox stays the durable source: a consumer that misses one replays the inbox at start.
   */
  received?(envelope: DeliveredEnvelope): void;
  /**
   * MSGR-12.7-DESKTOP: told the server's answer to each flushed entry (never for a send that threw). The outbox still
   * records it exactly as before (sent / parked); a consumer only learns, e.g. a 409's device lists, to correct its next send.
   */
  answered?(entry: OutboxEntry, answer: SendAnswer): void;
  /**
   * MSGR-12.11-DESKTOP: told once per opened (authenticated) socket, after its flush started, so a consumer can re-send
   * what it could not queue while offline. Its failure never changes the session.
   */
  connected?(): void;
  /** MSGR-15.9-DESKTOP: where `call` envelopes go (handled, then acked); absent = inbox like every other type. */
  calls?: CallEnvelopeSink;
}
export type DeliveryStatus = Readonly<{ state: DeliveryState; pending: number; parked: number }>;
export interface DeliverySession {
  /** The SocketLink the watcher's socket factory takes: the compatibility headers plus attach(). */
  link(headers: Readonly<Record<string, string>>): SocketLink;
  /** Called with each opened socket; returns how its frames and its end are handled. */
  attach(connection: DeliveryConnection): FrameSink;
  /** Queues one already-encrypted send (pending, visible) and flushes at once when online. */
  enqueue: Mailbox['enqueue'];
  /**
   * MSGR-14.3-DESKTOP: sends one already-encrypted EPHEMERAL batch (typing) once, now, never through the persisted outbox and
   * never retried, parked or kept: null at once when offline/unlinked/incompatible/stopped or when the send threw, else the
   * server's answer, which also reaches `answered`, so a 409/410 corrects the device set exactly as for an outbox entry.
   */
  sendNow(input: { id: string; destinationAci: string; timestamp: number; messages: readonly OutgoingMessage[] }): Promise<SendAnswer | null>;
  /** Flushes the outbox when online; null when nothing may be sent (offline, unlinked, incompatible, stopped). */
  flush(): Promise<FlushResult | null>;
  /** Enters the terminal incompatible state with the server's advice. */
  incompatible(advice: CompatAdvice): void;
  advice(): CompatAdvice | null;
  status(): DeliveryStatus;
  /** Resolves when every frame and flush started so far has finished (tests and the probe wait on it). */
  settled(): Promise<void>;
  /** Stops for good: no more acknowledgements or sends from this session. */
  stop(): void;
}
/** How many back-to-back flush passes pick up entries queued while a flush ran. */
export const maxFlushPasses = 8;

export function createDeliverySession(ports: DeliveryPorts): DeliverySession {
  let stopped = false, compat: CompatAdvice | null = null, open = 0, flushing: Promise<FlushResult | null> | null = null;
  const inFlight = new Set<Promise<unknown>>();
  const track = <T>(work: Promise<T>): Promise<T> => { inFlight.add(work); void work.finally(() => inFlight.delete(work)).catch(() => undefined); return work; };
  const linked = () => { const ctx = ports.context(); return ctx.state === 'ready-for-initial-sync' ? ctx : null; };
  const state = (): DeliveryState => (compat ? 'incompatible' : !linked() ? 'unlinked' : open > 0 && !stopped ? 'online' : 'offline');
  // The advice is kept for advice() only; the update port gets nothing from it, and its failure never changes the state.
  const enterIncompatible = (advice: CompatAdvice) => {
    if (compat) return;
    compat = Object.freeze({ ...advice });
    if (!stopped) { try { ports.update(); } catch { /* the terminal state stands either way */ } }
  };
  async function passes(): Promise<FlushResult | null> {
    let last: FlushResult | null = null;
    for (let pass = 0; pass < maxFlushPasses; pass++) {
      const ctx = linked();
      if (stopped || compat || !ctx || open === 0) return last;
      const auth = ctx.deviceAuth();
      last = await ports.mailbox.flush(async (entry) => {
        const answer = await ports.send(auth, entry);
        try { ports.answered?.(entry, answer); } catch { /* a consumer's failure never changes the outbox */ }
        return answer;
      });
      if (last.stopped === 'incompatible' && last.advice) enterIncompatible(last.advice);
      if (last.stopped !== null || ports.mailbox.counts().pending === 0) return last;
    }
    return last;
  }
  // A flush requested while one runs (e.g. an entry queued from an answered() hook) runs once more after it, so an entry
  // persisted after the running pass's last pending check is never left waiting for the next reconnect. A pass that
  // stopped (retry/incompatible) is not repeated: the next reconnect flushes, as before.
  let again = false;
  const flush = (): Promise<FlushResult | null> => {
    if (stopped || compat || open === 0 || !linked()) return Promise.resolve(null);
    if (flushing) { again = true; return flushing; }
    again = false;
    flushing = track(passes().catch(() => null).then((result) => {
      flushing = null;
      if (again && result?.stopped == null) { again = false; void flush(); }
      return result;
    }));
    return flushing;
  };
  const session: DeliverySession = Object.freeze({
    link: (headers: Readonly<Record<string, string>>): SocketLink => Object.freeze({ headers: Object.freeze({ ...headers }), attach: session.attach }),
    attach(connection: DeliveryConnection): FrameSink {
      if (stopped || compat) return Object.freeze({ frame: () => undefined, ended: () => undefined });
      open++;
      const tell = (online: boolean) => { try { ports.calls?.connection?.(online); } catch { /* the sink never changes delivery */ } };
      tell(true);
      let ended = false, chain: Promise<void> = Promise.resolve();
      // Frames are handled one at a time, in arrival order: each is persisted (or, for a call, handled) before its ack,
      // and a duplicate is seen.
      const handle = async (data: unknown) => {
        const envelope = decodeEnvelopeFrame(data);
        if (!envelope || stopped || compat) return;
        if (envelope.type === 'call' && ports.calls) {
          await ports.calls.receive(envelope);
          if (!ended && !stopped && !compat) connection.send(encodeAck(envelope.guid));
          return;
        }
        const stored = await ports.mailbox.receive(envelope);
        if (stored === 'stored') { try { ports.received?.(envelope); } catch { /* a consumer's failure never costs the ack */ } }
        if (!ended && !stopped && !compat) connection.send(encodeAck(envelope.guid));
      };
      void flush();
      try { ports.connected?.(); } catch { /* a consumer's failure never changes the session */ }
      return Object.freeze({
        frame: (data: unknown) => { chain = track(chain.then(() => handle(data)).catch(() => undefined)); },
        ended: () => { if (!ended) { ended = true; open--; if (open === 0) tell(false); } },
      });
    },
    enqueue: async (input: Parameters<Mailbox['enqueue']>[0]) => {
      if (stopped || !linked()) throw new Error('delivery unavailable');
      const entry = await ports.mailbox.enqueue(input);
      void flush();
      return entry;
    },
    sendNow: async (input: { id: string; destinationAci: string; timestamp: number; messages: readonly OutgoingMessage[] }) => {
      const ctx = linked();
      if (stopped || compat || open === 0 || !ctx) return null;
      const entry: OutboxEntry = Object.freeze({ id: input.id, destinationAci: String(input.destinationAci).toLowerCase(), timestamp: input.timestamp,
        messages: Object.freeze(input.messages.map((m) => Object.freeze({ ...m }))), state: 'pending' as const, reason: null });
      const answer = await track(ports.send(ctx.deviceAuth(), entry)).catch(() => null);
      if (!answer) return null;
      try { ports.answered?.(entry, answer); } catch { /* a consumer's failure never changes the session */ }
      if (answer.kind === 'incompatible') enterIncompatible(answer.advice);
      return answer;
    },
    flush,
    incompatible: enterIncompatible,
    advice: () => compat,
    status(): DeliveryStatus {
      let counts = { pending: 0, parked: 0 };
      try { if (linked()) counts = ports.mailbox.counts(); } catch { /* closed or unreadable store: nothing to show */ }
      return Object.freeze({ state: state(), pending: counts.pending, parked: counts.parked });
    },
    settled: async () => { while (inFlight.size > 0) await Promise.allSettled([...inFlight]); },
    stop: () => { stopped = true; },
  });
  return session;
}
