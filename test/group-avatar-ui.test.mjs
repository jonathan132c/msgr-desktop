// MSGR-6.15-DESKTOP (renderer): the group photo in the chat row, the header and the Group details head through the PRODUCTION
// src/renderer/group-avatar.js (verbatim, in a vm context) over the shipped index.html's markup, every bridge call answered by the
// production dispatcher over the production group service (fixtures/groups/state.mjs) and its real worker. The node DOM does no layout:
// element presence, the canvas's pixel data and text are asserted here; the measured layout is the Electron probe's (test/layout, which
// needs the Electron runtime and is reported separately). The HEIC / PNG copy is groups.js's, over the same real handlers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { dispatchCapability } from '../dist/main/security.js';
import { jpegFixture, pngFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { refreshEveryMs } from '../dist/main/groups.js';
import { createDom } from './fixtures/settings/dom.mjs';
import { groupsFixture, within } from './fixtures/groups/state.mjs';
import { loadGroupsUi } from './fixtures/groups/groups-ui.mjs';

const entry = 'file:///app/dist/renderer/index.html';
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

async function member() { const x = await groupsFixture(); await x.bookClubRole('member', 2, 'members'); return x; }
async function setPhoto(x) {
  const ref = await x.ref('Book club');
  await x.choose('photo.jpg', jpegFixture({ metadata: true }));
  assert.equal((await x.call('groups.pickPicture')).state, 'picked');
  assert.equal((await x.call('groups.edit', { ref, name: 'Book club', about: 'Tuesdays', picture: 'new' })).state, 'saved');
  await x.settled('photo saved');
  return ref;
}
/** The production group-avatar.js over a fake DOM: a Book club row, an Alice row, the header avatar, the details avatar and #workspace. */
async function loadAvatarUi(x, refs) {
  const [html, script] = await Promise.all([read('src/renderer/index.html'), read('src/renderer/group-avatar.js')]);
  const dom = createDom(), body = dom.body;
  body.appendChild(dom.parse(html, '<aside id="chat-list"', 'aside'));
  const header = dom.parse(html, '<span id="conversation-avatar"', 'span'), portrait = dom.parse(html, '<span id="details-avatar"', 'span');
  const workspace = dom.element('div', { id: 'workspace' });
  for (const n of [header, portrait, workspace]) body.appendChild(n);
  body.dataset.view = 'workspace';
  // The platform canvas as far as group-avatar.js paints: getContext('2d') over ONE bitmap, reset by a width / height assignment.
  dom.document.createElement = (tag) => {
    const node = dom.element(tag);
    if (tag === 'canvas') {
      let width = 300, height = 150;
      Object.defineProperty(node, 'width', { get: () => width, set: (v) => { width = Number(v); node.bitmap = null; } });
      Object.defineProperty(node, 'height', { get: () => height, set: (v) => { height = Number(v); node.bitmap = null; } });
      node.bitmap = null;
      node.getContext = (kind) => (kind === '2d' ? { createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: (img) => { node.bitmap = Uint8ClampedArray.from(img.data); } } : null);
    }
    return node;
  };
  const rows = dom.byId.get('chat-rows'), inflight = new Set(), timers = [], calls = [], documentListeners = {};
  const addDocumentListener = dom.document.addEventListener;
  dom.document.addEventListener = (type, fn) => { (documentListeners[type] ??= []).push(fn); addDocumentListener(type, fn); };
  const invoke = (channel, payload) => {
    calls.push({ channel, payload: structuredClone(payload) });
    const answer = (async () => structuredClone(await dispatchCapability(x.handlers, { senderUrl: entry, entrypoint: entry, channel, payload: structuredClone(payload) })))();
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  };
  rows.dispatchEvent = (event) => dom.dispatch(rows, event.type, { detail: event.detail });
  const rowFor = (title, ref, kind) => {
    const row = dom.element('div', { class: 'chat-row', 'data-kind': kind, 'data-title': title });
    const avatar = dom.element('span', { class: 'avatar', 'data-profile-ref': ref }); avatar.textContent = title.slice(0, 2).toUpperCase();
    row.appendChild(avatar); row.appendChild(dom.element('span', { class: 'chat-row-text' }));
    return { row, avatar };
  };
  const list = refs.map(([title, ref, kind]) => rowFor(title, ref, kind));
  for (const r of list) rows.appendChild(r.row);
  const context = vm.createContext({ window: { msgr: Object.freeze({ invoke }) }, document: dom.document, setTimeout: (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.cancelled = true; }, MutationObserver: dom.MutationObserver, atob: globalThis.atob, Promise });
  vm.runInContext(script, context, { filename: 'group-avatar.js' });
  const idle = (name) => within((async () => { for (;;) { while (inflight.size > 0) await Promise.all([...inflight]); await new Promise((r) => setImmediate(r)); if (inflight.size === 0) return; } })(), name);
  const canvases = (node) => node.children.filter((c) => c.localName === 'canvas');
  return { dom, list, rows, header, portrait, workspace, calls, idle, canvases, tick() { const due = timers.splice(0).filter((t) => !t.cancelled); for (const t of due) t.fn(); return due.length; },
    announce: () => dom.dispatch(rows, 'msgr:chats', { detail: {} }),
    /** The page's visibility: document.hidden, then the document's visibilitychange listeners (the platform event). */
    setHidden: (v) => { dom.document.hidden = Boolean(v); for (const fn of documentListeners.visibilitychange ?? []) fn({ type: 'visibilitychange' }); } };
}

test('MSGR-6.15 AC1 (UI): the photo paints the group row, the header and the details head with the main process\'s own pixels; initials stay the fallback', async () => {
  const x = await member();
  try {
    const ref = await setPhoto(x), alice = await x.ref('Alice Liddell'), answer = await x.call('groups.avatar', { ref });
    const bytes = Uint8ClampedArray.from(Buffer.from(answer.rgba, 'base64'));
    const ui = await loadAvatarUi(x, [['Book club', ref, 'group'], ['Alice Liddell', alice, 'direct']]);
    await ui.idle('first pass');
    const [group, direct] = ui.list;
    assert.equal(ui.canvases(group.avatar).length, 1, 'the group row\'s avatar carries ONE canvas');
    const canvas = ui.canvases(group.avatar)[0];
    assert.deepEqual([canvas.width, canvas.height, canvas.attrs['aria-hidden'], canvas.className], [answer.width, answer.height, 'true', 'profile-pixels group-pixels']);
    assert.deepEqual([...canvas.bitmap], [...bytes], 'the canvas holds exactly the pixels groups.avatar answered');
    assert.equal(group.avatar.textContent, 'BO', 'the initials stay in the node as the fallback');
    assert.equal(ui.canvases(direct.avatar).length, 0, 'a direct chat\'s avatar is never touched');
    assert.deepEqual(ui.calls.filter((c) => c.channel === 'groups.avatar').map((c) => c.payload), [{ ref }], 'one ask per group ref, never the direct row');
    assert.equal(ui.canvases(ui.header).length, 0, 'no chat is selected yet: the header stays empty');
    // Selecting the group puts the same photo in the header, opening the details puts it in the Group details head.
    ui.header.dataset.profileRef = ref; await ui.idle('header');
    assert.equal(ui.canvases(ui.header).length, 1); assert.deepEqual([...ui.canvases(ui.header)[0].bitmap], [...bytes]);
    assert.equal(ui.canvases(ui.portrait).length, 0, 'details closed');
    ui.workspace.dataset.details = 'open'; await ui.idle('details');
    assert.equal(ui.canvases(ui.portrait).length, 1); assert.deepEqual([...ui.canvases(ui.portrait)[0].bitmap], [...bytes]);
    // Switching to the direct chat withdraws the header's and the details' canvases (width 0, detached) and leaves the row's.
    const headerCanvas = ui.canvases(ui.header)[0];
    ui.header.dataset.profileRef = alice; await ui.idle('direct selected');
    assert.deepEqual([ui.canvases(ui.header).length, ui.canvases(ui.portrait).length, headerCanvas.width, headerCanvas.parentNode], [0, 0, 0, null]);
    assert.equal(ui.canvases(group.avatar).length, 1);
  } finally { await x.cleanup(); }
});

test('MSGR-6.15 (UI): protected withdraws every canvas at once; a hidden page withdraws and pauses; it repaints when access returns', async () => {
  const x = await member();
  try {
    const ref = await setPhoto(x), ui = await loadAvatarUi(x, [['Book club', ref, 'group']]);
    ui.header.dataset.profileRef = ref; ui.workspace.dataset.details = 'open'; await ui.idle('painted');
    const nodes = [ui.list[0].avatar, ui.header, ui.portrait], held = nodes.map((n) => ui.canvases(n)[0]);
    assert.ok(held.every(Boolean), 'row, header and details all painted');
    x.dialog.hidden = true; ui.tick(); await ui.idle('protected');
    assert.deepEqual(nodes.map((n) => ui.canvases(n).length), [0, 0, 0]); assert.deepEqual(held.map((c) => [c.width, c.height, c.parentNode]), [[0, 0, null], [0, 0, null], [0, 0, null]]);
    x.dialog.hidden = false; ui.tick(); await ui.idle('back');
    assert.deepEqual(nodes.map((n) => ui.canvases(n).length), [1, 1, 1], 'protection ended: the photo is shown again');
    // The page hidden: canvases withdrawn, and no ask is made while it stays hidden.
    const asks = ui.calls.length;
    ui.setHidden(true); await ui.idle('hidden');
    assert.deepEqual(nodes.map((n) => ui.canvases(n).length), [0, 0, 0]);
    ui.tick(); await ui.idle('hidden poll'); ui.announce(); await ui.idle('hidden announce');
    assert.equal(ui.calls.length, asks, 'nothing is asked while the page is hidden');
    ui.setHidden(false); await ui.idle('visible again');
    assert.deepEqual(nodes.map((n) => ui.canvases(n).length), [1, 1, 1]);
  } finally { await x.cleanup(); }
});

test('MSGR-6.15 (UI): none / transport clear the node back to its initials; a Remove clears it everywhere; a text rewrite that detaches the canvas is repainted', async () => {
  const x = await member();
  try {
    const ref = await setPhoto(x), ui = await loadAvatarUi(x, [['Book club', ref, 'group']]);
    ui.header.dataset.profileRef = ref; await ui.idle('painted');
    const [group] = ui.list;
    // chats.js / profile.js rewrite an avatar's text, which drops its children: the next pass repaints.
    group.avatar.textContent = 'BC'; assert.equal(ui.canvases(group.avatar).length, 0);
    ui.tick(); await ui.idle('repainted');
    assert.equal(ui.canvases(group.avatar).length, 1); assert.equal(group.avatar.textContent, 'BC');
    // A transport failure (nothing cached after a relaunch, the store unreachable) clears to initials.
    await x.relaunch(); x.relay.mode.fetch = 'throw';
    assert.equal(await x.ref('Book club'), ref, 'the row ref survives a relaunch, so the page still asks for the same group');
    ui.tick(); await ui.idle('transport');
    assert.deepEqual([ui.canvases(group.avatar).length, ui.canvases(ui.header).length, group.avatar.textContent], [0, 0, 'BC'], 'transport clears it; the initials are what is left');
    // Remove photo everywhere it was painted.
    x.relay.mode.fetch = 'ok'; x.advanceGroups(refreshEveryMs); ui.tick(); await ui.idle('shown again');
    assert.equal(ui.canvases(group.avatar).length, 1);
    assert.equal((await x.call('groups.edit', { ref: await x.ref('Book club'), name: 'Book club', about: 'Tuesdays', picture: 'remove' })).state, 'saved'); await x.settled('removed');
    const old = ui.canvases(group.avatar)[0];
    ui.tick(); await ui.idle('cleared');
    assert.deepEqual([ui.canvases(group.avatar).length, ui.canvases(ui.header).length, old.width, old.parentNode], [0, 0, 0, null]);
  } finally { await x.cleanup(); }
});

test('MSGR-6.15 (UI): a HEIC photo has its own message, a PNG is picked, and the copy no longer says "Choose a JPEG photo."', async () => {
  const x = await groupsFixture();
  try {
    const listed = []; const s = await x.f.call('chats.status');
    for (let index = 0; index < s.rows; index++) { const r = await x.f.call('chats.list', { index }); listed.push({ ref: r.ref, title: r.title, kind: r.kind }); }
    const ui = await loadGroupsUi(x.handlers);
    ui.setRows(listed); ui.open('Book club'); await ui.idle('group info shown');
    await x.choose('IMG_0001.heic', Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic\0\0\0\0mif1', 'latin1'), Buffer.alloc(8)]));
    ui.click('group-edit-photo'); await ui.idle('heic picked');
    const note = ui.by('group-edit-note');
    assert.equal(ui.said.at(-1), 'HEIC photos aren’t supported. Choose a JPEG or PNG photo.'); assert.equal(note.textContent, ui.said.at(-1));
    assert.equal(note.dataset.warn, 'true');
    await x.choose('photo.avif', Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypavif\0\0\0\0mif1', 'latin1'), Buffer.alloc(8)]));
    ui.click('group-edit-photo'); await ui.idle('avif picked');
    assert.equal(ui.said.at(-1), 'Choose a JPEG or PNG photo.');
    assert.doesNotMatch(await read('src/renderer/groups.js'), /Choose a JPEG photo\./, 'the old copy is gone from the shipped script');
    await x.choose('photo.png', pngFixture({ metadata: false }));
    ui.click('group-edit-photo'); await ui.idle('png picked');
    assert.equal(ui.said.at(-1), 'New photo chosen. It is published when you save.', 'a picked photo is told as before');
  } finally { await x.cleanup(); }
});

test('MSGR-6.15 (UI): the page loads group-avatar.js once, right after profile.js (it needs no other script: the groups.js chain stays as pinned)', async () => {
  const html = await read('src/renderer/index.html');
  assert.equal(html.match(/<script src="\.\/group-avatar\.js" defer><\/script>/g)?.length, 1);
  assert.match(html, /<script src="\.\/profile\.js" defer><\/script><script src="\.\/group-avatar\.js" defer><\/script><script src="\.\/profile-edit\.js" defer><\/script>/);
});
