// MSGR-11.204-DESKTOP (MSGR-15.18-DESKTOP review nits, renderer: 3, 8, 9, 10, 11). The verbatim ui.js + chats.js +
// profile.js (fixtures/chats/chats-ui.mjs, timers only on tick()) over the production profiles.view / chats boundaries
// (fixtures/profile/harness.mjs) and the real encrypted store; markup claims read the shipped index.html / workspace.css
// (element and text presence only: no measured layout is claimed and no geometry changed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readApplied, syncNamespace, linkedStateRecordId } from '../dist/main/sync.js';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { messagesFixture, alice, groupId } from './fixtures/messages/harness.mjs';
import { deferred, peerKey, profileFixture, profilePath, wire, within } from './fixtures/profile/harness.mjs';

const pixels = (node) => node?.children.find((child) => child.tagName === 'CANVAS') ?? null;
const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');

/** A resolved profile for alice, then the UI over a bridge whose profiles.view replies can be held by `hold(match)`. */
async function resolvedUi(m, f, name) {
  const commit = f.nextCommit();
  f.responses.set(profilePath(alice), wire(name));
  await f.profiles.learned(alice, peerKey.toString('base64'));
  await within(commit, 'profile resolved');
  const holds = [];
  const ui = await loadChatsUi(async (channel, payload) => {
    const answer = await f.call(channel, payload);
    const held = channel === 'profiles.view' ? holds.find((h) => !h.taken && h.match(payload)) : null;
    if (held) { held.taken = true; held.entered.resolve(); await held.release.promise; }
    return answer;
  }, { profiles: true });
  const hold = (match) => { const h = { match, taken: false, entered: deferred(), release: deferred() }; holds.push(h); return h; };
  ui.by('sync').hidden = false;
  await ui.rendered(1);
  return { ui, hold, releaseAll: () => { for (const h of holds) h.release.resolve(); } };
}

