import type { MediaBridge } from './call-media.js';
import type { CallPeers } from './call-peer.js';
import type { CallSession, CallStatus } from './call.js';
import type { CapabilityContract, CapabilityHandlersFor } from './security.js';

/**
 * The call capabilities (MSGR-15.9-DESKTOP), reached only through dispatchCapability(). The renderer names the person
 * ONLY by the chat list's opaque row ref (call.place {ref}, re-derived here against the listed, unblocked direct chats by
 * call-peer.ts); no account id crosses either way. call.status / call.place / call.accept / call.end return a state, a
 * reason code and a `revision` that moves when who the call is with (or how they are shown) changes. call.peer answers
 * that person in the profiles.view shape (dispatcher-bounded): the MSGR-15.18-DESKTOP display fallback name and, when
 * one is shared, the decrypted profile picture's pixels; while the media protection holds, `protected` with no name or
 * pixels. call.mediaTask / call.mediaReport are the media bridge to the renderer's WebRTC peer (call-media.ts); the task's
 * `relay` field is the one reviewed carrier of the relay-only configuration and its short-lived TURN credential. Never a
 * message, key, SDP in a status, or credential outside `relay`.
 */
export type CallChannel = 'call.status' | 'call.place' | 'call.accept' | 'call.end' | 'call.peer' | 'call.mediaTask' | 'call.mediaReport';
type PeerView = CapabilityContract['call.peer']['response'];

export function callBoundary(session: () => CallSession, bridge: () => MediaBridge, peers: () => CallPeers): CapabilityHandlersFor<CallChannel> {
  const view = (s: CallStatus) => ({ schemaVersion: 1, state: s.state, reason: s.reason, revision: peers().revision(s.peer) });
  const empty = (state: 'none' | 'protected', revision: number): PeerView =>
    ({ schemaVersion: 1, found: false, name: '', about: '', members: 0, state, width: 0, height: 0, rgba: '', revision });
  return Object.freeze({
    'call.status': () => view(session().status()),
    'call.place': async ({ ref }: { ref: string }) => {
      const aci = peers().resolve(ref);
      return view(aci ? await session().place(aci) : session().status());
    },
    'call.accept': async () => view(await session().accept()),
    'call.end': async () => view(await session().end()),
    'call.peer': (): PeerView => {
      const p = peers(), aci = session().status().peer, revision = p.revision(aci);
      if (!p.revealAllowed()) return empty('protected', revision);
      const who = aci ? p.identity(aci) : null;
      if (!who) return empty('none', revision);
      const image = who.avatar;
      return { schemaVersion: 1, found: true, name: who.name, about: '', members: 0, state: image ? 'ready' : 'none',
        width: image?.width ?? 0, height: image?.height ?? 0, rgba: image ? Buffer.from(image.rgba).toString('base64') : '', revision };
    },
    'call.mediaTask': () => bridge().task(),
    'call.mediaReport': (report: { seq: number; task: string; sdp: string; candidates: string; state: string }) => bridge().report(report),
  });
}
