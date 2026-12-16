// MSGR-18.6-DESKTOP (renderer): the Nickname row, the nickname sheet, the title / subtitle, the chat list row, the conversation
// header and the Verify safety number copy through the VERBATIM ui.js + chats.js + compose.js + timer.js + safety.js + block.js +
// contact-profile.js (fixtures/chats/chats-ui.mjs `contactProfile`), every bridge call answered by the production dispatcher
// over fixtures/nicknames/state.mjs (the real message path and account sync, the production chat list with Alice's shared
// profile name "Mara Okafor", the real profiles.view and nickname boundaries). Every wait is on a signal the scripts write
// (#contact-profile data-loads / data-nickname-answers, the rows chats.js repaints), bounded and named.
//   AC2: Save "Mars" -> the profile title, the chat list row and the conversation header read exactly "Mars" and the subtitle
//        "Nickname · profile name Mara Okafor"; Remove nickname -> all three read "Mara Okafor" again, the subtitle gone.
//   AC3: 33 characters -> the field holds 32 and the counter reads 32/32; only spaces -> Save nickname disabled.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { sheetOrder } from './fixtures/contact-profile/dom.mjs';
import { nicknameFixture, PROFILE_NAME } from './fixtures/nicknames/state.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const trusted = (node, type = 'click', init = {}) => node.dispatch(type, { isTrusted: true, ...init });

async function nicknameUi() {
  const x = await nicknameFixture();
  let c;
  try {
    c = await loadChatsUi((channel, payload) => x.call(channel, JSON.parse(JSON.stringify(payload))),
      { wide: true, safety: true, timer: true, block: true, composer: true, contactProfile: true });
    await c.rendered(1);
    await c.until(() => c.row(PROFILE_NAME) !== null, 'the contact listed by her shared profile name');
  } catch (error) { await x.cleanup(); throw error; }
  const panel = c.by('contact-profile'), loads = () => Number(panel.dataset.loads ?? 0), answers = () => Number(panel.dataset.nicknameAnswers ?? 0);
  const calls = (channel) => c.calls.filter((k) => k.channel === channel).map((k) => JSON.parse(k.payload));
  const open = async () => {
    c.row(PROFILE_NAME).click();
    await c.until(() => !['none', undefined].includes(c.by('safety').dataset.state) && ['blocked', 'unblocked'].includes(c.by('block').dataset.state), 'safety and block read the chat');
    const before = loads();
    trusted(c.by('conversation-identity'));
    await c.until(() => loads() > before, 'the profile answered');
  };
  const type = (text) => { const f = c.by('nickname-field'); f.value = text; f.dispatch('input'); };
  /** The three surfaces AC2 names, as the user reads them. */
  const surfaces = () => ({ title: c.by('contact-profile-name').textContent, row: c.rows.children.find((r) => r.getAttribute('aria-selected') === 'true')?.dataset.title,
    header: c.by('conversation-name').textContent });
  const cleanup = async () => { await c.idle(); await x.settled('nickname UI settled'); await x.cleanup(); };
  return { x, c, panel, loads, answers, calls, open, type, surfaces, cleanup };
}

