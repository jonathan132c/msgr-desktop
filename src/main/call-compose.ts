import { randomUUID } from 'node:crypto';
import { createMediaBridge, type MediaBridge } from './call-media.js';
import { callCipher, type CallCipher, type CallStore } from './call-native.js';
import { callEnvelopeSink, httpsTurn, sealedSignaling } from './call-ports.js';
import { createCallSession, type CallSession } from './call.js';
import type { CallEnvelopeSink } from './delivery.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import type { httpsAuthed } from './unlink-ports.js';

/**
 * The call composition main.ts runs (MSGR-15.9-DESKTOP), kept here so main.ts stays thin: the media bridge, the libsignal
 * call cipher over the encrypted store main.ts opened, the call session over the TURN fetch and the sealed signaling
 * sender, and the delivery sink that feeds the session from the watcher's ONE socket. A fresh composition follows every
 * relink; the old one is stopped by the shared wipe (stop(): tracks released, timers cancelled, nothing sent).
 */
export interface CallComposition {
  bridge: MediaBridge;
  cipher: CallCipher;
  session: CallSession;
  sink: CallEnvelopeSink;
  /** The scoped microphone permission's signal (security.ts callMediaPermission). */
  micWanted(): boolean;
}
export interface CallDeps {
  context(): LinkedDeviceContext;
  store(): CallStore | null;
  send: ReturnType<typeof httpsAuthed>;
  now(): number;
  timer(fn: () => void, ms: number): () => void;
}
export const systemCallTimer = (fn: () => void, ms: number): (() => void) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); };

export function composeCall(deps: CallDeps): CallComposition {
  const bridge = createMediaBridge(deps.timer);
  const cipher = callCipher(deps.store, deps.context);
  const session = createCallSession({ context: deps.context, turn: httpsTurn(deps.send),
    signal: sealedSignaling({ cipher, send: deps.send, context: deps.context, now: deps.now }), media: bridge.port, timer: deps.timer, newCallId: randomUUID });
  return Object.freeze({ bridge, cipher, session, sink: callEnvelopeSink(cipher, () => session), micWanted: () => bridge.port.active() });
}
