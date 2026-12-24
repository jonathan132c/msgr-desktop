// TEST BUILD ONLY (MSGR-16.8-DESKTOP): a fake Electron for the background-presence suites: an app with a login-item store, a badge log and a
// quit counter; Tray / Menu / nativeImage recording what production hands them; and an in-memory file system that records every path written.
// It decides nothing: every assertion is on what the production composition (dist/main/background-compose.js) did to it.
export const accentDark = [0xF2, 0xF4, 0xF1], accentLight = [0x14, 0x1A, 0x16];
export const tokensCss = ':root {\n  --color-accent: #F2F4F1;\n  --color-accent-1: #FFFFFF;\n}\n@media (prefers-color-scheme: light) {\n  :root:not([data-theme="dark"]) {\n    --color-accent: #141A16;\n  }\n}\n';

export function fakeFs() {
  const files = new Map(), dirs = new Set(), written = [];
  return {
    files, dirs, written,
    existsSync: (p) => files.has(p),
    mkdirSync: (p) => { dirs.add(p); },
    writeFileSync: (p, data) => { files.set(p, String(data)); written.push(p); },
    renameSync: (from, to) => { if (!files.has(from)) throw new Error('ENOENT'); files.set(to, files.get(from)); files.delete(from); written.push(to); },
    rmSync: (p) => { files.delete(p); },
  };
}

export function fakeElectron({ platform = 'linux', dark = false, loginFails = false } = {}) {
  const log = { quits: 0, badges: [], loginSets: [], loginReads: [], trays: [], menus: [], images: [], order: [], paths: [] };
  const state = { login: false, openedAtLogin: false, dark };
  const app = {
    quit() { log.quits++; log.order.push('quit'); },
    setBadgeCount(n) { log.badges.push(n); log.order.push(`badge:${n}`); return true; },
    setLoginItemSettings(options) { log.loginSets.push(JSON.parse(JSON.stringify(options))); if (!loginFails) state.login = options.openAtLogin; },
    getLoginItemSettings(options) { log.loginReads.push(options ?? null); return { openAtLogin: state.login, wasOpenedAtLogin: state.openedAtLogin }; },
  };
  class Tray {
    constructor(image) { this.image = image; this.tooltip = ''; this.menu = null; this.destroyed = false; this.handlers = new Map(); this.setImages = []; log.trays.push(this); log.order.push('tray'); }
    setToolTip(text) { this.tooltip = text; }
    setContextMenu(menu) { this.menu = menu; }
    setImage(image) { this.image = image; this.setImages.push(image); }
    on(event, listener) { this.handlers.set(event, listener); return this; }
    destroy() { this.destroyed = true; log.order.push('tray-destroy'); }
  }
  const Menu = { buildFromTemplate: (template) => { const menu = { template }; log.menus.push(menu); return menu; } };
  const bitmapOf = (px) => { const b = new Uint8Array(px * px * 4); for (let i = 0; i < b.length; i += 4) { b[i] = 0x40; b[i + 1] = 0x80; b[i + 2] = 0xC0; b[i + 3] = 255; } return b; };
  const nativeImage = {
    createFromPath: (path) => { log.paths.push(path); return { path, resize: ({ width, height }) => ({ toBitmap: () => bitmapOf(width), width, height }) }; },
    createFromBitmap: (bitmap, options) => { const image = { bitmap, ...options }; log.images.push(image); return image; },
  };
  // MSGR-11.292-DESKTOP nit 4: the OS appearance: `on('updated')` is the real nativeTheme's event; setDark(v) flips it and emits like the OS does.
  const themeListeners = [];
  const nativeTheme = { get shouldUseDarkColors() { return state.dark; }, on(event, listener) { if (event === 'updated') themeListeners.push(listener); return nativeTheme; } };
  const setDark = (value) => { state.dark = value; for (const listener of themeListeners) listener(); };
  return { app, Tray, Menu, nativeImage, nativeTheme, log, state, platform, setDark, emitUpdated: () => { for (const listener of themeListeners) listener(); } };
}

/** True when a tray image's bitmap carries the painted dot (some pixel differs from the plain icon's fill). */
export const dotted = (image) => { const b = image.bitmap; for (let i = 0; i < b.length; i += 4) if (b[i] !== 0x40 || b[i + 1] !== 0x80 || b[i + 2] !== 0xC0) return true; return false; };
/** The BGRA pixel nearest the dot's centre (top-right corner) as [r, g, b]. */
export const dotPixel = (image) => { const px = image.width, r = (px * 0.42) / 2, x = Math.round(px - r), y = Math.round(r), i = (y * px + x) * 4, b = image.bitmap; return [b[i + 2], b[i + 1], b[i]]; };
