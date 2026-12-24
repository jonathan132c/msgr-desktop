import * as nodeFs from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Chats, ChatsStore } from './chats.js';
import { backgroundBoundary } from './background-boundary.js';
import { createPresence, type MenuTemplate, type Presence, type TrayLike } from './background-presence.js';
import { createBackgroundState, type BackgroundState } from './background-state.js';
import { createLoginItem, type LoginApp, type LoginFs, type LoginItem } from './login-item.js';
import type { CapabilityHandlersFor } from './security.js';
import { accentFrom, paintDot, trayEdge, trayScale, trayTheme } from './tray-theme.js';
import { unreadTotal } from './unread-badge.js';

/**
 * MSGR-16.8-DESKTOP: the ONE composition of background presence, called by main.ts and by the test harness alike, so no test duplicates the
 * wiring: this computer's sealed setting (background-state.ts), the login item (login-item.ts), the presence service (tray / menu bar, badge,
 * window-close policy: background-presence.ts) and the capability boundary (background.status / background.set). Electron is reached only
 * through the structural pieces below; nothing logs. The unread count is derived here from chats.members() and nothing else.
 * Wiring (main.ts): the chats service's `changed` signal, a window closing or focusing, a store opening and a wipe call refresh() / apply() /
 * wiped(), so the badge follows the synchronized read state; the renderer never supplies a count.
 */
export interface ImageLike { resize(options: { width: number; height: number; quality?: string }): ImageLike; toBitmap(): Uint8Array }
export interface BackgroundElectron {
  app: LoginApp & { quit(): void; setBadgeCount(count: number): unknown };
  Tray: new (image: unknown) => TrayLike;
  Menu: { buildFromTemplate(template: readonly MenuTemplate[]): unknown };
  nativeImage: { createFromPath(path: string): ImageLike; createFromBitmap(bitmap: Uint8Array, options: { width: number; height: number; scaleFactor: number }): unknown };
  nativeTheme: { shouldUseDarkColors: boolean; on(event: 'updated', listener: () => void): unknown };
}
export interface BackgroundDeps {
  electron: BackgroundElectron;
  platform: string;
  /** False in a development run (`electron .`): the login item would name the bare Electron binary, so it is not offered. */
  packaged: boolean;
  store(): ChatsStore | null;
  linked(): boolean;
  chats(): Pick<Chats, 'members'>;
  /** A workspace window exists now. */
  windowOpen(): boolean;
  /** The workspace window to the front, or a new one (call-ring.ts surfaceWindow over openWindow). */
  openWindow(): void;
  /** The app icon file (app-icon.ts appIconPath), the tray's base image. */
  iconPath(): string;
  /** tokens.css, for the dot's accent token (read from the built renderer by default). */
  tokensCss?(): string | null;
  execPath?: string; env?: Readonly<Record<string, string | undefined>>; home?: string; fs?: LoginFs;
}
export interface Background extends Presence {
  readonly settings: BackgroundState;
  readonly login: LoginItem;
  /** background.status and background.set. */
  readonly boundary: CapabilityHandlersFor<'background.status' | 'background.set'>;
}

const builtTokens = (): string | null => { try { return nodeFs.readFileSync(fileURLToPath(new URL('../renderer/tokens.css', import.meta.url)), 'utf8'); } catch { return null; } };

export function composeBackground(deps: BackgroundDeps): Background {
  const { electron, platform } = deps;
  const settings = createBackgroundState({ store: deps.store });
  const real = createLoginItem({ platform, app: electron.app, fs: deps.fs ?? (nodeFs as unknown as LoginFs), env: deps.env ?? process.env, home: deps.home ?? homedir(), execPath: deps.execPath ?? process.execPath });
  const login: LoginItem = deps.packaged ? real : Object.freeze({ ...real, supported: () => false, set: () => false });
  const images = new Map<string, unknown>();
  /** The tray image for the current appearance: the app icon at the platform's edge, with the unread dot when asked. */
  const image = (dot: boolean): unknown => {
    const dark = electron.nativeTheme.shouldUseDarkColors === true, key = `${deps.iconPath()}|${dark ? 'dark' : 'light'}|${dot ? 'dot' : 'plain'}`, kept = images.get(key);
    if (kept) return kept;
    const edge = trayEdge(platform), scale = trayScale(platform), px = edge * scale;
    const bitmap = electron.nativeImage.createFromPath(deps.iconPath()).resize({ width: px, height: px, quality: 'best' }).toBitmap();
    if (dot) paintDot(bitmap, px, accentFrom((deps.tokensCss ?? builtTokens)() ?? '', dark) ?? trayTheme.fallbackAccent);
    const made = electron.nativeImage.createFromBitmap(bitmap, { width: px, height: px, scaleFactor: scale });
    images.set(key, made);
    return made;
  };
  const presence = createPresence({ platform, app: electron.app, createTray: (img) => new electron.Tray(img), menu: (template) => electron.Menu.buildFromTemplate(template), image,
    login, settings, storeOpen: () => deps.store() !== null, windowOpen: deps.windowOpen, openWindow: deps.openWindow,
    unread: () => { try { return deps.linked() && deps.store() !== null ? unreadTotal(deps.chats().members()) : 0; } catch { return 0; } } });
  // MSGR-11.292-DESKTOP nit 4: the tray follows an appearance change (the icon variant and the dot's accent are part of the image key).
  electron.nativeTheme.on('updated', () => presence.restyle());
  return Object.freeze({ ...presence, settings, login, boundary: backgroundBoundary(() => presence, () => platform) });
}