test('MSGR-18.6 AC2 saving Mars shows it on the profile title, the chat list row and the header with the subtitle; Remove nickname restores Mara Okafor on all three', async () => {
  const u = await nicknameUi();
  try {
    const { c } = u, row = c.by('contact-profile-nickname');
    await u.open();
    assert.deepEqual(u.surfaces(), { title: PROFILE_NAME, row: PROFILE_NAME, header: PROFILE_NAME }, 'before: the shared profile name everywhere');
    assert.equal(c.by('contact-profile-nickname-text').textContent, 'Add nickname');
    assert.equal(row.getAttribute('aria-label'), 'Add nickname, Only you see this');
    assert.equal(c.by('contact-profile-subtitle').hidden, true, 'no subtitle while no nickname is set');
    row.dispatch('click', { isTrusted: false });
    assert.equal(c.by('nickname-sheet').hidden, true, 'a script-made click opens nothing');
    trusted(row);
    assert.equal(c.by('nickname-sheet').hidden, false, 'the sheet opens');
    assert.equal(c.by('nickname-title').textContent, `Nickname for ${PROFILE_NAME}`);
    assert.equal(c.by('nickname-copy').textContent, 'Only you see this. It replaces their profile name and username everywhere in the app, on all your linked devices. Mara is never told.');
    assert.deepEqual([c.by('nickname-field').value, c.by('nickname-count').textContent, c.by('nickname-save').disabled, c.by('nickname-remove').hidden], ['', '0/32', true, true]);
    assert.equal(c.focused(), c.by('nickname-field'));
    u.type('Mars');
    assert.deepEqual([c.by('nickname-preview-name').textContent, c.by('nickname-preview-initials').textContent], ['Mars', 'M'], 'the chat-list preview');
    assert.equal(c.by('nickname-save').disabled, false);
    c.by('nickname-save').dispatch('click', { isTrusted: false });
    assert.deepEqual(u.calls('nicknames.set'), [], 'a script-made Save sends nothing');
    trusted(c.by('nickname-save'));
    // The header is re-named synchronously in the same poll that repaints the row (ui.js on msgr:chats), so it is read once the row is.
    await c.until(() => u.answers() === 1 && u.surfaces().title === 'Mars', 'saved and the profile re-read');
    await c.until(() => u.surfaces().row === 'Mars', 'the chat list repainted the row');
    assert.deepEqual(u.calls('nicknames.set'), [{ ref: c.row('Mars').dataset.ref, nickname: 'Mars' }], 'ONE nicknames.set');
    // Four separate clauses, each the exact text the user reads.
    assert.equal(u.surfaces().title, 'Mars', 'the profile title');
    assert.equal(c.row('Mars').dataset.title, 'Mars', 'the chat list row');
    assert.equal(c.by('conversation-name').textContent, 'Mars', 'the conversation header');
    assert.deepEqual([c.by('contact-profile-subtitle').hidden, c.by('contact-profile-subtitle').textContent], [false, `Nickname · profile name ${PROFILE_NAME}`]);
    assert.equal(c.by('contact-profile-nickname-text').textContent, 'Nickname: Mars');
    assert.equal(c.by('contact-profile-initials').textContent, 'M', 'initials from the displayed name');
    assert.equal(c.by('nickname-sheet').hidden, true, 'the sheet closed');
    assert.equal(c.by('contact-profile-profile-name').textContent, PROFILE_NAME, 'the Profile name row keeps the raw shared name');
    // Remove nickname: only while one is set, in the warning colour (cp-block).
    trusted(row);
    assert.deepEqual([c.by('nickname-remove').hidden, c.by('nickname-remove').className, c.by('nickname-field').value], [false, 'cp-block', 'Mars']);
    assert.equal(c.by('nickname-save').disabled, true, 'the unchanged prefill cannot be saved');
    trusted(c.by('nickname-remove'));
    await c.until(() => u.answers() === 2 && u.surfaces().title === PROFILE_NAME, 'removed and the profile re-read');
    await c.until(() => u.surfaces().row === PROFILE_NAME, 'the chat list repainted the row');
    assert.deepEqual(u.surfaces(), { title: PROFILE_NAME, row: PROFILE_NAME, header: PROFILE_NAME }, 'all three show Mara Okafor again');
    assert.equal(c.by('contact-profile-subtitle').hidden, true, 'the subtitle is gone');
    assert.equal(c.by('contact-profile-nickname-text').textContent, 'Add nickname');
    assert.deepEqual(u.calls('nicknames.set').map((p) => p.nickname), ['Mars', '']);
    assert.deepEqual(u.x.events, ['nickname.saved', 'nickname.removed']);
  } finally { await u.cleanup(); }
});

test('MSGR-18.6 AC3 33 characters leave 32 in the field and the counter at 32/32; only spaces disable Save nickname; a ZWJ emoji counts once', async () => {
  const u = await nicknameUi();
  try {
    const { c } = u, field = c.by('nickname-field'), save = c.by('nickname-save');
    await u.open();
    trusted(c.by('contact-profile-nickname'));
    u.type('x'.repeat(33));
    assert.equal(field.value, 'x'.repeat(32), 'the field holds 32');
    assert.equal(c.by('nickname-count').textContent, '32/32', 'the counter reads 32/32');
    u.type('   ');
    assert.equal(save.disabled, true, 'only spaces: Save nickname disabled');
    trusted(save);
    await c.idle();
    assert.deepEqual(u.calls('nicknames.set'), [], 'a disabled Save sends nothing');
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}';
    u.type(family.repeat(33));
    assert.deepEqual([field.value, c.by('nickname-count').textContent], [family.repeat(32), '32/32'], 'user-perceived characters, not code units');
    u.type(`${family}ab`);
    assert.equal(c.by('nickname-count').textContent, '3/32');
    // Escape and Cancel send nothing and return focus to the row.
    field.dispatch('keydown', { key: 'Escape' });
    assert.deepEqual([c.by('nickname-sheet').hidden, c.focused()], [true, c.by('contact-profile-nickname')]);
    trusted(c.by('contact-profile-nickname')); trusted(c.by('nickname-cancel'));
    assert.equal(c.by('nickname-sheet').hidden, true);
    assert.deepEqual(u.calls('nicknames.set'), []);
  } finally { await u.cleanup(); }
});

