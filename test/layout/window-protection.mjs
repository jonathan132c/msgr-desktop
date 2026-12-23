// MSGR-16.3-DESKTOP: the withheld states MEASURED in the production-sandboxed layout window at 900, 1280 and 1600 px (no Electron import at module level:
// the gate, test/window-protection-layout.test.mjs, re-derives the verdicts from the retained measurements). The design of record has no screenshot or
// unsupported-state screen (named gap: Desktop.dc.html mentions neither), so what is checked is that the shipped markup and the one theme file
// (screenshot-lock.css) lay the states out in the lock card's own vocabulary: real boxes inside their parents, the content actually GONE (a measured
// height / scrollHeight change, not just an element's presence), and the closed copy visible. The probe window has no preload bridge, so the entrypoint's
// screenshot-lock.js returned at load; the probe runs the SAME shipped source once more with a controlled layout-only bridge whose screenshots.status
// answers what main would for a locked active chat and a locked preview column (the dispatcher, the policy and the copy are proven by
// test/window-protection*.test.mjs, not here). The call window's page is loaded in its own sandboxed window and answered by the same kind of bridge.
// Everything the probe changes (row refs, a preview column pair, the multi-chat marker) is restored afterwards.
import { readFile } from 'node:fs/promises';

export const probeWidths = Object.freeze([900, 1280, 1600]);
export const unverifiedTitle = 'This computer can\'t confirm screenshot blocking';
export const withheldNote = 'Video is hidden because this computer can\'t confirm screenshot blocking.';
export const windowProtectionChecks = Object.freeze([
  'MSGR-16.3: at 900, 1280 and 1600 px a locked active chat shows #screenshot-lock-card as a real box inside the conversation with the unverified title visible, while the transcript\'s and the composer\'s measured boxes go from visible to none',
  'MSGR-16.3: at 900, 1280 and 1600 px a locked preview column holds one note box inside it under its head with the unverified text, its kept transcript holds no children and measures shorter than the three rows it held before, and its unlocked sibling keeps its content',
  'MSGR-16.3: the call window\'s #call-withheld is a role=status line measured visible under #call-note with the closed copy inside the window at every probe width, and a zero box once the answer says the video is no longer withheld']);

const inside = (inner, outer, tol = 1) => !!inner && !!outer && inner.x >= outer.x - tol && inner.y >= outer.y - tol && inner.right <= outer.right + tol && inner.bottom <= outer.bottom + tol;
/** One width of the active locked chat, judged: the control (before) and the locked measurement. */
export function lockCardVerdict(m) {
  if (!m || !m.before || !m.locked) return { ok: false };
  const c = m.locked.card, conv = m.locked.conversation;
  const before = m.before.transcript.shown && m.before.transcript.scrollHeight > 0 && m.before.composer.shown && !m.before.card.shown;
  const card = c.shown && c.w > 0 && c.h > 0 && inside(c, conv) && m.locked.role === 'group' && m.locked.title === unverifiedTitle && m.locked.titleShown && m.locked.state === 'locked';
  const gone = m.locked.transcript.shown === false && m.locked.transcript.h === 0 && m.locked.composer.shown === false && m.locked.conversationLocked === 'true';
  return { ok: before && card && gone, before, card, gone };
}
/** One width of the preview columns: the locked one's note, its emptied log, the sibling untouched. */
export function columnVerdict(m) {
  if (!m || !m.before || !m.locked) return { ok: false };
  const c = m.locked.column, n = m.locked.note;
  const before = m.before.locked.children === 3 && m.before.locked.scrollHeight > 0 && m.before.sibling.children === 3 && m.before.noteCount === 0;
  const note = m.locked.noteCount === 1 && n.shown && n.w > 0 && n.h > 0 && inside(n, c) && n.y >= m.locked.head.bottom - 1 && m.locked.text === unverifiedTitle
    && m.locked.role === 'group' && m.locked.label === unverifiedTitle && m.locked.dataLocked === 'true';
  // An empty log still fills its flex slot, so its scrollHeight is the slot's, not 0: the content is gone when no child is left and the measured height fell (the note took the room).
  const gone = m.locked.log.children === 0 && m.locked.log.scrollHeight < m.before.locked.scrollHeight;
  const sibling = m.locked.sibling.children === 3 && m.locked.sibling.scrollHeight > 0 && m.locked.sibling.dataLocked === 'false' && m.locked.sibling.noteCount === 0;
  return { ok: before && note && gone && sibling, before, note, gone, sibling };
}
/** The call window's note at one width: shown, under #call-note, inside the window, then a zero box. */
export function callNoteVerdict(m) {
  if (!m || !m.shown || !m.cleared) return { ok: false };
  const s = m.shown, n = s.note, window = { x: 0, y: 0, right: s.win.w, bottom: s.win.h };
  const shown = n.shown && n.w > 0 && n.h > 0 && inside(n, window) && s.text === withheldNote && s.role === 'status' && s.polite === 'polite' && n.y >= s.above.bottom - 1;
  const cleared = m.cleared.note.shown === false && m.cleared.text === '' && m.cleared.hidden === true;
  return { ok: shown && cleared, shown, cleared };
}

