/**
 * The story video's ISOLATED decoder (MSGR-23.13-DESKTOP; no electron import: main.ts supplies the window, the tests a fake).
 * A story video's samples are decoded in a process of their own, never in the window that holds the window.msgr bridge:
 *   - each video gets a FRESH offscreen, OS-sandboxed renderer (playerWindowOptions(): offscreen, sandbox, context isolation, no
 *     preload, no Node, its own in-memory partition), destroyed (process and decoder state with it) when the video stops;
 *   - its session serves ONLY this scheme's two URLs (playerMayRequest(); every other request is cancelled, every permission
 *     denied by main.ts): the fixed page (playerPage: a <video>, a CSP admitting no script, style only inline and media only from
 *     this scheme) and the clip, the metadata-stripped file the media worker answered (media-decoder.ts video()), held here in
 *     memory and zeroed on stop;
 *   - what leaves it is PIXELS: the offscreen `paint` frames (at most playerFrameRate a second, the stage's 400 x 700), taken by
 *     poll() as RGBA (the platform bitmap's BGRA swapped) for stories.media to relay; its audio goes to the OS output and is muted
 *     by setAudioMuted(); pause / play are fixed scripts (no value from the renderer reaches them);
 *   - a lease: a video nobody polled for playerLeaseMs (the viewer moved on, closed, hid or crashed) is stopped; a page that
 *     reports a media error (its title, set by the fixed watch script), a renderer that dies or a load past playerLoadMs fails it.
 * One video at a time: play() stops the previous one first. Nothing here logs.
 */
export const storyPlayerScheme = 'msgr-story-player';
/** No `persist:` prefix: an in-memory session, nothing written to disk. */
export const storyPlayerPartition = 'msgr-story-player';
export const playerOrigin = `${storyPlayerScheme}://player/`;
export const playerClip = `${playerOrigin}clip`;
export const playerWidth = 400;
export const playerHeight = 700;
export const playerFrameRate = 24;
export const playerLeaseMs = 1500;
export const playerLoadMs = 10_000;
/** The largest frame edge relayed (the photo bound, media-decoder.ts viewEdge). */
export const playerFrameEdge = 1600;
export const playerPage = '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; '
  + `media-src ${storyPlayerScheme}:; style-src 'unsafe-inline'"><body style="margin:0;background:#000;overflow:hidden">`
  + `<video src="${playerClip}" preload="auto" playsinline style="display:block;width:100vw;height:100vh;object-fit:contain"></video>`;
// The fixed scripts run in the player page (executeJavaScript); none carries a value from anywhere.
export const watchScript = "(() => { const v = document.querySelector('video'); v.addEventListener('error', () => { document.title = 'error'; });"
  + " return new Promise((r) => { if (v.error) r('error'); else if (v.readyState >= 2) r('ready'); else {"
  + " v.addEventListener('loadeddata', () => r('ready'), { once: true }); v.addEventListener('error', () => r('error'), { once: true }); } }); })()";
export const playScript = "document.querySelector('video').play().then(() => true, () => false)";
export const pauseScript = "(document.querySelector('video').pause(), true)";

