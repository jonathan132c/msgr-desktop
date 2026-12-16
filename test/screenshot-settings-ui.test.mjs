// MSGR-33.11-DESKTOP (renderer, settings): the "Require screenshot blocking" switches through the production screenshot-lock.js over the fake
// DOM (fixtures/screenshot-policy/ui.mjs): a TRUSTED click sends ONE screenshots.set for the selected chat and flips the switch; an untrusted
// click sends nothing; a refused answer puts the switch back and, for a group, shows the main process's note ("Only admins can change this");
// the group switch is shown only when the status says this account may set it. The main-process re-check of the admin role is
// screenshot-capability.test.mjs (AC3). Presence and state only: no measured layout is claimed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadScreenshotUi } from './fixtures/screenshot-policy/ui.mjs';

const REF = 'c'.repeat(32);
const status = (extra = {}) => ({ schemaVersion: 1, found: true, kind: 'direct', required: false, settable: true, locked: false, lockTitle: '', lockBody: '', banner: '', revision: 1, shielded: false, ...extra });

test('MSGR-33.11 settings: the direct switch follows the status; a trusted click sends ONE screenshots.set {ref, on} and flips it; an untrusted click sends nothing', async () => {
  const state = { required: false }, sets = [];
  const ui = await loadScreenshotUi(async (channel, payload) => {
    if (channel === 'screenshots.set') { sets.push(payload); state.required = payload.on; return { schemaVersion: 1, done: true, state: 'applied', note: '' }; }
    return status({ required: state.required });
  });
  await ui.choose(REF);
  const sw = ui.by('contact-profile-shots');
  assert.equal(sw.disabled, false); assert.equal(sw.getAttribute('aria-checked'), 'false');
  await sw.dispatch('click', { isTrusted: false }); await ui.settle();
  assert.deepEqual(sets, [], 'a script-made click is no authority');
  await sw.dispatch('click', { isTrusted: true }); await ui.settle();
  assert.deepEqual(sets, [{ ref: REF, on: true }]);
  assert.equal(sw.getAttribute('aria-checked'), 'true'); assert.equal(sw.dataset.state, 'idle');
  await sw.dispatch('click', { isTrusted: true }); await ui.settle();
  assert.deepEqual(sets.at(-1), { ref: REF, on: false }); assert.equal(sw.getAttribute('aria-checked'), 'false');
  assert.equal(ui.by('group-shots').hidden, true, 'a direct chat shows no group switch');
});

test('MSGR-33.11 settings: a failed or refused set puts the direct switch back', async () => {
  const ui = await loadScreenshotUi(async (channel) => (channel === 'screenshots.set' ? { schemaVersion: 1, done: false, state: 'offline', note: '' } : status()));
  await ui.choose(REF);
  const sw = ui.by('contact-profile-shots');
  await sw.dispatch('click', { isTrusted: true }); await ui.settle();
  assert.equal(sw.getAttribute('aria-checked'), 'false', 'reverted'); assert.equal(sw.dataset.state, 'idle', 'and repainted from the status');
});

test('MSGR-33.11 settings: the group switch is shown only to an admin; a 403 reverts it and shows "Only admins can change this"', async () => {
  const group = { settable: false }, sets = [];
  const ui = await loadScreenshotUi(async (channel, payload) => {
    if (channel === 'screenshots.set') { sets.push(payload); return { schemaVersion: 1, done: false, state: 'forbidden', note: 'Only admins can change this' }; }
    return status({ kind: 'group', settable: group.settable });
  });
  await ui.choose(REF);
  assert.equal(ui.by('group-shots').hidden, true, 'a member sees no switch');
  group.settable = true; await ui.tick();
  const box = ui.by('group-shots'), sw = ui.by('group-shots-switch'), note = ui.by('group-shots-note');
  assert.equal(box.hidden, false); assert.equal(sw.disabled, false);
  await sw.dispatch('click', { isTrusted: false }); await ui.settle();
  assert.deepEqual(sets, []);
  await sw.dispatch('click', { isTrusted: true }); await ui.settle();
  assert.deepEqual(sets, [{ ref: REF, on: true }]);
  assert.equal(sw.getAttribute('aria-checked'), 'false', 'a 403 reverts the switch');
  assert.equal(note.hidden, false); assert.equal(note.textContent, 'Only admins can change this');
  await sw.dispatch('click', { isTrusted: true }); await ui.settle();
  assert.equal(note.textContent, 'Only admins can change this', 'the note is shown again for the next refusal');
  group.settable = false; await ui.tick();
  assert.equal(box.hidden, true); assert.equal(note.hidden, true);
});

test('MSGR-33.11 settings: a status for another kind never drives the wrong switch (a group chat leaves the direct switch off)', async () => {
  const ui = await loadScreenshotUi(async () => status({ kind: 'group', required: true, settable: true }));
  await ui.choose(REF);
  assert.equal(ui.by('contact-profile-shots').disabled, true); assert.equal(ui.by('contact-profile-shots').getAttribute('aria-checked'), 'false');
  assert.equal(ui.by('group-shots-switch').getAttribute('aria-checked'), 'true');
});
