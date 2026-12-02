// MSGR-15.1-DESKTOP: the own-profile editor's production UI (src/renderer/profile-edit.js over the shipped index.html markup,
// fixtures/profile-edit/ui.mjs) driving the production editor and resolve piece (fixtures/profile-edit/harness.mjs) through the
// production dispatcher: Settings > Profile and onboarding step 2, trusted-only actions, the codec as the only validator, the
// shipped profile-edit.css against the board's OnboardProfile.dc.html values.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { profileCodec } from '../dist/main/profile-codec.js';
import { jpegFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { profileEditFixture, within } from './fixtures/profile-edit/harness.mjs';
import { loadProfileEditUi } from './fixtures/profile-edit/ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('MSGR-15.1 AC1: Settings > Profile edits name, about and picture through the production UI and the main-process picker, and the resolved profile changes', async () => {
  const x = await profileEditFixture();
  try {
    const ui = await loadProfileEditUi(x.handlers);
    await ui.idle('prefill');
    assert.equal(ui.by('profile').dataset.state, 'ready');
    assert.equal(ui.by('profile-edit-save').disabled, true);
    assert.equal(ui.by('profile-edit-save').textContent, 'Add your first name to save');
    ui.type('profile-edit-first', 'Rowan'); ui.type('profile-edit-last', 'Ortiz'); ui.type('profile-edit-about', 'Floor 3 rep');
    assert.equal(ui.by('profile-edit-initials').textContent, 'RO');
    assert.equal(ui.by('profile-edit-save').disabled, false);
    await x.choose('me.jpg', jpegFixture({ metadata: true }));
    ui.click('profile-edit-photo', { untrusted: true });
    assert.equal(ui.used('profiles.pickPicture').length, 0, 'a script-made click opens no picker');
    ui.click('profile-edit-photo'); await ui.idle('picked');
    assert.equal(x.dialog.opened, 1);
    assert.equal(ui.by('profile').dataset.picture, 'picked');
    assert.equal(ui.by('profile-edit-photo-hint').textContent, 'New photo chosen. It is published when you save.');
    assert.equal(ui.by('profile-edit-remove').hidden, false);
    ui.click('profile-edit-save', { untrusted: true });
    assert.equal(ui.used('profiles.editSave').length, 0, 'a script-made click publishes nothing');
    ui.click('profile-edit-save'); await ui.idle('saved');
    assert.deepEqual(ui.used('profiles.editSave').map((c) => c.payload), [{ name: 'Rowan Ortiz', about: 'Floor 3 rep', picture: 'new' }]);
    assert.equal(ui.by('profile-edit-note').textContent, 'Saved. People you message see your new profile.');
    await within(x.refreshes[0], 'own refresh');
    const key = x.h.ctx.profileKey(), put = JSON.parse(x.relay.writes().at(-1).body.toString('utf8'));
    assert.equal(profileCodec.openText(key, 'name', put.nameCiphertext), 'Rowan Ortiz');
    key.fill(0);
    assert.equal(x.f.profiles.display(x.aci).name, 'Rowan Ortiz', 'the resolved own profile (lists, header, details) shows the edit');
    // Re-opening Settings prefills from the published profile.
    ui.setView('workspace'); ui.setView('settings'); await ui.idle('reopened');
    assert.equal(ui.by('profile-edit-first').value, 'Rowan'); assert.equal(ui.by('profile-edit-last').value, 'Ortiz');
    assert.equal(ui.by('profile').dataset.picture, 'set');
    assert.equal(ui.by('profile-edit-photo').getAttribute('aria-label'), 'Change photo');
  } finally { await x.cleanup(); }
});