test('MSGR-11.204 nit 8: #details-title has one writer (ui.js: Group details / Details); the name shows in #details-name', async () => {
  const m = await messagesFixture(), f = profileFixture(m.h);
  let releaseAll = () => {};
  try {
    const name = 'Resolved peer';
    const view = await resolvedUi(m, f, name); releaseAll = view.releaseAll;
    const { ui } = view;
    const group = f.chats.members().find((item) => item.groupId === groupId).row.title;
    ui.activateButton(ui.row(group), 'Enter');
    await ui.until(() => ui.by('details-name').textContent === group && !ui.by('details-avatar').hidden, 'group details render');
    await ui.idle();
    assert.equal(ui.by('details-title').textContent, 'Group details', 'the design heading stays after profiles.view answered');
    assert.equal(ui.by('details-name').hidden, false);
    ui.activateButton(ui.row(name), 'Enter');
    await ui.until(() => ui.by('details-name').textContent === name && pixels(ui.by('details-avatar')), 'direct details render');
    await ui.idle();
    assert.equal(ui.by('details-title').textContent, 'Details');
    const source = await readFile(new URL('../src/renderer/profile.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /by\('details-title'\)/, 'profile.js never writes the heading');
    assert.match(html, /<h2 id="details-title">Details<\/h2><p id="details-name" class="details-about" hidden><\/p><p id="details-about"/);
  } finally { releaseAll(); await f.cleanup(); await m.cleanup(); }
});

test('MSGR-11.204 nit 9: the details portrait and Members section carry a named gap, and Members has a visible heading', () => {
  assert.match(html, /<!-- Named gap \(MSGR-15\.18-DESKTOP\):[^>]*details portrait[^>]*Members[^>]*-->\n<aside id="details"/);
  assert.match(html, /<section id="details-members-section" class="profile-members-section" aria-labelledby="details-members-title" hidden><h3 id="details-members-title">Members<\/h3><div id="details-members" class="details-rows profile-members"><\/div><\/section>/);
  assert.match(css, /Named gap \(MSGR-15\.18-DESKTOP[^*]*Members/);
  assert.match(css, /\.profile-members-section\[hidden\]/);
});

test('MSGR-11.204 nit 11: the rail profile square keeps its named gap for the blank tile without a Note to Self row', () => {
  assert.match(html, /<!-- Named gap \(MSGR-13\.1-DESKTOP, MSGR-15\.18-DESKTOP\):[^>]*Note to Self[^>]*-->\n<span id="rail-profile"/);
});

test('MSGR-11.204 nit 10: a large group\'s members appear batch by batch under aria-busy before every portrait answer resolved', async () => {
  const m = await messagesFixture(), h = m.h, f = profileFixture(h);
  let releaseAll = () => {};
  try {
    const extra = Array.from({ length: 30 }, (_, i) => `99999999-9999-4999-8999-${String(i).padStart(12, '0')}`);
    const state = readApplied(h.store());
    await h.store().put(syncNamespace, linkedStateRecordId, { ...state, groups: state.groups.map((g) => g.groupId !== groupId ? g
      : { ...g, members: [...g.members, ...extra.map((aci) => ({ aci, role: 'member' }))] }) });
    const view = await resolvedUi(m, f, 'Resolved peer'); releaseAll = view.releaseAll;
    const { ui } = view;
    const last = view.hold((payload) => payload.index >= 25);
    const group = f.chats.members().find((item) => item.groupId === groupId).row.title;
    ui.activateButton(ui.row(group), 'Enter');
    await within(last.entered.promise, 'a late member answer held');
    const roster = ui.by('details-members');
    await ui.until(() => roster.children.length > 0, 'earlier member batches attached while one answer is held');
    assert.equal(ui.by('details-members-section').hidden, false, 'the Members section shows while loading');
    assert.equal(roster.getAttribute('aria-busy'), 'true', 'the pending state is exposed');
    const early = roster.children.length;
    assert.ok(early < extra.length, 'not every member is listed yet');
    last.release.resolve();
    await ui.idle();
    assert.equal(roster.getAttribute('aria-busy'), null, 'the pending state ends with the last batch');
    assert.ok(roster.children.length >= extra.length, 'every member listed once all answers arrived');
  } finally { releaseAll(); await f.cleanup(); await m.cleanup(); }
});

test('MSGR-11.204 nit 3: a moved revision (not protected) re-asks without first withdrawing what is painted; protected still withdraws', async () => {
  const m = await messagesFixture(), h = m.h, f = profileFixture(h);
  let releaseAll = () => {};
  try {
    const name = 'Resolved peer';
    const view = await resolvedUi(m, f, name); releaseAll = view.releaseAll;
    const { ui, hold } = view;
    ui.activateButton(ui.row(name), 'Enter');
    const header = ui.by('conversation-avatar'), ref = header.dataset.profileRef;
    await ui.until(() => pixels(header) && pixels(ui.by('details-avatar')), 'portraits painted');
    await ui.idle();
    const other = ui.rows.children.map((row) => row.children[0]?.dataset.profileRef).find((r) => r && r !== ref);
    assert.ok(other, 'another listed row has a portrait ref');
    // A snapshot write moves profiles.view's one revision; the next refresh re-asks every row and one reply is held (pending).
    const moved = () => h.store().put(syncNamespace, linkedStateRecordId, readApplied(h.store()));
    await moved();
    const pendingRow = hold((payload) => payload.ref === other && payload.index === -1);
    ui.tick();
    await within(pendingRow.entered.promise, 'a refresh is pending on another row');
    await ui.until(() => pixels(header), 'header repainted at the new revision');
    const painted = pixels(header);
    // The revision moves again while that refresh is pending: the poll's check() sees it, and the re-ask is held.
    await moved();
    let seen = 0;
    const reask = hold((payload) => payload.ref === ref && payload.index === -1 && ++seen === 2);
    ui.tick();
    await within(reask.entered.promise, 'the fresh refresh asks the selected row again');
    assert.equal(pixels(header), painted, 'still painted while the fresh answer is in flight');
    assert.ok(painted.width > 0, 'its backing store was not released');
    reask.release.resolve(); pendingRow.release.resolve();
    await ui.idle();
    assert.ok(pixels(header) && pixels(header) !== painted && painted.width === 0, 'replaced by the fresh answer');
    // Protection is unchanged: a protected answer withdraws every portrait at once.
    f.protection.screenLocked(true);
    ui.tick(); await ui.idle();
    assert.equal(pixels(header), null, 'protected answer withdraws');
    const source = await readFile(new URL('../src/renderer/profile.js', import.meta.url), 'utf8');
    assert.match(source, /MSGR-11\.204-DESKTOP: declined[^\n]*per-ref revision/, 'the per-ref revision remainder is declined at the site');
  } finally { releaseAll(); await f.cleanup(); await m.cleanup(); }
});
