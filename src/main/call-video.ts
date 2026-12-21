import type { CallCandidate } from './call-codec.js';
import type { CallDevices, CallSelection } from './call-devices.js';
import type { CallMediaEvents, CallMediaLeg, HostMedia, hostCameraStates } from './call-media.js';
import type { CallLeg, CameraOutcome, IceServer, LegAnswer, LegEvents, VideoArea } from './call.js';

/**
 * MSGR-15.10-DESKTOP, main process only, pure (no electron import): the ONE place a call consumes MSGR-15.14's CallDevices.forCall.
 * bindCallMedia() builds call.ts's `media` port: every leg's offer / answer first awaits forCall(events, acquire), whose selection
 * (microphone ID, speaker ID, camera ID: exactly what Settings > Calls chose, a relaunch's sealed choice included) is what the call's
 * own media host is opened with. A forCall that answers nothing (not allowed now, a call already holds the devices) is a leg that
 * cannot start: the call ends failed-media with nothing sent. A microphone resolved OFF (nothing was ever chosen, or the chosen one is
 * unplugged) is the `off` answer: the host is never opened and call.ts shows the recoverable `mic-off`.
 *
 * What the call owns beyond MSGR-15.14: THIS call's camera. It starts on the selected camera (a video call, a camera chosen), toggles
 * on / off and switches to another LISTED camera (devices.deviceId resolves the picker's opaque ref to a raw ID, in main only); none of
 * that ever reaches callDevices.choose(), so the stored record is byte-identical afterwards and the next call starts from Settings again.
 * A camera that cannot start (`denied`, `unavailable`) never fails the call. forCall's Acquired carries `protect: protectCamera`, so the call
 * stays registered with CallDevices for its whole life and EVERY hide, minimize or lock (callDevices.protect()) stops the camera and the video sinks synchronously and leaves the microphone and the call
 * alone; an unlink ends the whole leg through stop(). Nothing logs; no device ID, label or frame leaves this module.
 */
export type VideoDevices = Pick<CallDevices, 'forCall' | 'deviceId' | 'refOf'>;
/** The call's media host as call-media-electron.ts builds it: the host leg plus the window-side video it owns. */
export type HostLeg = CallMediaLeg & { videoArea?(area: VideoArea): void; revealable?(): boolean };
export type CallHost = (events: CallMediaEvents, video: boolean) => HostLeg;

export function bindCallMedia(ports: { devices: VideoDevices; host: CallHost }): (events: LegEvents, video?: boolean) => CallLeg {
  return (events: LegEvents, video = false): CallLeg => {
    let host: HostLeg | null = null, held: { dispose(): void } | null = null, ready: (() => void) | null = null, stopped = false, starting = false;
    let cameraId: string | null = null; // the camera this call last had on (or was given): a toggle on goes back to it
    let protects = 0; // every protectCamera(): a camera-on that a protect overtook reports nothing, so the card stays `protected`
    let media: HostMedia = { microphone: '', speaker: '', video };
    const hostEvents: CallMediaEvents = { state: (s) => events.state(s),
      camera: (s: (typeof hostCameraStates)[number]) => { if (video) events.camera?.(s, ''); }, remoteVideo: (on) => { if (video) events.remoteVideo?.(on); } };
    /** The leg's devices, once: forCall's selection, the host opened with it. null = the microphone is OFF. */
    async function open(): Promise<HostLeg | null> {
      if (stopped || starting || host || held) throw new Error('call media busy');
      starting = true;
      const taken: { selection: CallSelection | null } = { selection: null };
      try {
        const acquired = await ports.devices.forCall({ ready: () => undefined, failed: () => undefined }, (chosen, forCall) => {
          taken.selection = chosen; ready = () => forCall.ready();
          return { dispose: () => protectCamera(), protect: () => protectCamera() };
        });
        if (!acquired) throw new Error('call devices unavailable');
        held = acquired;
      } finally { starting = false; }
      if (stopped) { held?.dispose(); held = null; throw new Error('call media stopped'); }
      const chosen = taken.selection;
      if (!chosen) throw new Error('call devices unavailable');
      if (chosen.microphone === null) return null;
      cameraId = video ? chosen.camera : null;
      media = { microphone: chosen.microphone, speaker: chosen.speaker, video };
      host = ports.host(hostEvents, video);
      return host;
    }
    const described = async (describe: (h: HostLeg) => Promise<LegAnswer>): Promise<LegAnswer> => {
      const h = await open();
      if (h === null) return { kind: 'off' };
      const answer = await describe(h);
      if (answer.kind === 'sdp') ready?.();
      return answer;
    };
    /** Synchronous: the camera stops now; the microphone, the speaker and the call go on. A voice call has no camera to stop. */
    function protectCamera(): void {
      if (!video || stopped || !host) return;
      protects++;
      host.protect();
      events.camera?.('protected', '');
    }
    return Object.freeze({
      offer: (servers: readonly IceServer[]) => described((h) => h.offer(servers, media)),
      answer: (servers: readonly IceServer[], sdp: string) => described((h) => h.answer(servers, sdp, media)),
      accept: (sdp: string) => (host ? host.accept(sdp) : Promise.reject(new Error('call media not open'))),
      candidates: (list: readonly CallCandidate[]) => (host ? host.candidates(list) : Promise.resolve()),
      mute: (on: boolean) => (host ? host.mute(on) : Promise.reject(new Error('call media not open'))),
      // MSGR-15.17-DESKTOP: the outgoing ringback goes to the call's own host, voice or video alike.
      ringback: (on: boolean) => (host ? host.ringback(on) : Promise.reject(new Error('call media not open'))),
      async camera(on: boolean, ref?: string): Promise<CameraOutcome> {
        const h = host;
        if (!video || stopped || !h) return null;
        if (!on) { await h.camera(false, ''); return { state: 'off', ref: '' }; }
        const id = ref === undefined ? cameraId : ports.devices.deviceId('camera', ref);
        if (id === null || id === '') return null; // no camera was chosen, or the ref is not a camera listed now: nothing is tried
        // Hidden, minimized or locked: no camera is tried and the card says `protected`, never the host's refusal `unavailable`.
        if (h.revealable?.() === false) return { state: 'protected', ref: '' };
        const mine = protects, state = await h.camera(true, id);
        if (stopped || mine !== protects) return null;
        if (state !== 'on' && h.revealable?.() === false) return { state: 'protected', ref: '' };
        if (state === 'on') cameraId = id;
        return { state, ref: state === 'on' ? ports.devices.refOf('camera', id) : '' };
      },
      protectCamera,
      videoArea: (area: VideoArea) => { if (video && !stopped) host?.videoArea?.(area); },
      stop(): void {
        if (stopped) return;
        stopped = true;
        const h = host, d = held; host = null; held = null;
        try { h?.stop(); } finally { try { d?.dispose(); } catch { /* the devices are released either way */ } }
      },
    });
  };
}