const frames = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))';
const ref = (c) => c.repeat(32);
const answer = (lockedActive, lockedOpen) => ({ schemaVersion: 1, found: true, kind: 'direct', required: true, settable: true, locked: lockedActive, lockTitle: lockedActive ? unverifiedTitle : '',
  lockBody: lockedActive ? 'Alice only shares this chat with devices that block screenshots.' : '', banner: '', revision: 1, shielded: false, lockedOpen, openNote: lockedOpen === '' ? '' : unverifiedTitle });
// The bridge is installed ONCE (the script holds it from load); `window.__wp.state` flips what screenshots.status answers.
const bridge = `(() => {
  window.__wp = { state: 'idle' };
  window.msgr = Object.freeze({ invoke: async (channel) => { if (channel !== 'screenshots.status') return { schemaVersion: 1, done: false, state: 'unavailable', note: '' };
    const s = window.__wp.state;
    if (s === 'locked') return ${JSON.stringify(answer(true, ref('b')))};
    return ${JSON.stringify(answer(false, ''))}; } });
  return true; })()`;
/** The page set up as the multi-chat workspace: the first chat row selected with a ref, the active section a column, one locked-to-be and one sibling preview column of three kept rows each. */
const setup = `(() => {
  const rows = document.getElementById('chat-rows'), columns = document.getElementById('columns'), conv = document.getElementById('conversation'), workspace = document.querySelector('.workspace');
  window.__wpSaved = { rows: [...rows.children].map((r) => [r, r.getAttribute('aria-selected'), r.dataset.ref ?? null]), multi: workspace?.hasAttribute('data-multi') ?? false,
    column: conv.classList.contains('column'), added: [] };
  [...rows.children].forEach((r, i) => { r.setAttribute('aria-selected', i === 0 ? 'true' : 'false'); if (i === 0) r.dataset.ref = ${JSON.stringify(ref('a'))}; });
  workspace?.setAttribute('data-multi', ''); conv.classList.add('column');
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  for (const [c, name] of [['b', 'Locked column'], ['c', 'Open column']]) {
    const section = el('section', 'conversation column column-preview'), head = el('header', 'conversation-head'), log = el('div', 'transcript');
    section.dataset.ref = c === 'b' ? ${JSON.stringify(ref('b'))} : ${JSON.stringify(ref('c'))};
    head.append(el('div', 'conversation-title', name)); log.setAttribute('role', 'log');
    section.append(head, log); columns.append(section); window.__wpSaved.added.push(section);
  }
  return window.__wpRefill();
})()`;
/** Puts three kept message rows back in every preview column (a locked one had them removed at the previous width). */
const refill = `(() => { window.__wpRefill = () => { for (const log of document.querySelectorAll('#columns .column-preview .transcript')) {
    if (log.children.length === 0) for (let i = 0; i < 3; i++) { const m = document.createElement('div'); m.className = 'msg'; m.textContent = 'kept message ' + i; m.style.minHeight = '40px'; log.append(m); }
  } return true; }; return true; })()`;
