import type electron from 'electron';
import type { RawSource, ShareConsent } from './call-share.js';

/**
 * MSGR-15.12-DESKTOP: the Electron adapter behind call-share.ts (structural over the runtime, nothing logs). Main process only.
 *   - list(): desktopCapturer.getSources({types: ['screen', 'window'], thumbnailSize 0 x 0, fetchWindowIcons false}): NO preview pixels and no icon
 *     are ever fetched, so nothing but an id (kept in main), a kind and a title leaves this module. It runs only from the user's trusted press
 *     (call-boundary.ts call.shareList), never at launch: on macOS the FIRST listing raises the Screen Recording prompt in context.
 *   - consent(): macOS systemPreferences.getMediaAccessStatus('screen') ('granted', 'denied', 'restricted', 'not-determined'); every other platform
 *     has no OS-level consent to read and answers 'granted' (its picker or portal is the OS's own consent: a named gap for Wayland / Windows).
 *   - ownSources(): getMediaSourceId() of the workspace window, every call window and the media host window, so Messenger never offers itself.
 * A display source id looks like `screen:<n>:<m>` and a window one `window:<n>:<m>` (the DesktopCapturerSource.id grammar the page's
 * chromeMediaSourceId also takes); anything else is dropped by the adapter.
 */
type Runtime = Pick<typeof electron, 'desktopCapturer' | 'systemPreferences'>;
export type ElectronShareDeps = Readonly<{ platform: string; windows(): readonly ({ isDestroyed(): boolean; getMediaSourceId(): string } | null | undefined)[] }>;

export function createElectronShare(runtime: Runtime, deps: ElectronShareDeps) {
  return Object.freeze({
    async list(): Promise<readonly RawSource[]> {
      const sources = await runtime.desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
      const rows: RawSource[] = [];
      for (const s of sources) {
        const kind = s.id.startsWith('screen:') ? 'display' : s.id.startsWith('window:') ? 'window' : null;
        if (kind) rows.push(Object.freeze({ id: s.id, kind, name: s.name }));
      }
      return Object.freeze(rows);
    },
    consent(): ShareConsent {
      if (deps.platform !== 'darwin') return 'granted';
      const status = runtime.systemPreferences.getMediaAccessStatus('screen');
      return status === 'granted' || status === 'denied' || status === 'restricted' || status === 'not-determined' ? status : 'unknown';
    },
    ownSources(): readonly string[] {
      const ids: string[] = [];
      for (const w of deps.windows()) { try { if (w && !w.isDestroyed()) ids.push(w.getMediaSourceId()); } catch { /* a window going away offers nothing */ } }
      return ids;
    },
  });
}
