// TEST BUILD ONLY (MSGR-20.3-DESKTOP): runs the built production message-sounds script (dist/renderer/sounds.js), verbatim, LAST
// (as index.html defers it after block.js) in the vm context of an already loaded chat-list harness view
// (fixtures/chats/chats-ui.mjs, which exposes `context`), adding only the platform surface sounds.js reads:
//   - Audio: a fake constructor recording every element (src, preload) and every play() in `plays` (the src played); play()
//     answers a resolved promise, or a rejected one with `reject: true` (an autoplay policy refusing), or throws with
//     `throws: true`; sounds.js must swallow either failure (an unhandled rejection fails the run);
//   - document.hasFocus() and the window's focus / blur listeners: setFocus(v) flips hasFocus() and fires the event.
// sounds.js's own timers (its one-second quiet window) are the harness's controlled timers, so tick() moves them with
// the polls (one tick = one second passing); withinSecond() fires every OTHER armed timer only (the polls ran again before
// the quiet window passed). elapseSoundWindow() expires only the sound timer, leaving a delayed list poll untouched.
// MSGR_RENDERER_SRC without a sounds.js runs nothing (the pre-fix renderer).
// MSGR-20.6-DESKTOP: window.localStorage is the harness's storage (memoryStorage(): a Map-backed getItem / setItem / removeItem;
// pass the same object as `storage` to model a window reload; `storage: 'throws'` = every call throws), the Message sounds
// checkbox #sounds-toggle is added to the page (checked, as shipped) and the built sounds-settings.js runs after sounds.js,
// as index.html defers it. toggleSounds(on) is the user's trusted change of that checkbox. A renderer without
// sounds-settings.js runs none.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

export const files = Object.freeze({ notification: './sounds/notification.wav', incoming: './sounds/message_incoming.mp3', outgoing: './sounds/message_outgoing.wav' });

/** The renderer's localStorage as far as the sound scripts use it, in memory; `writes` counts setItem / removeItem calls. */
export function memoryStorage(entries = {}) {
  const map = new Map(Object.entries(entries));
  return { writes: 0, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem(k, v) { this.writes++; map.set(k, String(v)); },
    removeItem(k) { this.writes++; map.delete(k); }, entries: () => Object.fromEntries(map) };
}
/** A storage the window refuses: every call throws, as a disabled localStorage does. */
export function throwingStorage() {
  const refuse = () => { throw new Error('SecurityError: storage is disabled'); };
  return { writes: 0, getItem: refuse, setItem: refuse, removeItem: refuse, entries: () => ({}) };
}

export async function withSounds(view, { focused = true, reject = false, throws = false, storage = memoryStorage() } = {}) {
  const dir = process.env.MSGR_RENDERER_SRC ? pathToFileURL(`${process.env.MSGR_RENDERER_SRC.replace(/\/$/, '')}/`) : new URL('../../../dist/renderer/', import.meta.url);
  const script = (name) => readFile(new URL(name, dir), 'utf8').catch((error) => {
    if (process.env.MSGR_RENDERER_SRC && error.code === 'ENOENT') return '';
    throw error;
  });
  const source = await script('sounds.js'), settingsSource = await script('sounds-settings.js');
  const audios = [], plays = [], own = new Set(), listeners = {};
  class Audio {
    constructor(src) { this.src = src; this.preload = ''; this.currentTime = 0; audios.push(this); }
    play() {
      plays.push(this.src);
      if (throws) throw new Error('InvalidStateError: play() refused');
      return reject ? Promise.reject(new Error('NotAllowedError: play() refused')) : Promise.resolve();
    }
  }
  let hasFocus = focused;
  view.context.Audio = Audio;
  view.document.hasFocus = () => hasFocus;
  view.context.window.addEventListener = (type, fn) => { (listeners[type] ??= []).push(fn); };
  view.context.window.localStorage = storage === 'throws' ? throwingStorage() : storage;
  const toggle = view.document.createElement('input');
  toggle.id = 'sounds-toggle'; toggle.setAttribute('type', 'checkbox'); toggle.checked = true;
  view.body.appendChild(toggle);
  if (source !== '') {
    // The verbatim source as the body of one function whose `setTimeout` is the harness's, each id remembered as sounds.js's.
    const run = vm.compileFunction(source, ['setTimeout'], { parsingContext: view.context });
    run((fn, ms) => { const id = view.context.setTimeout(fn, ms); own.add(id); return id; });
  }
  if (settingsSource !== '') vm.runInContext(settingsSource, view.context, { filename: 'sounds-settings.js' });
  const count = (src) => plays.filter((p) => p === src).length;
  return Object.assign(view, {
    soundsLoaded: source !== '', soundsSettingsLoaded: settingsSource !== '', audios, plays, storage: view.context.window.localStorage,
    /** How many times each of the three files played. */
    played: () => ({ notification: count(files.notification), incoming: count(files.incoming), outgoing: count(files.outgoing) }),
    /** The user's trusted change of the Message sounds checkbox (the platform flips checked, then fires change). */
    toggleSounds: (on) => { toggle.checked = on; toggle.dispatch('change', { isTrusted: true }); return toggle.checked; },
    /** The window gains (true) or loses (false) focus: hasFocus() first, then the window's focus / blur event. */
    setFocus: (value) => { hasFocus = value; for (const fn of listeners[value ? 'focus' : 'blur'] ?? []) fn({ type: value ? 'focus' : 'blur' }); },
    /** One second passes for the sound window while the chat-list poll remains delayed. */
    elapseSoundWindow: () => {
      const due = view.timers.filter((t) => own.has(t.id));
      for (const t of due) view.timers.splice(view.timers.indexOf(t), 1);
      for (const t of due) t.fn();
      return due.length;
    },
    /** Fires every armed timer except sounds.js's own: the polls run again inside the same second. */
    withinSecond: () => {
      const due = view.timers.filter((t) => !own.has(t.id));
      for (const t of due) view.timers.splice(view.timers.indexOf(t), 1);
      for (const t of due) t.fn();
      return due.length;
    },
  });
}
