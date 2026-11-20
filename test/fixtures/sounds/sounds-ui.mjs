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
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

export const files = Object.freeze({ notification: './sounds/notification.wav', incoming: './sounds/message_incoming.mp3', outgoing: './sounds/message_outgoing.wav' });

export async function withSounds(view, { focused = true, reject = false, throws = false } = {}) {
  const dir = process.env.MSGR_RENDERER_SRC ? pathToFileURL(`${process.env.MSGR_RENDERER_SRC.replace(/\/$/, '')}/`) : new URL('../../../dist/renderer/', import.meta.url);
  const source = await readFile(new URL('sounds.js', dir), 'utf8').catch((error) => {
    if (process.env.MSGR_RENDERER_SRC && error.code === 'ENOENT') return '';
    throw error;
  });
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
  if (source !== '') {
    // The verbatim source as the body of one function whose `setTimeout` is the harness's, each id remembered as sounds.js's.
    const run = vm.compileFunction(source, ['setTimeout'], { parsingContext: view.context });
    run((fn, ms) => { const id = view.context.setTimeout(fn, ms); own.add(id); return id; });
  }
  const count = (src) => plays.filter((p) => p === src).length;
  return Object.assign(view, {
    soundsLoaded: source !== '', audios, plays,
    /** How many times each of the three files played. */
    played: () => ({ notification: count(files.notification), incoming: count(files.incoming), outgoing: count(files.outgoing) }),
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
