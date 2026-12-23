import type electron from 'electron';
import type { BrowserWindow, Session, WebContents, WebContentsView } from 'electron';
import { fileURLToPath } from 'node:url';
import type { IceServer, LegAnswer, VideoArea } from './call.js';
import { createCallMediaLeg, type CallMediaEvents, type CallOutput, type HostMedia } from './call-media.js';
import type { HostLeg, ShareChoice, ShareOutcome } from './call-video.js';
import { callMediaPermission, mayCallMediaRequest } from './call-security.js';
import { mayNavigate, windowOpenAction, windowPreferences } from './security.js';

/**
 * MSGR-15.9-DESKTOP: the production media host of ONE call: a hidden, sandboxed BrowserWindow (src/renderer/call-media.html +
 * src/preload/call-media.cjs, its own private MessageChannelMain port, never the workspace's preload or registry) in ONE
 * in-memory, cache-less partition `msgr-call-media` (Electron never destroys a partition's session, so it is configured once;
 * MSGR-15.10-DESKTOP: its storage is no longer cleared after a call, because that regenerates Chromium's device-ID salt and breaks the IDs MSGR-15.14 listed). Its permission handlers grant ONLY a media request of its own bundled entrypoint's
 * main frame while that host's call is authorized, one type at a time and only a type that call was granted (MSGR-15.10-DESKTOP:
 * audio always, video only after THIS call's camera consent, speaker selection only with a chosen speaker; combined audio+video,
 * foreign frames, other documents and stopped hosts refused); only its own entrypoint and the two theme files load; no store, key,
 * path or account credential reaches it, only the call's TURN credential inside the offer / answer request. stop() mutes and
 * destroys a hidden window synchronously (a video view is closed at once, see below).
 *
 * MSGR-15.10-DESKTOP: a VIDEO call hosts the same page in a WebContentsView of the same partition instead of the hidden window
 * (a voice call is byte-for-byte what MSGR-15.9 shipped). MSGR-15.11-DESKTOP / MSGR-11.282-DESKTOP nit 1: the view is attached to the
 * contentView of the CALL's own window (call-window.ts current(); call-compose.ts wires `window` to it, never to the workspace window)
 * only while that window reports a video area AND may reveal media (call-window.ts mayReveal(): shown, unlocked, linked); its bounds are
 * the reported rectangle times that window's zoom, clamped to the window's content and to maxVideoWidth / maxVideoHeight (a named gap:
 * the board has no desktop call artboard, so the call card's own width bounds it). protect() hides it at once and stops the camera; stop()
 * removes it, crashes a renderer that was granted capture (the call-devices-host.ts pattern: a granted renderer can still own a
 * device after permission is revoked) and closes it; Electron reports the renderer gone a moment later (npm run call:video measures that), so the
 * view path is "requested at once", not "gone in the same turn". macOS asks the OS camera permission when the user turns THIS
 * call's camera on (the trusted click or the video place / accept, never at launch); a refusal is camera `denied`, voice goes on.
 */
export const callMediaPartition = 'msgr-call-media';
export const maxVideoWidth = 480, maxVideoHeight = 360;
/** MSGR-11.282-DESKTOP nit 2: call-window.css --cw-tile-radius (1.5rem at the 16 px base, iPadCall.dc.html:51): the radius of the .cw-video-area the view covers. */
export const callTileRadius = 24;
type Runtime = Pick<typeof electron, 'BrowserWindow' | 'MessageChannelMain' | 'session'> & { WebContentsView?: typeof electron.WebContentsView };
export type CallHostOptions = Readonly<{ output?: CallOutput; microphone?: () => Promise<boolean>; camera?: () => Promise<boolean>;
  window?: () => BrowserWindow | null; allowed?: () => boolean }>;

