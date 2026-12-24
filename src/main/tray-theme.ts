/**
 * The ONE style file for the tray / menu bar item (MSGR-16.8-DESKTOP): every visual value of the tray lives here so it can be swapped for
 * design-system tokens later. Pure: no electron import, nothing logs.
 * NAMED GAP: the board's design (design/msgr/Desktop.dc.html and every other artboard) has no tray, menu bar, dock badge or login-item
 * artwork, so nothing here is a designed value. The base image is the existing app icon (src/assets/app-icon-{light,dark}.png) resized to
 * the platform's tray edge, and the unread dot is painted in the shared accent token read from tokens.css BY NAME: no new colour exists.
 */
export interface Rgb { readonly r: number; readonly g: number; readonly b: number }
export const trayTheme = Object.freeze({
  /** The tray icon's logical edge per platform (macOS menu bar 16 pt, Windows notification area 16, Linux status area 22). */
  edge: Object.freeze({ darwin: 16, win32: 16, linux: 22 } as Readonly<Record<string, number>>),
  /** The pixel density the image is built at (a 2x bitmap on macOS and Windows, so it stays sharp on HiDPI). */
  scale: Object.freeze({ darwin: 2, win32: 2, linux: 1 } as Readonly<Record<string, number>>),
  /** The unread dot, as fractions of the icon edge: its diameter, drawn in the top-right corner. */
  dotDiameter: 0.42,
  /** The shared token the dot is painted in (tokens.css, per appearance). */
  accentToken: '--color-accent',
  /** Used only when tokens.css cannot be read (named gap): opaque white, the dark theme's --color-accent-1 value. */
  fallbackAccent: Object.freeze({ r: 255, g: 255, b: 255 }) as Rgb,
});
export const trayEdge = (platform: string): number => trayTheme.edge[platform] ?? trayTheme.edge.linux ?? 22;
export const trayScale = (platform: string): number => trayTheme.scale[platform] ?? 1;

const lightScope = ':root:not([data-theme="dark"])';
/** The accent token's colour for the dark (the :root block) or light (the OS-light block) appearance, or null when it cannot be read. */
export function accentFrom(css: string, dark: boolean): Rgb | null {
  const from = dark ? 0 : css.indexOf(lightScope);
  if (from < 0) return null;
  const m = new RegExp(`${trayTheme.accentToken}:\\s*#([0-9a-fA-F]{6})\\b`).exec(css.slice(from));
  if (!m) return null;
  const n = Number.parseInt(m[1] as string, 16);
  return Object.freeze({ r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 });
}

/**
 * Paints the unread dot into a square BGRA bitmap of `px` pixels, in place: a circle in the top-right corner, anti-aliased by coverage over
 * what is there. Returns the same buffer.
 */
export function paintDot(bitmap: Uint8Array, px: number, color: Rgb): Uint8Array {
  if (!Number.isInteger(px) || px <= 0 || bitmap.length !== px * px * 4) throw new Error('tray bitmap refused');
  const radius = (px * trayTheme.dotDiameter) / 2, cx = px - radius, cy = radius;
  for (let y = 0; y < px; y++) {
    for (let x = 0; x < px; x++) {
      const cover = Math.min(1, Math.max(0, radius + 0.5 - Math.hypot(x + 0.5 - cx, y + 0.5 - cy)));
      if (cover === 0) continue;
      const i = (y * px + x) * 4, back = (bitmap[i + 3] as number) / 255, alpha = cover + back * (1 - cover);
      const mix = (fore: number, prior: number): number => Math.round((fore * cover + prior * back * (1 - cover)) / alpha);
      bitmap[i] = mix(color.b, bitmap[i] as number); bitmap[i + 1] = mix(color.g, bitmap[i + 1] as number); bitmap[i + 2] = mix(color.r, bitmap[i + 2] as number);
      bitmap[i + 3] = Math.round(alpha * 255);
    }
  }
  return bitmap;
}
