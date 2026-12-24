// TEST BUILD ONLY (MSGR-16.8-DESKTOP): the PRODUCTION composeBackground (dist/main/background-compose.js, the one composition main.ts calls)
// over a fake Electron and an in-memory sealed store, with controllable window / link / chat-list state. `call` goes through the REAL
// dispatcher and registry (dist/main/security.js), so a channel answers exactly as it would to the renderer.
import { composeBackground } from '../../../dist/main/background-compose.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { fakeElectron, fakeFs, tokensCss } from './fake-electron.mjs';

export const entry = 'file:///app/dist/renderer/index.html';
export const RECORD = ['inbox', 'background'];
/** An in-memory sealed store: get / put like the device store's chats port. */
export function memoryStore() {
  const records = new Map();
  return { records, get: (ns, id) => records.get(`${ns}/${id}`), put: async (ns, id, value) => { records.set(`${ns}/${id}`, JSON.parse(JSON.stringify(value))); } };
}
export const member = (unreadCount) => ({ row: { unreadCount } });

export function backgroundHarness({ platform = 'linux', dark = false, packaged = true, loginFails = false, store = memoryStore(), unread = [], windowOpen = true, linked = true, execPath = '/opt/Messenger/messenger' } = {}) {
  const electron = fakeElectron({ platform, dark, loginFails }), fs = fakeFs();
  const state = { store, unread, windowOpen, linked, opened: 0, home: '/home/ada', env: {} };
  const background = composeBackground({ electron, platform, packaged, store: () => state.store, linked: () => state.linked, chats: () => ({ members: () => state.unread.map(member) }),
    windowOpen: () => state.windowOpen, openWindow: () => { state.opened++; }, iconPath: () => (electron.state.dark ? '/app/assets/app-icon-dark.png' : '/app/assets/app-icon-light.png'), tokensCss: () => tokensCss, // as app-icon.ts: the variant follows the OS appearance
    execPath, env: state.env, home: state.home, fs });
  const call = (channel, payload = {}) => dispatchCapability(background.boundary, { senderUrl: entry, entrypoint: entry, channel, payload });
  return { background, electron, fs, state, call, log: electron.log, platform };
}