const measure = `(() => {
  const L = window.__layout, by = (id) => document.getElementById(id), conv = by('conversation'), card = by('screenshot-lock-card'), columns = by('columns');
  const log = (section) => section.querySelector('.transcript'), notes = (section) => [...section.children].filter((c) => c.className === 'screenshot-open-note');
  const part = (section) => { const l = log(section), n = notes(section)[0] ?? null; return { children: l.children.length, scrollHeight: l.scrollHeight, noteCount: notes(section).length,
    dataLocked: section.dataset.locked ?? null, note: n ? L.box(n) : null, text: n ? n.textContent : null, role: n ? n.getAttribute('role') : null, label: n ? n.getAttribute('aria-label') : null }; };
  const sections = [...columns.children].filter((c) => c !== conv && c.dataset.ref), lockedSection = sections.find((c) => c.dataset.ref === ${JSON.stringify(ref('b'))}), sibling = sections.find((c) => c.dataset.ref === ${JSON.stringify(ref('c'))});
  const lockedPart = part(lockedSection), siblingPart = part(sibling), transcript = by('transcript'), composer = by('composer');
  return { win: { w: innerWidth, h: innerHeight }, conversation: L.box(conv), conversationLocked: conv.dataset.locked ?? null,
    card: L.box(card), state: card.dataset.state, role: card.getAttribute('role'), title: by('screenshot-lock-title').textContent, titleShown: !!L.box(by('screenshot-lock-title'))?.shown,
    transcript: { ...L.box(transcript), scrollHeight: transcript.scrollHeight }, composer: L.box(composer),
    column: L.box(lockedSection), head: L.box(lockedSection.querySelector('.conversation-head')), note: lockedPart.note ?? { shown: false, x: 0, y: 0, w: 0, h: 0, right: 0, bottom: 0 },
    noteCount: lockedPart.noteCount, text: lockedPart.text, role2: lockedPart.role, label: lockedPart.label, dataLocked: lockedPart.dataLocked,
    log: { children: lockedPart.children, scrollHeight: lockedPart.scrollHeight }, locked: lockedPart, sibling: siblingPart }; })()`;
const restore = `(() => {
  const s = window.__wpSaved; if (!s) return true;
  const workspace = document.querySelector('.workspace'), conv = document.getElementById('conversation');
  for (const [row, selected, refValue] of s.rows) { if (selected === null) row.removeAttribute('aria-selected'); else row.setAttribute('aria-selected', selected); if (refValue === null) delete row.dataset.ref; else row.dataset.ref = refValue; }
  for (const n of s.added) n.remove();
  if (!s.multi) workspace?.removeAttribute('data-multi'); if (!s.column) conv.classList.remove('column');
  delete window.__wpSaved; delete window.__wp; delete window.__wpRefill; delete window.msgr; return true; })()`;

