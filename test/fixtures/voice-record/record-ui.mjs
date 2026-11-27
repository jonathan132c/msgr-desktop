// TEST BUILD ONLY (MSGR-14.13-DESKTOP): the production src/renderer/voice-record-ui.js, verbatim, run last (as index.html
// loads it) in the conversation DOM model of fixtures/search/search-ui.mjs (ui.js, chats.js, search.js, compose.js), with
// index.html's recording markup added as the shipped file has it: #composer-record then #composer-mic inside #composer after
// Add attachment (before the field), the #composer-recording chip, #record-menu and the polite #record-live before the composer note. The script's
// #composer data-recording write (every paint) wakes until(). The bridge is the recorder fixture's production dispatcher.
import { readFile } from 'node:fs/promises';
import { runInContext } from 'node:vm';
import { loadSearchUi } from '../search/search-ui.mjs';

export async function loadRecordUi(r) {
  const ui = await loadSearchUi({ call: r.call }, { composer: true });
  const html = await readFile(new URL('../../../src/renderer/index.html', import.meta.url), 'utf8');
  const doc = ui.document, by = ui.by;
  const make = (tag, id, attrs = {}) => { const n = doc.createElement(tag); n.id = id; for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
  const attrsOf = (id) => Object.fromEntries([...(new RegExp(`<[a-z]+ id="${id}"([^>]*)>`).exec(html)?.[1] ?? '').matchAll(/\s([a-z-]+)="([^"]*)"/g)]
    .filter(([, k]) => !['id', 'class', 'type'].includes(k)).map(([, k, v]) => [k, v]));
  const button = (id) => { const b = make('button', id, attrsOf(id)); b.type = 'button'; b.disabled = /\sdisabled[\s>]/.test(new RegExp(`<button id="${id}"[^>]*>`).exec(html)?.[0] ?? ''); return b; };
  const mic = button('composer-mic'), record = button('composer-record');
  const composer = by('composer'), field = by('composer-field');
  composer.insertBefore(record, field); composer.insertBefore(mic, field);
  const chip = make('div', 'composer-recording', attrsOf('composer-recording')); chip._hidden = true;
  const body = doc.createElement('div');
  body.append(make('span', 'composer-recording-time'), make('span', 'composer-recording-text'));
  const cancel = button('composer-recording-cancel'), stop = button('composer-recording-stop');
  cancel.textContent = 'Cancel'; stop.textContent = 'Stop and send';
  chip.append(body, cancel, stop);
  const menu = make('div', 'record-menu', attrsOf('record-menu')); menu._hidden = true;
  const live = make('p', 'record-live', attrsOf('record-live'));
  const note = by('composer-note');
  for (const n of [chip, menu, live]) note.parentNode.insertBefore(n, note);
  runInContext(await readFile(new URL('../../../src/renderer/voice-record-ui.js', import.meta.url), 'utf8'), ui.context);
  return Object.assign(ui, { mic, record, chip, menu, live, cancel, stop,
    state: () => chip.dataset.state, text: () => by('composer-recording-text').textContent, time: () => by('composer-recording-time').textContent,
    said: () => ui.announced.filter((a) => a.region === 'record-live').map((a) => a.text) });
}
