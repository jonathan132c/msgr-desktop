// TEST BUILD ONLY (MSGR-15.3-DESKTOP): the PRODUCTION renderer script src/renderer/groups.js (verbatim) in a vm context over
// fixtures/settings/dom.mjs: the shipped index.html's #chat-list aside (the New message picker with #group-new, the
// #group-create panel, #chat-rows), #details aside (#group-info) and the page-level #group-live. The bridge is the production dispatcher
// (security.ts dispatchCapability) over the handler table the test passes (fixtures/groups/state.mjs). #chat-rows holds the row
// signals chats.js and ui.js write (data-ref / data-kind / data-title from chats.list, aria-selected for the open chat), not
// those scripts themselves. The DOM fake adds an input's `value`; the page's timers are a controlled list fired by tick();
// document.hidden is the test's. Clicks are trusted unless `untrusted`. Every wait is bounded and named.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { dispatchCapability } from '../../../dist/main/security.js';
import { createDom } from '../settings/dom.mjs';
import { within } from './state.mjs';

const entry = 'file:///app/dist/renderer/index.html';
const read = (path) => readFile(new URL(`../../../${path}`, import.meta.url), 'utf8');

/** `members` (MSGR-15.4-DESKTOP, fixtures/groups/groups-members-ui.mjs; MSGR-33.5-DESKTOP: and #group-disband-confirm) also loads the page-level #group-leave-confirm and runs the
 *  production src/renderer/groups-members.js after groups.js, as index.html defers them. */
