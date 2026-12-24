// MSGR-16.8-DESKTOP native observation (the child half of `npm run background:evidence`, run as `electron test/probe/background.mjs <report.json>` by
// test/probe/background-launcher.mjs, a node parent that observes this process's exit). It composes the PRODUCTION composeBackground
// (dist/main/background-compose.js, the one composition main.ts calls) over the REAL Electron app, Tray, Menu, nativeImage and BrowserWindow, with the
// SAME one-line window-all-closed / before-quit wiring main.ts has, a throwaway userData and an in-memory sealed record that opts in. It observes:
// the tray's real menu items, the badge (app.getBadgeCount), the dot image swap when the window closes, that closing the last window does NOT quit
// (the policy runs synchronously inside the event, so the answer is deterministic, no sleep), that Open recreates one window, and that the Quit item
// stops the process (the PARENT observes the exit code) with the badge already 0. It does NOT boot dist/main/main.js (the launch probe does that):
// a real login, the real menu bar / tray rendering, the dock badge's absence after exit and Windows / Linux hosts are attended (docs/manual-tests.md).
import { app, BrowserWindow, Menu, nativeImage, nativeTheme, Tray } from 'electron';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeBackground } from '../../dist/main/background-compose.js';

const reportPath = process.argv.at(-1);
app.setPath('userData', mkdtempSync(join(tmpdir(), 'msgr-background-probe-')));
const report = { ticket: 'MSGR-16.8-DESKTOP', platform: process.platform, arch: process.arch, electron: process.versions.electron, checks: {} };
const events = { beforeQuit: 0, willQuit: 0, windowAllClosed: 0 };
const store = { records: new Map([['inbox/background', { format: 'msgr-background/1', enabled: true, openAtLogin: false }]]),
  get(ns, id) { return this.records.get(`${ns}/${id}`); }, async put(ns, id, value) { this.records.set(`${ns}/${id}`, value); } };
const unread = [3];
let win = null;

// Records what the production composition hands the real Tray (a constructor that returns the real tray with two methods observed: Electron's
// native Tray object does not take a subclass's overrides).
const made = { trays: [] };
function ProbeTray(image) {
  const tray = new Tray(image), observed = { menus: [], swaps: 0 }, setContextMenu = tray.setContextMenu.bind(tray), setImage = tray.setImage.bind(tray);
  tray.setContextMenu = (menu) => { observed.menus.push(menu); setContextMenu(menu); };
  tray.setImage = (next) => { observed.swaps++; setImage(next); };
  made.trays.push(observed);
  return tray;
}
const openWindow = () => { win = new BrowserWindow({ show: false, width: 400, height: 300 }); win.on('closed', () => { win = null; background.refresh(); }); void win.loadURL('about:blank'); };
const background = composeBackground({ electron: { app, Tray: ProbeTray, Menu, nativeImage, nativeTheme }, platform: process.platform, packaged: true,
  store: () => store, linked: () => true, chats: () => ({ members: () => unread.map((unreadCount) => ({ row: { unreadCount } })) }),
  windowOpen: () => win !== null && !win.isDestroyed(), openWindow: () => { if (win === null) openWindow(); }, iconPath: () => fileURLToPath(new URL('../../dist/assets/app-icon-light.png', import.meta.url)) });
// main.ts's own lines, verbatim in effect.
app.on('before-quit', () => { events.beforeQuit++; report.checks.badgeAtBeforeQuit = app.getBadgeCount(); background.beforeQuit(); });
app.on('window-all-closed', () => { events.windowAllClosed++; background.windowAllClosed(); });
app.on('will-quit', () => { events.willQuit++; report.checks.willQuit = events.willQuit; writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`); });

// The body runs from whenReady().then (an ESM main that awaits whenReady at top level never sees `ready`).
async function observe() {
  openWindow();
  await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
  background.apply();
  const items = made.trays[0]?.menus[0]?.items ?? [];
  report.checks.trayCreated = made.trays.length === 1;
  report.checks.menuItems = items.map((i) => (i.type === 'separator' ? 'separator' : i.label));
  report.checks.badgeWithWindowOpen = app.getBadgeCount();
  // The window closes: the badge stays, the dot appears (one image swap), and the process does NOT quit.
  const closed = new Promise((resolve) => app.once('window-all-closed', resolve));
  win.destroy();
  await closed;
  report.checks.windowAllClosedFired = events.windowAllClosed;
  report.checks.quitStartedByClose = events.beforeQuit > 0;
  report.checks.badgeAfterClose = app.getBadgeCount();
  report.checks.dotSwaps = made.trays[0]?.swaps ?? 0;
  // Open recreates exactly one window through the production path.
  items[0].click();
  report.checks.windowsAfterOpen = BrowserWindow.getAllWindows().length;
  const closedAgain = new Promise((resolve) => app.once('window-all-closed', resolve));
  win.destroy();
  await closedAgain;
  report.checks.aliveAfterSecondClose = events.beforeQuit === 0;
  process.stdout.write('ALIVE-AFTER-CLOSE\n');
  // The parent has seen this process alive after the close; it now says quit, and the Quit item is clicked.
  await new Promise((resolve) => process.stdin.once('data', resolve));
  items[2].click();
}
void app.whenReady().then(observe).catch((error) => { process.stderr.write(`${error.stack}\n`); app.exit(1); });