test('MSGR-18.6 review: past 32 the NEW input is refused (mid-text, paste at the start, IME composition), never what is already typed', async () => {
  const u = await nicknameUi();
  try {
    const { c } = u, field = c.by('nickname-field'), a = (n) => 'a'.repeat(n);
    await u.open();
    trusted(c.by('contact-profile-nickname'));
    // The platform's caret: selectionStart / selectionEnd and setSelectionRange, as an <input> has them.
    field.setSelectionRange = (start, end) => { field.selectionStart = start; field.selectionEnd = end; };
    /** One user edit as the platform delivers it: beforeinput (field as it was), the new value, then input. */
    const edit = (from, caret, to, init = {}) => {
      field.value = from; field.setSelectionRange(caret, caret);
      field.dispatch('beforeinput', init); field.value = to; field.dispatch('input', init);
    };
    edit(a(32), 16, `${a(16)}Z${a(16)}`);
    assert.equal(field.value, a(32), 'a character typed mid-text into a full field is refused; the last character is kept');
    assert.deepEqual([field.selectionStart, field.selectionEnd], [16, 16], 'the caret stays where the user typed');
    assert.equal(c.by('nickname-count').textContent, '32/32');
    edit(a(30), 0, `XYZ${a(30)}`);
    assert.equal(field.value, `XY${a(30)}`, 'a paste keeps only what fits at the caret');
    assert.deepEqual([field.selectionStart, field.selectionEnd], [2, 2], 'the caret follows the kept text');
    // IME: nothing is cut mid-composition; the committed text is held to what fits.
    field.value = a(31); field.setSelectionRange(31, 31);
    field.dispatch('compositionstart');
    field.dispatch('beforeinput', { isComposing: true }); field.value = `${a(31)}にほ`; field.dispatch('input', { isComposing: true });
    assert.equal(field.value, `${a(31)}にほ`, 'the composition is never overwritten while it is in progress');
    field.dispatch('compositionend');
    assert.equal(field.value, `${a(31)}に`, 'once committed, only what fits is kept');
    assert.equal(c.by('nickname-count').textContent, '32/32');
  } finally { await u.cleanup(); }
});

test('MSGR-18.6 review: the sheet preview tile is the chat list row\'s avatar (first + last word initials, the row\'s tint) and the header avatar follows a rename', async () => {
  const u = await nicknameUi();
  try {
    const { c } = u, tile = c.by('nickname-preview-initials');
    await u.open();
    trusted(c.by('contact-profile-nickname'));
    u.type('Mara Ada Okafor');
    const row = c.row(PROFILE_NAME);
    assert.equal(tile.textContent, 'MO', 'first word + last word, as chats.js');
    assert.equal(tile.className, row.dataset.tint ? `avatar cp-preview-tile tint-${row.dataset.tint}` : 'avatar cp-preview-tile', 'the row\'s tint');
    assert.ok(row.dataset.tint !== '', 'the fixture row carries a tint, so the class clause above is pinned');
    trusted(c.by('nickname-save'));
    await c.until(() => u.answers() === 1 && u.surfaces().row === 'Mara Ada Okafor', 'saved and the row repainted');
    assert.equal(c.by('contact-profile-initials').textContent, 'MO', 'the profile avatar uses the same rule');
    const renamed = c.row('Mara Ada Okafor');
    assert.equal(c.by('conversation-avatar').textContent, renamed.dataset.initials, 'the header avatar follows the rename');
    assert.equal(c.by('conversation-avatar').className, renamed.dataset.tint ? `avatar tint-${renamed.dataset.tint}` : 'avatar', 'the header tint follows the rename');
  } finally { await u.cleanup(); }
});

