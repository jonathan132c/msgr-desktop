// MSGR-11.280-DESKTOP (review nits of MSGR-6.15-DESKTOP), renderer side: the PRODUCTION src/renderer/group-avatar.js (verbatim, in a vm
// context, fixtures/groups/avatar-ui.mjs) over the shipped index.html's markup, every bridge call answered by the production dispatcher over the
// production group service.
//   N2  the page sends the stamp it painted; an `unchanged` answer keeps the same canvas; a detached canvas asks with '' and is repainted.
//   N5  a Multi preview column's header avatar of a group shows the photo too.
// The node DOM does no layout and delivers no childList mutation: element presence and canvas pixel data are asserted, the poll is driven
// with tick(). Named gaps: the immediate repaint on opening a column (a real-DOM MutationObserver) and the measured layout of the painted
// preview header are not claimed here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { jpegFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { groupsFixture } from './fixtures/groups/state.mjs';
import { loadAvatarUi, read } from './fixtures/groups/avatar-ui.mjs';

async function member() { const x = await groupsFixture(); await x.bookClubRole('member', 2, 'members'); return x; }
async function setPhoto(x) {
  const ref = await x.ref('Book club');
  await x.choose('photo.jpg', jpegFixture({ metadata: true }));
  assert.equal((await x.call('groups.pickPicture')).state, 'picked');
  assert.equal((await x.call('groups.edit', { ref, name: 'Book club', about: 'Tuesdays', picture: 'new' })).state, 'saved');
  await x.settled('photo saved');
  return ref;
}
const asks = (ui) => ui.calls.filter((c) => c.channel === 'groups.avatar');

test('MSGR-11.280 N2 (UI): a painted page sends the stamp it holds; the `unchanged` answer keeps the SAME canvas and creates none', async () => {
  const x = await member();
  try {
    const ref = await setPhoto(x), alice = await x.ref('Alice Liddell'), answer = await x.call('groups.avatar', { ref, stamp: '' });
    const ui = await loadAvatarUi(x, [['Book club', ref, 'group'], ['Alice Liddell', alice, 'direct']]);
    await ui.idle('first pass');
    const [group] = ui.list, canvas = ui.canvases(group.avatar)[0], bitmap = [...canvas.bitmap];
    assert.deepEqual(asks(ui).map((c) => c.payload), [{ ref, stamp: '' }], 'nothing painted yet: the first ask carries no stamp');
    const create = ui.dom.document.createElement; let made = 0;
    ui.dom.document.createElement = (tag) => { if (tag === 'canvas') made++; return create(tag); };
    ui.tick(); await ui.idle('second pass');
    assert.deepEqual(asks(ui).at(-1).payload, { ref, stamp: answer.stamp }, 'every node of the group is painted and attached: its stamp is sent');
    assert.deepEqual([asks(ui).at(-1).answer.state, asks(ui).at(-1).answer.bytes], ['unchanged', 0], 'main answered `unchanged`, no pixels');
    assert.equal(ui.canvases(group.avatar)[0], canvas, 'the SAME canvas object stays'); assert.equal(ui.canvases(group.avatar).length, 1);
    assert.equal(made, 0, 'no canvas was created'); assert.deepEqual([...canvas.bitmap], bitmap, 'and the bitmap is untouched');
    // The header and the details head joining the group make the page's stamp incomplete until they are painted: '' (full pixels) once.
    ui.header.dataset.profileRef = ref; await ui.idle('header selected');
    assert.equal(asks(ui).at(-1).payload.stamp, '', 'a node of this group holds no painting yet');
    assert.equal(ui.canvases(ui.header).length, 1);
    ui.tick(); await ui.idle('all painted');
    assert.equal(asks(ui).at(-1).payload.stamp, answer.stamp); assert.equal(asks(ui).at(-1).answer.state, 'unchanged');
  } finally { await x.cleanup(); }
});

test('MSGR-11.280 N2 (UI): R2-e a canvas a text write detached asks with \'\' and is repainted; R2-f unchanged answers leave the poll\'s backoff alone', async () => {
  const x = await member();
  try {
    const ref = await setPhoto(x), ui = await loadAvatarUi(x, [['Book club', ref, 'group']]);
    await ui.idle('painted');
    const [group] = ui.list, first = ui.canvases(group.avatar)[0];
    // chats.js / profile.js / multichat.js rewrite an avatar's text, which drops its children.
    group.avatar.textContent = 'BC'; assert.equal(ui.canvases(group.avatar).length, 0);
    ui.tick(); await ui.idle('repainted');
    assert.equal(asks(ui).at(-1).payload.stamp, '', 'the painting is detached: full pixels are asked for');
    assert.equal(asks(ui).at(-1).answer.state, 'ready');
    assert.equal(ui.canvases(group.avatar).length, 1); assert.notEqual(ui.canvases(group.avatar)[0], first); assert.equal(group.avatar.textContent, 'BC');
    // The backoff (500 ms -> 3 s) is the poll's own: an `unchanged` answer is not a change.
    const delays = [];
    for (let i = 0; i < 5; i++) { ui.tick(); await ui.idle(`poll ${i}`); delays.push(ui.timers[0].ms); }
    assert.deepEqual(delays, [500, 1000, 2000, 3000, 3000], 'the delay is armed at 500 ms after a change, then doubles to 3 s while nothing changes');
    assert.equal(asks(ui).at(-1).answer.state, 'unchanged');
  } finally { await x.cleanup(); }
});