export async function probeWindowProtection({ win, run, until, check, report, resize, BrowserWindow, windowPreferences, callWindowEntrypoint }) {
  const wc = win.webContents;
  win.show(); win.focus();
  const source = await readFile(new URL('../../src/renderer/screenshot-lock.js', import.meta.url), 'utf8');
  const cardState = (s) => `document.getElementById('screenshot-lock-card').dataset.state === '${s}'`;
  await run(bridge, 'controlled layout-only screenshots.status bridge');
  await run(refill, 'kept-rows helper');
  await run(setup, 'multi-chat page for the withheld measurement');
  await run(source, 'production screenshot-lock script for measurements'); // it asks at once and then polls every second while the page is visible
  const perWidth = {};
  for (const w of probeWidths) {
    await resize(w);
    await run('window.__wp.state = "idle"; window.__wpRefill()', 'unlocked control');
    await until(`document.getElementById('screenshot-lock-card').dataset.state === 'none' && !document.querySelector('.screenshot-open-note')`, `unlocked at ${w}`);
    await run(frames, `unlocked painted at ${w}`);
    const before = await run(measure, `unlocked control at ${w}`);
    await run('window.__wp.state = "locked"; true', 'locked answer');
    await until(cardState('locked'), `locked card shown at ${w}`);
    await until(`!!document.querySelector('.screenshot-open-note')`, `column note shown at ${w}`);
    await run(frames, `locked painted at ${w}`);
    const locked = await run(measure, `locked at ${w}`);
    perWidth[w] = { before, locked };
  }
  await run('window.__wp.state = "idle"; true', 'back to unlocked');
  await until(cardState('none'), 'unlocked again');
  await run(restore, 'layout state restored after the withheld probe');
  await resize(1280); // the width the next probe step expects
  await run(frames, 'restored painted');
  const cards = {}, columns = {};
  for (const [w, p] of Object.entries(perWidth)) {
    cards[w] = lockCardVerdict({ before: p.before, locked: p.locked });
    columns[w] = columnVerdict({ before: { locked: p.before.locked, sibling: p.before.sibling, noteCount: p.before.locked.noteCount },
      locked: { column: p.locked.column, head: p.locked.head, note: p.locked.note, noteCount: p.locked.noteCount, text: p.locked.text, role: p.locked.role2, label: p.locked.label,
        dataLocked: p.locked.dataLocked, log: p.locked.log, sibling: p.locked.sibling } });
  }

  // The call window's page in its own sandboxed window, answered by a controlled bridge defined after load (its first poll found none and re-arms).
  const callNote = {};
  const callWin = new BrowserWindow({ width: 900, height: 700, useContentSize: true, show: false, webPreferences: { ...windowPreferences() } });
  const callMeasure = `(() => { const n = document.getElementById('call-withheld'), above = document.getElementById('call-note').getBoundingClientRect(), r = n.getBoundingClientRect(), cs = getComputedStyle(n);
    const box = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom), shown: cs.display !== 'none' && r.width > 0 && r.height > 0 };
    return { win: { w: innerWidth, h: innerHeight }, note: box, text: n.textContent, hidden: n.hidden, role: n.getAttribute('role'), polite: n.getAttribute('aria-live'), above: { bottom: Math.round(above.bottom) } }; })()`;
  const callBridge = (withheld) => `(() => { window.__withheld = ${withheld};
    if (!window.msgr) window.msgr = Object.freeze({ invoke: async (channel) => {
      if (channel === 'call.status') return { schemaVersion: 1, state: 'in-call', reason: '', incoming: false, muted: false, ringback: false, revision: 3, video: true, camera: 'off', remoteVideo: false, cameraRef: '', window: 'shown',
        withheld: window.__withheld, withheldNote: window.__withheld ? ${JSON.stringify(withheldNote)} : '' };
      if (channel === 'call.peer') return { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '', found: true, name: 'Alice', about: '', members: 0, sharedName: '', username: '', allowsShots: false, revision: 1 };
      return { schemaVersion: 1, done: false }; } });
    return true; })()`;
  const inCall = async (expr, name) => { for (let i = 0; i < 100; i++) { if (await callWin.webContents.executeJavaScript(expr)) return true; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`timed out waiting for: ${name}`); };
  try {
    await callWin.loadURL(callWindowEntrypoint);
    callWin.show();                                          // a hidden page never polls (document.hidden), so the note would never be asked for
    await callWin.webContents.executeJavaScript(callBridge(true));
    for (const w of probeWidths) {
      callWin.setContentSize(w, 700);
      await inCall(`innerWidth === ${w} && document.getElementById('call-withheld').textContent !== ''`, `call withheld note at ${w}`);
      await callWin.webContents.executeJavaScript(frames);
      const shown = await callWin.webContents.executeJavaScript(callMeasure);
      await callWin.webContents.executeJavaScript('window.__withheld = false; true');
      await inCall("document.getElementById('call-withheld').textContent === ''", `call note cleared at ${w}`);
      await callWin.webContents.executeJavaScript(frames);
      const cleared = await callWin.webContents.executeJavaScript(callMeasure);
      callNote[w] = { shown, cleared };
      await callWin.webContents.executeJavaScript('window.__withheld = true; true');
    }
  } finally { callWin.destroy(); }
  const calls = Object.fromEntries(Object.entries(callNote).map(([w, m]) => [w, callNoteVerdict(m)]));
  report.measurements.windowProtection = { perWidth, callNote, verdicts: { cards, columns, calls } };
  const all = (verdicts) => Object.keys(verdicts).length === probeWidths.length && Object.values(verdicts).every((v) => v.ok === true);
  check(windowProtectionChecks[0], all(cards), cards);
  check(windowProtectionChecks[1], all(columns), columns);
  check(windowProtectionChecks[2], all(calls), calls);
}