export async function loadGroupsUi(handlers, { members = false, invite = false, add = false } = {}) {
  // MSGR-30.3-DESKTOP: the authority-free verified badge (loaded before groups.js, as index.html defers it; '' on a pre-fix base).
  // MSGR-33.8-DESKTOP: the authority-free screenshot dot, right after it ('' on a pre-fix base: the assertions fail, not the load).
  const [html, script, membersScript, badgeScript, inviteScript, addScript, shotsScript] = await Promise.all([read('src/renderer/index.html'), read('src/renderer/groups.js'),
    members ? read('src/renderer/groups-members.js') : null, read('src/renderer/verified-badge.js').catch(() => ''),
    invite ? read('src/renderer/group-invite.js') : null, add ? read('src/renderer/groups-add.js') : null, read('src/renderer/shots-dot.js').catch(() => '')]);
  const dom = createDom();
  // MSGR-13.9-DESKTOP: the document's listeners are recorded so a test can deliver an outside click (the DOM fake routes only `scroll` to them).
  const heard = {}, addToDocument = dom.document.addEventListener;
  dom.document.addEventListener = (type, fn) => { (heard[type] ??= []).push(fn); addToDocument(type, fn); };
  dom.body.appendChild(dom.parse(html, '<aside id="chat-list"', 'aside'));
  dom.body.appendChild(dom.parse(html, '<aside id="details"', 'aside'));
  if (members) dom.body.appendChild(dom.parse(html, '<div id="group-leave-confirm"', 'div'));
  // MSGR-33.5-DESKTOP: the page-level disband confirm too, when the shipped page has it (a pre-fix base does not: the retained red run).
  if (members && html.includes('<div id="group-disband-confirm"')) dom.body.appendChild(dom.parse(html, '<div id="group-disband-confirm"', 'div'));
  // MSGR-15.5-DESKTOP: group-invite.js's page-level Reset / Turn off confirm and Join with link dialog, when asked for.
  if (invite) { dom.body.appendChild(dom.parse(html, '<div id="group-invite-confirm"', 'div')); dom.body.appendChild(dom.parse(html, '<div id="group-join-dialog"', 'div')); }
  // MSGR-15.6-DESKTOP: the page-level Add members dialog (groups-add.js), loaded after groups-members.js as index.html defers them.
  if (add) dom.body.appendChild(dom.parse(html, '<section id="group-add-dialog"', 'section'));
  dom.body.appendChild(dom.parse(html, '<p id="group-live"', 'p')); // page level, outside #details
  dom.document.createElementNS = (_ns, tag) => dom.element(tag); // the check box's tick (an svg + path)
  for (const node of dom.all(dom.html)) {
    if (node.localName !== 'input') continue;
    let value = node.attrs.value ?? '';
    Object.defineProperty(node, 'value', { get: () => value, set: (v) => { value = String(v); }, configurable: true });
  }
  const by = (id) => dom.byId.get(id) ?? null;
  // Every non-empty write to the one polite region, in order (a region announces each text it is given).
  const said = [], live = by('group-live'), text = Object.getOwnPropertyDescriptor(live, 'textContent');
  Object.defineProperty(live, 'textContent', { get: text.get, set(v) { text.set.call(live, v); if (String(v) !== '') said.push(String(v)); }, configurable: true });
  const calls = [], inflight = new Set(), timers = [];
  const invoke = (channel, payload) => {
    calls.push({ channel, payload: structuredClone(payload) });
    const answer = (async () => structuredClone(await dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload: structuredClone(payload) })))();
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  };
  const setTimer = (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return t; };
  const clearTimer = (t) => { if (t) t.cancelled = true; };
  // MSGR-30.3-DESKTOP: the platform CustomEvent (type, detail), and chats.js's answer to the picker rows' synchronous msgr:avatar
  // event on #chat-requests: absent here (chats.js does not run), so a row's avatar is blank unless a test installs `avatarAnswer`.
  class CustomEvent { constructor(type, init = {}) { this.type = String(type); this.detail = init.detail ?? null; } }
  const asked = [], seam = { avatar: null };
  const requestsEntry = dom.byId.get('chat-requests');
  if (requestsEntry) requestsEntry.dispatchEvent = (event) => { asked.push(event.detail.ref); seam.avatar?.(event.detail); return true; };
  const context = vm.createContext({ window: { msgr: Object.freeze({ invoke }) }, document: dom.document, setTimeout: setTimer, clearTimeout: clearTimer, Promise, CustomEvent });
  const idle = (name) => within((async () => {
    for (;;) {
      while (inflight.size > 0) await Promise.all([...inflight]);
      await new Promise((resolve) => setImmediate(resolve));
      if (inflight.size === 0) return;
    }
  })(), name);
  const rowsNode = by('chat-rows');
  rowsNode.dispatchEvent = (event) => dom.dispatch(rowsNode, event.type, { detail: event.detail });
  /** Lists `rows` [{ref, title, kind}] as chats.js renders them. */
  const setRows = (rows) => {
    rowsNode.textContent = '';
    for (const r of rows) rowsNode.appendChild(dom.element('div', { class: 'chat-row', role: 'option', 'aria-selected': 'false', 'data-ref': r.ref, 'data-kind': r.kind, 'data-title': r.title }));
  };
  /** Opens the row titled `title` as ui.js does (aria-selected), with the click the scripts follow. */
  const open = (title) => {
    let target = null;
    for (const row of rowsNode.children) { const hit = row.dataset.title === title; row.setAttribute('aria-selected', String(hit)); if (hit) target = row; }
    dom.dispatch(target, 'click');
  };
  // MSGR-15.6-DESKTOP: groups-members.js tells groups-add.js what its read says through a CustomEvent on #group-members.
  const regionNode = by('group-members');
  if (regionNode) regionNode.dispatchEvent = (event) => dom.dispatch(regionNode, event.type, { detail: event.detail });
  if (badgeScript !== '') vm.runInContext(badgeScript, context, { filename: 'verified-badge.js' });
  if (shotsScript !== '') vm.runInContext(shotsScript, context, { filename: 'shots-dot.js' });
  vm.runInContext(script, context, { filename: 'groups.js' });
  if (membersScript) vm.runInContext(membersScript, context, { filename: 'groups-members.js' });
  if (addScript) vm.runInContext(addScript, context, { filename: 'groups-add.js' });
  if (inviteScript) vm.runInContext(inviteScript, context, { filename: 'group-invite.js' });
  const type = (id, value) => { const field = by(id); field.value = value; dom.dispatch(field, 'input'); };
  const click = (node, { untrusted = false } = {}) => { const n = typeof node === 'string' ? by(node) : node; if (!n.disabled) dom.dispatch(n, 'click', { isTrusted: !untrusted }); };
  /** Fires every armed, not cancelled page timer once (the refresh cadence); how many fired. */
  const tick = () => { const due = timers.splice(0).filter((t) => !t.cancelled); for (const t of due) t.fn(); return due.length; };
  const used = (channel) => calls.filter((c) => c.channel === channel);
  /** A click delivered to the document's own listeners (a press outside everything the page's nodes listen on). */
  const documentClick = (target) => { const event = { type: 'click', target, isTrusted: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } }; for (const fn of heard.click ?? []) fn(event); return event; };
  return { dom, by, idle, type, click, open, setRows, tick, used, calls, said, invoke, documentClick, setHidden: (v) => { dom.document.hidden = Boolean(v); },
    /** MSGR-30.3-DESKTOP: the refs the picker asked #chat-requests's msgr:avatar for, and a seam standing in for chats.js's answer. */
    avatarAsks: asked, setAvatarAnswer: (fn) => { seam.avatar = fn; } };
}
