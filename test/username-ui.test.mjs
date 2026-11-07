// MSGR-16.4-DESKTOP (production UI): Settings > Username driven through the VERBATIM shipped #username markup and username.js
// over the production dispatcher, boundary, service and clients (fixtures/username/username-ui.mjs over
// fixtures/username/state.mjs). Asserted: measured visibility, the field + read-only suffix, the QR painted from the same link
// the line shows, debounced checks with stale answers dropped, the phone's failure copy verbatim, Change / Copy / Reset only on
// a trusted activation (a script-made click sends NOTHING), each answer said once in the one polite live region.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadUsernameUi } from './fixtures/username/username-ui.mjs';
import { usernameFixture } from './fixtures/username/state.mjs';
import { usernameRelay } from './fixtures/username/relay.mjs';

/** Loads the page, then one poll round so the background mint landed and the link shows. */
async function page(t, opts) {
  const f = await usernameFixture(t, opts);
  const u = await loadUsernameUi(f.handlers);
  await u.idle('first status');
  await f.service.settled();
  u.tick(); await u.idle('second status');
  return { f, u };
}

test('the iOS failure copy is verbatim from msgr-ios UsernameModel.Failure.message (cross-checked against the sibling checkout when present)', async () => {
  // The fleet layout keeps msgr-ios beside this repo (subprojects/repos/); a lone checkout pins the transcribed strings only.
  const ios = await readFile(new URL('../../../msgr-ios/Sources/MsgrSettingsFeature/UsernameModel.swift', import.meta.url), 'utf8')
    .catch(() => readFile(new URL('../../msgr-ios/Sources/MsgrSettingsFeature/UsernameModel.swift', import.meta.url), 'utf8')).catch(() => null);
  const script = await readFile(new URL('../src/renderer/username.js', import.meta.url), 'utf8');
  const copy = ['Use 3 to 32 letters, numbers or _, not starting with a number.', "That name can't be used", 'No free number for that name, try another',
    'That reservation expired. Try again.', 'Could not reach the server. Try again.'];
  for (const text of copy) {
    assert.ok(script.includes(text.includes("'") ? `"${text}"` : `'${text}'`), `username.js says: ${text}`);
    if (ios !== null) assert.ok(ios.includes(`"${text}"`), `msgr-ios says: ${text}`);
  }
});

test('view: the section shows for an account with a username: the nickname, the read-only .NN, the link and its QR painted', async (t) => {
  const { f, u } = await page(t);
  try {
    assert.equal(u.visible(u.by('username')), true, 'measured: the section and its ancestors are shown');
    assert.equal(u.by('username').dataset.state, 'set');
    assert.deepEqual([u.by('username-input').value, u.by('username-suffix').textContent], ['phone', '.42']);
    const s = await f.service.status();
    assert.equal(u.by('username-link').textContent, s.link, 'the line shows the stored link');
    assert.equal(u.visible(u.by('username-qr')), true);
    assert.ok(u.by('username-qr').painted > 100, 'the QR modules were painted from the matrix');
    assert.deepEqual([u.by('username-copy').disabled, u.by('username-reset').disabled, u.by('username-change').disabled], [false, false, true]);
  } finally { await f.close(); }
});

test('the 3 s poll runs only while Settings is the view: one read at load elsewhere, then nothing until Settings opens', async (t) => {
  const f = await usernameFixture(t);
  try {
    const u = await loadUsernameUi(f.handlers, { view: 'workspace' });
    await u.idle('load read');
    assert.equal(u.used('username.status').length, 1, 'the load read (the section knows its state)');
    assert.equal(u.pending(), 0, 'no poll armed while the chats are the view');
    u.tick(); await u.idle('nothing due');
    assert.equal(u.used('username.status').length, 1, 'no further status call outside Settings');
    u.setView('settings'); await u.idle('entering Settings');
    assert.equal(u.used('username.status').length, 2, 'entering Settings reads at once');
    assert.equal(u.pending(), 1, 'and arms the poll');
    u.setView('workspace'); u.tick(); await u.idle('the armed poll ran once');
    assert.equal(u.pending(), 0, 'leaving Settings stops re-arming');
    u.tick(); await u.idle('nothing due');
    assert.equal(u.used('username.status').length, 3);
  } finally { await f.close(); }
});

test('no username: the section stays hidden (onboarding owns the claim)', async (t) => {
  const { f, u } = await page(t, { username: false });
  try {
    assert.deepEqual([u.by('username').dataset.state, u.visible(u.by('username'))], ['none', false]);
  } finally { await f.close(); }
});