test('MSGR-18.6 the Verify safety number copy and the changed warning use the displayed name, say the nickname line only while one is set, and the footnote names it', async () => {
  const u = await nicknameUi();
  try {
    const { c } = u;
    await u.open();
    trusted(c.by('contact-profile-nickname')); u.type('Mars'); trusted(c.by('nickname-save'));
    await c.until(() => u.answers() === 1 && u.surfaces().title === 'Mars', 'saved');
    const loads = Number(c.by('safety').dataset.loads);
    trusted(c.by('contact-profile-verify'));
    await c.until(() => Number(c.by('safety').dataset.loads) > loads, 'the safety screen re-read');
    assert.equal(c.by('safety-help').textContent, "Compare this with Mars's screen, or scan their code, to confirm nobody is between you.");
    assert.deepEqual([c.by('safety-nickname').hidden, c.by('safety-nickname').textContent], [false, `Mars is your nickname for ${PROFILE_NAME}.`]);
    assert.deepEqual([c.by('safety-footnote').hidden, c.by('safety-footnote').textContent], [c.by('safety-verify').hidden, 'A check shows next to Mars in your chats.']);
    assert.equal(c.by('safety-changed-text').textContent, 'Your safety number with Mars has changed. Messages to them wait until you accept the new one.', 'the changed system row names the displayed name');
    // Removed: the nickname line goes, the copy names the profile name.
    await u.x.call('nicknames.set', { ref: c.row('Mars').dataset.ref, nickname: '' });
    await u.x.settled('removed');
    const again = Number(c.by('safety').dataset.loads);
    c.setHidden(true); c.setHidden(false);
    await c.until(() => Number(c.by('safety').dataset.loads) > again, 'the safety screen re-read on becoming visible');
    assert.equal(c.by('safety-help').textContent, `Compare this with ${PROFILE_NAME}'s screen, or scan their code, to confirm nobody is between you.`);
    assert.equal(c.by('safety-nickname').hidden, true, 'no nickname line while none is set');
    assert.equal(c.by('safety-changed-text').textContent, `Your safety number with ${PROFILE_NAME} has changed. Messages to them wait until you accept the new one.`);
  } finally { await u.cleanup(); }
});

test('MSGR-18.6 the shipped markup: the Nickname row is the first row of the first card, the sheet in order, every visual value in contact-profile.css', async () => {
  const [html, css, script] = await Promise.all(['src/renderer/index.html', 'src/renderer/contact-profile.css', 'src/renderer/contact-profile.js'].map(read));
  const start = html.indexOf('<section id="contact-profile"'), section = html.slice(start, html.indexOf('</section>', start));
  const card = section.slice(section.indexOf('<div class="details-rows cp-card">'));
  assert.ok(card.indexOf('id="contact-profile-nickname"') < card.indexOf('id="contact-profile-name-row"'), 'Nickname before Profile name in the first card');
  assert.match(card, /^<div class="details-rows cp-card"><button id="contact-profile-nickname"/, 'the very first row');
  assert.match(section, /<span class="cp-row-secondary">Only you see this<\/span>/);
  const at = sheetOrder.map((id) => section.indexOf(`id="${id}"`));
  assert.ok(at.every((i) => i > 0), 'every sheet node shipped');
  assert.deepEqual(at, [...at].sort((a, b) => a - b), 'in order');
  // Non-modal: it traps no focus and leaves the profile live, so it must not tell assistive technology the rest is hidden.
  assert.match(section, /id="nickname-sheet" class="cp-sheet" role="dialog" aria-labelledby="nickname-title"/);
  assert.doesNotMatch(section, /id="nickname-sheet"[^>]*aria-modal/, 'no aria-modal on a sheet that traps no focus');
  assert.match(css, /\.cp-sheet \.cp-action, \.cp-sheet \.cp-block \{ background: var\(--color-bg\); \}/, 'sheet buttons are a distinct fill');
  assert.match(css, /\.cp-sheet \.cp-sheet-save:disabled \{ background: var\(--color-bg\);/, 'a disabled Save keeps a visible shape');
  assert.match(section, />Save nickname</); assert.match(section, />Cancel</); assert.match(section, />Remove nickname</);
  assert.match(css, /\.cp-label \{[^}]*text-transform: uppercase/, 'the NICKNAME label');
  assert.match(css, /\.cp-field:focus-within \{ border-color: var\(--cp-field-focus\); \}/, 'the accent border while focused');
  assert.match(css, /--cp-field-focus: var\(--color-accent\);/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, 'colours only from tokens.css');
  assert.doesNotMatch(script, /#[0-9a-f]{3,8}\b|\b\d+px\b|style\./i, 'no product value in the script');
  assert.doesNotMatch(script, /console\./, 'nothing logs');
});