export function createElectronCallMedia(runtime: Runtime, options: CallHostOptions = {}) {
  const entry = new URL('../renderer/call-media.html', import.meta.url).href;
  const authorized = new Set<WebContents>(), grants = new Map<WebContents, Set<string>>();
  /** MSGR-15.12-DESKTOP: the ONE source the user chose for a host, handed to its getDisplayMedia once (never a list, never a thumbnail). */
  const pendingShare = new Map<WebContents, { id: string; name: string }>();
  let callSession: Session | null = null;
  const granted = (contents: WebContents | null): readonly string[] => (contents ? [...(grants.get(contents) ?? [])] : []);
  const privateSession = (): Session => {
    if (callSession) return callSession;
    const s = runtime.session.fromPartition(callMediaPartition, { cache: false });
    s.setPermissionRequestHandler((contents, permission, callback, details) => {
      const media = details as Electron.MediaAccessPermissionRequest;
      callback(callMediaPermission(authorized.has(contents) && contents.getURL() === entry, permission, entry, media.requestingUrl, media.isMainFrame === true, media.mediaTypes, granted(contents)));
    });
    s.setPermissionCheckHandler((contents, permission, _origin, details) => callMediaPermission(contents !== null && authorized.has(contents)
      && contents.getURL() === entry, permission, entry, details.requestingUrl, details.isMainFrame === true, [details.mediaType], granted(contents)));
    s.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !mayCallMediaRequest(details.url, entry) }));
    // MSGR-15.12-DESKTOP: a screen share. The host page asks getDisplayMedia; this answers ONLY the main frame of an authorized host at its own
    // entrypoint whose call holds the `display` grant, with the ONE source main stored for it (once), video only: audio is never granted and
    // every other request (another frame, a foreign entrypoint, an unauthorized or stopped host, no grant, a second ask, after unshare) is denied.
    s.setDisplayMediaRequestHandler((request, callback) => {
      const frame = request.frame;
      for (const contents of authorized) {
        if (!frame || contents.mainFrame !== frame || frame.url !== entry || contents.getURL() !== entry) continue;
        const source = pendingShare.get(contents);
        if (!source || !granted(contents).includes('display') || request.audioRequested || !request.videoRequested) break;
        pendingShare.delete(contents);
        callback({ video: source });
        return;
      }
      callback(null);
    });
    return (callSession = s);
  };
  return (events: CallMediaEvents, video = false): HostLeg => {
    const s = privateSession();
    const webPreferences = { ...windowPreferences(), session: s, preload: fileURLToPath(new URL('../preload/call-media.cjs', import.meta.url)),
      backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' as const };
    const view: WebContentsView | null = video && runtime.WebContentsView ? new runtime.WebContentsView({ webPreferences }) : null;
    const win = view ? null : new runtime.BrowserWindow({ show: false, webPreferences });
    const contents = (view ?? win as BrowserWindow).webContents;
    const { port1, port2 } = new runtime.MessageChannelMain();
    let dead = false, delivered = false, captured = false;
    const failures = new Set<() => void>(), queued: unknown[] = [];
    const fault = () => { if (!dead) for (const fn of failures) fn(); };
    contents.setWindowOpenHandler(() => windowOpenAction());
    contents.on('will-navigate', (event, target) => { if (!mayNavigate(target, entry)) { event.preventDefault(); fault(); } });
    contents.on('will-redirect', (event) => { event.preventDefault(); fault(); });
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('render-process-gone', fault);
    contents.on('did-fail-load', fault);
    win?.on('closed', fault);
    grants.set(contents, new Set(['audio']));

    // The video view: attached to the window options.window() answers only while a video area is reported and media may be revealed.
    // MSGR-11.282-DESKTOP nit 1: that is the CALL's own window (a page with no full-window overlay); the workspace window, whose #viewer, details
    // slide-over and MSGR-33.12 whiteout would sit under a native view, never parents it, and while the call window is not current layout() only hides.
    let area: VideoArea | null = null, attachedTo: BrowserWindow | null = null, shown = false, protectedNow = false, protects = 0, rounded = -1;
    const detach = () => {
      const w = attachedTo; attachedTo = null; shown = false;
      try { if (view && w && !w.isDestroyed()) w.contentView.removeChildView(view); } catch { /* the window is going */ }
    };
    const hide = () => { if (view && shown) { try { view.setVisible(false); } catch { /* destroyed */ } shown = false; } };
    const layout = (): void => {
      if (!view || dead) return;
      const w = options.window?.() ?? null;
      if (!area || !w || w.isDestroyed() || options.allowed?.() !== true) { hide(); return; }
      const zoom = w.webContents.getZoomFactor(), size = w.getContentSize(), width = size[0] ?? 0, height = size[1] ?? 0;
      const x = Math.min(Math.max(0, Math.round(area.x * zoom)), width), y = Math.min(Math.max(0, Math.round(area.y * zoom)), height);
      const bounds = { x, y, width: Math.max(0, Math.min(Math.round(area.width * zoom), maxVideoWidth, width - x)),
        height: Math.max(0, Math.min(Math.round(area.height * zoom), maxVideoHeight, height - y)) };
      if (attachedTo !== w) { detach(); w.contentView.addChildView(view); attachedTo = w; }
      view.setBounds(bounds);
      // MSGR-11.282-DESKTOP nit 2: a native view is square and opaque, so it would paint over the area's rounded corners: round it to the covered
      // area's radius (scaled by the zoom), once per change and always before the first setVisible(true). An Electron without the API stays square.
      if (typeof view.setBorderRadius === 'function') {
        const radius = Math.round(callTileRadius * zoom);
        if (radius !== rounded) { view.setBorderRadius(radius); rounded = radius; }
      }
      if (!shown) {
        view.setVisible(true); shown = true;
        if (protectedNow) { protectedNow = false; void leg.reveal().catch(() => undefined); } // the remote video only; never a camera
      }
    };

    const leg = createCallMediaLeg({
      post: (value) => { if (delivered) port1.postMessage(value); else queued.push(value); },
      onMessage: (fn) => { port1.on('message', (event) => fn(event.data)); port1.start(); },
      onFailure: (fn) => { failures.add(fn); },
      stop: () => {
        if (dead) return;
        dead = true; authorized.delete(contents); grants.delete(contents); pendingShare.delete(contents);
        try {
          detach();
          if (win) { if (!win.isDestroyed()) { try { if (!contents.isDestroyed()) contents.setAudioMuted(true); } finally { win.destroy(); } } }
          else if (!contents.isDestroyed()) {
            try { contents.setAudioMuted(true); if (captured && !contents.isCrashed()) contents.forcefullyCrashRenderer(); } finally { contents.close({ waitForBeforeUnload: false }); }
          }
          // Storage is NOT cleared here: the partition is in-memory, the host stores nothing, and clearing it regenerates Chromium's per-profile
          // device-ID salt (found by npm run call:video), which would make every device ID MSGR-15.14 listed fail `exact` in the next call.
        } finally { port1.close(); port2.close(); failures.clear(); queued.length = 0; }
      },
    }, (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); }, events, options.output ?? 'speaker');
    contents.once('did-finish-load', () => {
      if (dead) return;
      if (contents.mainFrame.url !== entry) { fault(); return; }
      authorized.add(contents);
      contents.mainFrame.postMessage('call-media.port', null, [port2]);
      delivered = true;
      for (const value of queued.splice(0)) port1.postMessage(value);
    });
    void contents.loadURL(entry).catch(fault);
    // The OS microphone permission (macOS TCC) is asked before the host opens the microphone; refused = mic-denied, nothing opened.
    const microphone = options.microphone ?? (() => Promise.resolve(true));
    const guarded = async <T>(work: () => Promise<T>, denied: T): Promise<T> => ((await microphone().catch(() => false)) ? work() : denied);
    const revokeShare = () => { grants.get(contents)?.delete('display'); pendingShare.delete(contents); };
    const chosen = (media?: HostMedia) => { captured = true; if (media && media.speaker !== '') grants.get(contents)?.add('speaker'); };
    return Object.freeze({ ...leg,
      offer: (servers: readonly IceServer[], media?: HostMedia) => guarded<LegAnswer>(() => { chosen(media); return leg.offer(servers, media); }, { kind: 'denied' }),
      answer: (servers: readonly IceServer[], sdp: string, media?: HostMedia) => guarded<LegAnswer>(() => { chosen(media); return leg.answer(servers, sdp, media); }, { kind: 'denied' }),
      /** On: the OS camera consent in context, then THIS call's video grant, then the host opens `device`; a refusal is `denied`. */
      camera: async (on: boolean, device: string) => {
        // Off revokes THIS call's video grant, as protect() does: only the next camera-on (below) grants it again.
        if (!on) { grants.get(contents)?.delete('video'); return leg.camera(false, ''); }
        // Media that may not be revealed now (hidden, minimized, locked, unlinked) never starts a camera, nor asks the OS for one; a
        // protect while the consent is pending refuses it too, so no grant is restored and no camera command follows the protect.
        const revealable = () => options.allowed?.() === true;
        if (!revealable()) return 'unavailable' as const;
        const mine = protects, consent = options.camera ?? (() => Promise.resolve(true));
        if (!await consent().catch(() => false)) return 'denied' as const;
        if (dead || mine !== protects || !revealable()) return 'unavailable' as const;
        grants.get(contents)?.add('video'); captured = true;
        return leg.camera(true, device);
      },
      // The video grant goes with the camera: only the user's next camera-on (above) grants it again.
      protect: () => { protects++; protectedNow = true; hide(); grants.get(contents)?.delete('video'); leg.protect(); },
      /** MSGR-15.12-DESKTOP: a share of the ONE chosen source. `display` is granted to THIS host only while it runs (hide / minimize leave it: that is not a lock);
       *  the host is marked captured, so stop() crashes its renderer (a granted capture can outlive a revoked permission), then the page is told. */
      share: async (choice: ShareChoice): Promise<ShareOutcome> => {
        if (dead) return 'unavailable';
        grants.get(contents)?.add('display'); pendingShare.set(contents, { id: choice.id, name: choice.label }); captured = true;
        let state: ShareOutcome = 'unavailable';
        try { state = await leg.share(choice.id, choice.kind === 'display' ? 'monitor' : 'window'); } finally { if (state !== 'on') revokeShare(); }
        return state;
      },
      unshare: () => { revokeShare(); leg.unshare(); },
      /** Whether media may be revealed now: call-video.ts reports a camera-on refused while it may not as `protected`. */
      revealable: () => options.allowed?.() === true,
      videoArea: (next: VideoArea) => { area = Object.freeze({ x: next.x, y: next.y, width: next.width, height: next.height }); layout(); },
    });
  };
}