// ---- N5 --------------------------------------------------------------------------------------------------------------------------------
test('MSGR-11.280 N5: the fake preview column is built as multichat.js preview() builds one (a source-shape tie)', async () => {
  const source = await read('src/renderer/multichat.js');
  for (const piece of ["el('section', 'conversation column column-preview')", "avatar = el('span', 'avatar')", 'head.append(avatar, title, num, close)', 'node.dataset.ref = ref'])
    assert.ok(source.includes(piece), `multichat.js still contains ${piece}`);
  assert.match(await read('src/renderer/index.html'), /<div id="columns"/);
});

test('MSGR-11.280 N5: a preview column\'s header avatar of a group shows the photo (one canvas, the main process\'s pixels, initials stay), one ask per group', async () => {
  const x = await member();
  try {
    const ref = await setPhoto(x), alice = await x.ref('Alice Liddell'), answer = await x.call('groups.avatar', { ref, stamp: '' });
    const bytes = Uint8ClampedArray.from(Buffer.from(answer.rgba, 'base64'));
    const ui = await loadAvatarUi(x, [['Book club', ref, 'group'], ['Alice Liddell', alice, 'direct']], { columns: [[ref, 'group'], [alice, 'direct']] });
    await ui.idle('first pass');
    const [group, direct] = ui.previews;
    assert.equal(ui.canvases(group.avatar).length, 1, 'the group preview header carries ONE canvas');
    const canvas = ui.canvases(group.avatar)[0];
    assert.deepEqual([canvas.width, canvas.height, canvas.attrs['aria-hidden'], canvas.className], [answer.width, answer.height, 'true', 'profile-pixels group-pixels']);
    assert.deepEqual([...canvas.bitmap], [...bytes]); assert.equal(group.avatar.textContent, 'BO', 'the initials stay as the fallback');
    assert.equal(ui.canvases(ui.list[0].avatar).length, 1, 'the row is painted as before');
    assert.deepEqual(asks(ui).map((c) => c.payload), [{ ref, stamp: '' }], 'one ask for the group, row and preview alike; never the direct chat');
    // R5-a: a direct chat's preview column is never painted.
    assert.equal(ui.canvases(direct.avatar).length, 0);
  } finally { await x.cleanup(); }
});

test('MSGR-11.280 N5: R5-b closing the column clears its canvas; a reopened column is painted again', async () => {
  const x = await member();
  try {
    const ref = await setPhoto(x), ui = await loadAvatarUi(x, [['Book club', ref, 'group']], { columns: [[ref, 'group']] });
    await ui.idle('painted');
    const [group] = ui.previews, canvas = ui.canvases(group.avatar)[0];
    assert.ok(canvas, 'painted');
    group.section.remove(); ui.tick(); await ui.idle('closed');
    assert.deepEqual([canvas.width, canvas.height, canvas.parentNode], [0, 0, null], 'the closed column\'s canvas is released');
    const reopened = ui.previewColumn(ref, 'group'); ui.columns.appendChild(reopened.section);
    ui.tick(); await ui.idle('reopened');
    assert.equal(ui.canvases(reopened.avatar).length, 1);
  } finally { await x.cleanup(); }
});

test('MSGR-11.280 N5: R5-c protected withdraws the preview canvas with the rest and it repaints when access returns; R5-d a hidden page withdraws it and asks nothing', async () => {
  const x = await member();
  try {
    const ref = await setPhoto(x), ui = await loadAvatarUi(x, [['Book club', ref, 'group']], { columns: [[ref, 'group']] });
    ui.header.dataset.profileRef = ref; ui.workspace.dataset.details = 'open'; await ui.idle('painted');
    const nodes = [ui.list[0].avatar, ui.header, ui.portrait, ui.previews[0].avatar];
    assert.deepEqual(nodes.map((n) => ui.canvases(n).length), [1, 1, 1, 1]);
    x.dialog.hidden = true; ui.tick(); await ui.idle('protected');
    assert.deepEqual(nodes.map((n) => ui.canvases(n).length), [0, 0, 0, 0]);
    x.dialog.hidden = false; ui.tick(); await ui.idle('back');
    assert.deepEqual(nodes.map((n) => ui.canvases(n).length), [1, 1, 1, 1]);
    const before = ui.calls.length;
    ui.setHidden(true); await ui.idle('hidden');
    assert.deepEqual(nodes.map((n) => ui.canvases(n).length), [0, 0, 0, 0]);
    ui.tick(); await ui.idle('hidden poll');
    assert.equal(ui.calls.length, before, 'nothing is asked while the page is hidden');
  } finally { await x.cleanup(); }
});

test('MSGR-11.280 N5: R5-e a page without #columns still runs and paints the row, the header and the details', async () => {
  const x = await member();
  try {
    const ref = await setPhoto(x), ui = await loadAvatarUi(x, [['Book club', ref, 'group']]);
    ui.header.dataset.profileRef = ref; ui.workspace.dataset.details = 'open'; await ui.idle('painted');
    assert.deepEqual([ui.list[0].avatar, ui.header, ui.portrait].map((n) => ui.canvases(n).length), [1, 1, 1]);
    assert.equal(ui.columns, null);
  } finally { await x.cleanup(); }
});