test('MSGR-15.1 AC2: the UI adds no validation of its own: an over-long name reaches the codec, whose refusal is one note and publishes nothing', async () => {
  const x = await profileEditFixture();
  try {
    const ui = await loadProfileEditUi(x.handlers);
    await ui.idle('prefill');
    for (const [id, max] of [['profile-edit-first', '64'], ['profile-edit-last', '64'], ['profile-edit-about', '140'], ['ob-profile-first', '64'], ['ob-profile-about', '140']]) {
      assert.equal(ui.by(id).getAttribute('maxlength'), max, `${id}: the artboard's affordance`);
    }
    ui.type('profile-edit-first', 'a'.repeat(64)); ui.type('profile-edit-last', 'b'.repeat(64));
    ui.click('profile-edit-save'); await ui.idle('refused');
    assert.equal(ui.used('profiles.editSave')[0].payload.name.length, 129, 'sent as typed');
    assert.equal(ui.by('profile-edit-note').textContent, 'That profile can’t be saved: the name, about or photo is too long or not allowed. Nothing was changed.');
    assert.equal(x.relay.writes().length, 0, 'nothing published');
    await x.choose('notes.txt', Buffer.from('plain text'));
    ui.click('profile-edit-photo'); await ui.idle('pick refused');
    assert.equal(ui.by('profile-edit-note').textContent, 'That file isn’t a photo this app can read. Choose a JPEG photo.');
    assert.equal(ui.by('profile').dataset.picture, 'none');
  } finally { await x.cleanup(); }
});

test('MSGR-15.1: onboarding step 2 publishes through the same channels and only a saved answer leads on (data-saved)', async () => {
  const x = await profileEditFixture();
  try {
    const ui = await loadProfileEditUi(x.handlers, { view: 'onboarding' });
    const step = ui.by('onboarding-profile');
    step.hidden = false; await ui.idle('step shown');
    assert.equal(ui.by('ob-profile-save').textContent, 'Add your first name to continue');
    ui.type('ob-profile-first', 'Rowan');
    assert.equal(ui.by('ob-profile-save').textContent, 'Continue');
    x.relay.fail.put = 503;
    ui.click('ob-profile-save'); await ui.idle('offline');
    assert.equal(ui.by('ob-profile-note').textContent, 'Can’t reach the server. Nothing was changed. Try again.');
    assert.equal(step.dataset.saved, undefined, 'a failed save keeps the step');
    delete x.relay.fail.put;
    ui.click('ob-profile-save'); await ui.idle('saved');
    assert.equal(step.dataset.saved, '1');
    assert.deepEqual(ui.used('profiles.editSave').map((c) => c.payload.name), ['Rowan', 'Rowan']);
  } finally { await x.cleanup(); }
});

test('MSGR-15.1: profile-edit.css is the editor\'s ONE theme file, its values the board artboard\'s, and the markup loads it', async () => {
  // The reference values transcribed from the board's design/msgr/OnboardProfile.dc.html (88 px / 28 px photo button, 32 px / 11 px
  // badge with a 3 px ring, 52 px / 16 px fields, 16 px row gap, 12 px field gap); the board is not part of this repository.
  const [css, html] = await Promise.all([read('src/renderer/profile-edit.css'), read('src/renderer/index.html')]);
  assert.match(html, /<link rel="stylesheet" href="\.\/profile-edit\.css">/);
  for (const [name, value] of [['--pe-photo', '88px'], ['--pe-photo-radius', 'var(--radius-6)'], ['--pe-badge', '32px'], ['--pe-badge-radius', '11px'],
    ['--pe-badge-ring', '3px'], ['--pe-field-height', '52px'], ['--pe-field-radius', 'var(--radius-3)'], ['--pe-row-gap', 'var(--space-4)'], ['--pe-fields-gap', 'var(--space-3)']]) {
    assert.match(css, new RegExp(`${name}: ${value.replace(/[()]/g, '\\$&')};`), name);
  }
  const tokens = await read('src/renderer/tokens.css');
  assert.match(tokens, /--radius-6: 28px;/); assert.match(tokens, /--radius-3: 16px;/);
  assert.match(css, /\.profile-edit\[hidden\] \{ display: none; \}/);
  // No product colour outside tokens.css: every colour is a var().
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-fA-F]{3,8}\b|rgb\(/);
});