test('hidden really hides: every username.css class rule that sets display on an element username.js hides has a [hidden] { display: none } rule', async () => {
  // The fixture's visible() reads only the DOM `hidden` property; an author `display` rule beats the UA's [hidden] default, so
  // the shipped CSS is checked here: #username (display: flex) must not render on the link screen or for status none/unavailable.
  const css = (await readFile(new URL('../src/renderer/username.css', import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(([, sel, body]) => ({ sels: sel.split(',').map((s) => s.trim()), body }));
  const display = (body) => /(?:^|;)\s*display\s*:\s*([^;]+)/.exec(body)?.[1]?.trim() ?? null;
  for (const id of ['username', 'username-note', 'username-qr']) {
    const classes = new RegExp(`id="${id}" class="([^"]+)"`).exec(html)?.[1]?.split(/\s+/) ?? [];
    assert.ok(classes.length > 0, `index.html carries #${id} with a class`);
    for (const cls of classes) {
      const shows = rules.some((r) => r.sels.includes(`.${cls}`) && display(r.body) !== null && display(r.body) !== 'none');
      if (!shows) continue;
      assert.ok(rules.some((r) => r.sels.includes(`.${cls}[hidden]`) && display(r.body) === 'none'), `username.css: .${cls}[hidden] { display: none } (#${id} is hidden by username.js)`);
    }
  }
});

test('AC1 driven change: typing drops the reservation, ONE debounced check shows the reserved .NN, a trusted Change changes it and says so once', async (t) => {
  const { f, u } = await page(t);
  try {
    u.type('ro'); u.type('row'); u.type('rowan');
    assert.equal(u.by('username-suffix').textContent, '', 'editing clears the suffix at once');
    assert.equal(u.used('username.check').length, 0, 'nothing before the pause');
    u.tick(); await u.idle('check answered');
    assert.deepEqual(u.used('username.check').map((c) => c.payload.nickname), ['rowan'], 'one check, for the text after the pause');
    assert.deepEqual([u.by('username-suffix').textContent, u.by('username-change').disabled, u.by('username-input').dataset.check], ['.42', false, 'available']);
    u.click('username-change'); await u.idle('change answered');
    assert.deepEqual(u.used('username.change').map((c) => c.payload), [{ username: 'rowan.42' }]);
    assert.equal(u.announced.at(-1), 'Your username is now rowan.42');
    assert.equal(u.announced.filter((a) => a === 'Your username is now rowan.42').length, 1, 'said once');
    await f.service.settled(); u.tick(); await u.idle('status after the change');
    assert.deepEqual([u.by('username-input').value, u.by('username-suffix').textContent], ['rowan', '.42']);
    assert.equal(u.by('username-link').textContent, (await f.service.status()).link, 'the re-minted link shows');
  } finally { await f.close(); }
});

test('AC1 refusals say the phone\'s copy: invalid (no request), no free number, not allowed, offline; an edit after a check drops it', async (t) => {
  const { f, u } = await page(t, { relay: usernameRelay({ taken: ['busy'], reserved: ['admin'] }) });
  try {
    const say = async (text) => { u.type(text); u.tick(); await u.idle(text); return [u.by('username-note').textContent, u.by('username-note').hidden, u.by('username-change').disabled]; };
    assert.deepEqual(await say('1abc'), ['Use 3 to 32 letters, numbers or _, not starting with a number.', false, true]);
    assert.deepEqual(await say('busy'), ['No free number for that name, try another', false, true]);
    assert.deepEqual(await say('admin'), ["That name can't be used", false, true]);
    f.relay.down = true;
    assert.deepEqual(await say('rowan'), ['Could not reach the server. Try again.', false, true]);
    assert.equal(f.relay.requests.some((r) => r.body?.includes('1abc')), false, 'an invalid name never left the device');
    f.relay.down = false;
    await say('mara');
    assert.equal(u.by('username-change').disabled, false);
    u.type('mar');
    assert.equal(u.by('username-change').disabled, true, 'editing dropped the reservation: Change is off before any answer');
  } finally { await f.close(); }
});

test('a stale check answer is dropped: the field changed while it was out', async (t) => {
  const { f, u } = await page(t);
  try {
    u.type('rowan'); u.tick();
    u.type('rowa');
    await u.idle('the stale answer arrived');
    assert.deepEqual([u.by('username-suffix').textContent, u.by('username-change').disabled], ['', true], 'the answer for "rowan" is not shown for "rowa"');
  } finally { await f.close(); }
});

test('AC2 Copy and Reset act only on a TRUSTED click: a script-made click sends nothing; each answer is said once', async (t) => {
  const { f, u } = await page(t);
  try {
    const before = u.calls.length;
    u.click('username-copy', { untrusted: true }); u.click('username-reset', { untrusted: true }); u.click('username-change', { untrusted: true });
    await u.idle('untrusted clicks');
    assert.equal(u.calls.length, before, 'nothing invoked');
    assert.equal(f.clipboard.writes.length, 0);
    const old = u.by('username-link').textContent;
    u.click('username-copy'); await u.idle('copied');
    assert.deepEqual([f.clipboard.writes, u.announced.at(-1)], [[old], 'Link copied']);
    u.click('username-reset'); await u.idle('reset');
    assert.equal(u.announced.at(-1), 'Your link and QR code were reset. The old link no longer works.');
    assert.notEqual(u.by('username-link').textContent, old, 'the new link shows');
    assert.equal(u.by('username-link').textContent, (await f.service.status()).link);
  } finally { await f.close(); }
});