/** The player window's BrowserWindow options (main.ts passes them verbatim). */
export function playerWindowOptions() {
  return Object.freeze({ show: false, width: playerWidth, height: playerHeight, useContentSize: true, frame: false, skipTaskbar: true, focusable: false,
    webPreferences: Object.freeze({ offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false, webSecurity: true, partition: storyPlayerPartition, backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required' as const, spellcheck: false, devTools: false, webviewTag: false, navigateOnDragDrop: false }) });
}
/** The player session's request filter: only the page and the clip. */
export const playerMayRequest = (url: string) => url === playerOrigin || url === playerClip;
/** The scheme's answer for `url`: the page, the clip while one plays, else 404 with nothing. */
export function playerResponse(url: string, clip: Uint8Array | null): Readonly<{ status: number; type: string; body: Uint8Array | string }> {
  if (url === playerOrigin) return { status: 200, type: 'text/html; charset=utf-8', body: playerPage };
  if (url === playerClip && clip) return { status: 200, type: 'video/mp4', body: clip };
  return { status: 404, type: 'text/plain', body: '' };
}

export interface PlayerImage { getSize(): { width: number; height: number }; toBitmap(): Uint8Array }
export interface PlayerContents {
  loadURL(url: string): Promise<void>;
  executeJavaScript(code: string): Promise<unknown>;
  setAudioMuted(muted: boolean): void;
  setFrameRate(fps: number): void;
  on(event: string, listener: (...args: never[]) => void): unknown;
}
export interface PlayerWindow { readonly webContents: PlayerContents; destroy(): void; isDestroyed(): boolean }
export interface PlayerPorts {
  /** A fresh player window (playerWindowOptions()). */
  open(): PlayerWindow;
  /** One-shot timer; returns its cancel. */
  timer(fn: () => void, ms: number): () => void;
}
export type PlayerFrame = Readonly<{ width: number; height: number; rgba: Uint8Array }>;
export type PlayerPoll = Readonly<{ state: 'ready' | 'failed' | 'none'; frame: PlayerFrame | null }>;
export interface StoryPlayer {
  /** Plays `bytes` (copied; the caller zeroes its own) for `key`, stopping any other video; ready once the first frame decoded. */
  play(key: string, bytes: Uint8Array, paused: boolean, muted: boolean): Promise<'ready' | 'failed'>;
  /** Renews `key`'s lease, applies paused / muted and takes its newest frame since the last poll (null = none new). */
  poll(key: string, paused: boolean, muted: boolean): PlayerPoll;
  /** The clip the scheme serves (null when nothing plays). */
  clip(): Uint8Array | null;
  /** The key that plays (or loads), else null. */
  playing(): string | null;
  stop(): void;
}

type Current = { key: string; win: PlayerWindow; clip: Uint8Array; failed: boolean; paused: boolean; muted: boolean; frame: PlayerImage | null;
  cancelLease: () => void };

export function createStoryPlayer(ports: PlayerPorts): StoryPlayer {
  let current: Current | null = null;
  const close = (c: Current) => { c.cancelLease(); c.clip.fill(0); c.frame = null; if (!c.win.isDestroyed()) c.win.destroy(); };
  const stop = () => { const c = current; current = null; if (c) close(c); };
  const fail = (c: Current) => { if (current === c && !c.failed) { c.failed = true; close(c); } };
  const lease = (c: Current) => { c.cancelLease(); c.cancelLease = ports.timer(() => { if (current === c) stop(); }, playerLeaseMs); };
  const run = (c: Current, script: string) => c.win.webContents.executeJavaScript(script).then((ok) => { if (ok !== true) fail(c); }, () => fail(c));
  return Object.freeze({
    async play(key: string, bytes: Uint8Array, paused: boolean, muted: boolean): Promise<'ready' | 'failed'> {
      stop();
      const win = ports.open();
      const c: Current = { key, win, clip: new Uint8Array(bytes), failed: false, paused, muted, frame: null, cancelLease: () => {} };
      current = c;
      lease(c);
      const wc = win.webContents;
      wc.on('paint', (_event: unknown, _dirty: unknown, image: PlayerImage) => { if (current === c && !c.failed) c.frame = image; });
      wc.on('render-process-gone', () => fail(c));
      wc.on('page-title-updated', (_event: unknown, title: string) => { if (title === 'error') fail(c); });
      let cancelDeadline = () => {};
      const deadline = new Promise<string>((resolve) => { cancelDeadline = ports.timer(() => resolve('timeout'), playerLoadMs); });
      try {
        wc.setAudioMuted(muted);
        wc.setFrameRate(playerFrameRate);
        await Promise.race([wc.loadURL(playerOrigin), deadline]);
        const loaded = current === c && !c.failed ? await Promise.race([wc.executeJavaScript(watchScript), deadline]) : 'stopped';
        if (loaded !== 'ready') { fail(c); return 'failed'; }
        if (!paused) await run(c, playScript);
      } catch { fail(c); } finally { cancelDeadline(); }
      return current === c && !c.failed ? 'ready' : 'failed';
    },
    poll(key: string, paused: boolean, muted: boolean): PlayerPoll {
      const c = current;
      if (!c || c.key !== key) return { state: 'none', frame: null };
      if (c.failed) return { state: 'failed', frame: null };
      lease(c);
      if (muted !== c.muted) { c.muted = muted; c.win.webContents.setAudioMuted(muted); }
      if (paused !== c.paused) { c.paused = paused; void run(c, paused ? pauseScript : playScript); }
      const image = c.frame;
      c.frame = null;
      if (!image) return { state: 'ready', frame: null };
      const { width, height } = image.getSize(), bgra = image.toBitmap();
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > playerFrameEdge || height > playerFrameEdge
        || bgra.length !== width * height * 4) return { state: 'ready', frame: null };
      const rgba = new Uint8Array(bgra.length);
      for (let i = 0; i < bgra.length; i += 4) { rgba[i] = bgra[i + 2] ?? 0; rgba[i + 1] = bgra[i + 1] ?? 0; rgba[i + 2] = bgra[i] ?? 0; rgba[i + 3] = bgra[i + 3] ?? 0; }
      return { state: 'ready', frame: Object.freeze({ width, height, rgba }) };
    },
    clip: () => (current && !current.failed ? current.clip : null),
    playing: () => current?.key ?? null,
    stop,
  });
}
