// MSGR-14.27-DESKTOP through the production UI: the link preview made AUTOMATICALLY while composing. The verbatim renderer
// scripts (fixtures/link-preview/preview-ui.mjs: compose.js + preview.js over the production dispatcher, messages-boundary.ts
// drafts over the encrypted mailbox, link-preview-boundary.ts with its saved-draft check and 1000 ms throttle on a controlled
// clock, createLinkPreviews over a controlled page seam). The idle trigger is the renderer's own setTimeout, which this
// harness controls: expire() fires exactly that one armed timer (no other timer runs), so timer-expiry generation and the
// explicit stops (chat switch, send, Escape, edit mode) are separate tests. "Outbound preview request" is the page fetch,
// which only the main process makes: the fetchPage seam (`pages`) is the network producer every zero-fetch claim counts.
// Waits are named, bounded signals (the page fetch entering, #composer-preview data-state / data-answers, #composer data-sends).
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MARA, PRIYA, URL1, previewUi } from './fixtures/link-preview/preview-ui.mjs';

const URL2 = 'https://other.example/b';
/** preview.js autoIdleMs: the one renderer timer of that length (the composer's draft debounce is 400 ms, polls 1000 ms). */
const autoMs = 1200;
const armed = (u) => u.view.timers.filter((t) => t.ms === autoMs);
/** The idle timer expires: exactly one is armed, and only it runs. */
function expire(u, name) {
  const t = armed(u);
  assert.equal(t.length, 1, `${name}: exactly one automatic timer is armed`);
  u.view.timers.splice(u.view.timers.indexOf(t[0]), 1); t[0].fn();
}
/** Typing on at the end of the draft: one input event per keystroke, as the field sends them. */
const typeOn = (u, text) => { for (const c of text) { u.field.value += c; u.field.dispatch('input'); } };
const typeEach = (u, text) => { u.field.value = ''; typeOn(u, text); };
const note = (u) => u.view.by('composer-note');

test('MSGR-14.27 R1 typing a message with an https link shows its card automatically once typing pauses, with no Generate press', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    typeEach(u, `see ${URL1}`);
    assert.equal(armed(u).length, 1, 'every keystroke re-armed ONE idle timer instead of asking per keystroke');
    assert.deepEqual([u.asks('drafts.set').filter((p) => p.text.includes('https')).length, u.asks('preview.generate').length, u.pages.length], [0, 0, 0],
      'nothing is saved for, asked or fetched before the pause');
    expire(u, 'pause after typing');
    await u.page(0, 'the automatic preview entered the main-process page fetch');
    assert.deepEqual(u.asks('preview.generate'), [{ ref: u.refOf(MARA), text: `see ${URL1}` }], 'through the existing preview.generate boundary');
    assert.equal(u.asks('drafts.set').at(-1).text, `see ${URL1}`, 'the saved draft the boundary checks is the same snapshot');
    assert.equal(u.messages.draft(u.refOf(MARA)), `see ${URL1}`);
    assert.equal(u.pages[0].url, URL1);
    assert.equal(u.shows().state, 'loading');
    assert.notEqual(u.view.focused(), u.view.by('composer-preview-remove'), 'the automatic trigger never takes focus from the field');
    assert.notEqual(note(u).textContent, 'Generating link preview…', 'making it is not announced');
    u.pages[0].resolve(Buffer.from('<title>x</title>'));
    await u.view.until(() => u.chip.dataset.state === 'ready', 'the automatic card is shown');
    assert.deepEqual(u.shows(), { state: 'ready', hidden: false, title: 'Made title', text: 'Made description', generate: false, remove: true });
    assert.equal(note(u).textContent, 'Link preview added: Made title. It will be sent with your message.');
    assert.equal(armed(u).length, 0);
  } finally { await u.cleanup(); }
});

test('MSGR-14.27 R2 pasting a message (one input event) makes the card for its FIRST valid https link', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    const text = `two https://127.1/x then ${URL1} and ${URL2}`;
    u.type(text);
    expire(u, 'pause after the paste');
    await u.page(0, 'the pasted link was fetched');
    assert.equal(u.pages[0].url, URL1, 'the first VALID https link (links.ts grammar), not a later one');
    assert.deepEqual(u.asks('preview.generate'), [{ ref: u.refOf(MARA), text }]);
    u.pages[0].resolve(Buffer.from('page'));
    await u.view.until(() => u.chip.dataset.state === 'ready', 'the pasted message\'s card is shown');
  } finally { await u.cleanup(); }
});

for (const enabled of [true, false]) test(`MSGR-14.27 R3 with the link preview setting ${enabled ? 'ON (control): one fetch' : 'OFF: no fetch, no card, no further asks'}`, async () => {
  const u = await previewUi({ enabled });
  try {
    await u.view.open(MARA);
    u.type(`see ${URL1}`);
    expire(u, 'pause after the paste');
    if (enabled) {
      await u.page(0, 'enabled: the page is fetched');
      u.pages[0].resolve(Buffer.from('page'));
      await u.view.until(() => u.chip.dataset.state === 'ready', 'enabled: the card is shown');
      assert.equal(u.pages.length, 1);
      return;
    }
    await u.view.until(() => u.chip.dataset.answers === '1', 'the main process answered off');
    assert.equal(u.pages.length, 0, 'zero outbound preview requests: the consent gate is checked before any fetch');
    assert.equal(u.shows().state, 'none', 'no card and no offer');
    assert.equal(note(u).textContent, '', 'an automatic ask says nothing');
    typeOn(u, ` more words ${URL2}`);
    assert.equal(armed(u).length, 0, 'the answered off is remembered: nothing is armed again');
    await u.view.idle();
    assert.deepEqual([u.asks('preview.generate').length, u.pages.length], [1, 0], 'no further asks and still no fetch');
  } finally { await u.cleanup(); }
});

test('MSGR-14.27 R4 a removed automatic card is not made again while the same first link stays; a different link is', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    u.type(`see ${URL1}`); expire(u, 'first pause');
    await u.page(0, 'first fetch'); u.pages[0].resolve(Buffer.from('page'));
    await u.view.until(() => u.chip.dataset.state === 'ready', 'automatic card shown');
    u.view.by('composer-preview-remove').click();
    assert.deepEqual(u.asks('preview.cancel'), [{ ref: u.refOf(MARA) }]);
    assert.deepEqual([u.shows().state, u.shows().generate], ['offer', true], 'removed; Generate preview stays offered');
    u.clock.now = 5000;
    typeOn(u, ' with more text after it');
    assert.equal(armed(u).length, 0, 'the same first link: not armed again');
    await u.view.idle();
    assert.deepEqual([u.asks('preview.generate').length, u.pages.length, u.shows().state], [1, 1, 'offer'], 'not regenerated, not fetched');
    u.type(`see ${URL2} instead`);
    expire(u, 'pause after the link changed');
    await u.page(1, 'a new first link is made automatically');
    assert.equal(u.pages[1].url, URL2);
  } finally { await u.cleanup(); }
});

test('MSGR-14.27 R4 an Escape-removed card stays removed until a send; the next draft with the same link gets its card again', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    u.type(`see ${URL1}`); expire(u, 'first pause');
    await u.page(0, 'first fetch'); u.pages[0].resolve(Buffer.from('page'));
    await u.view.until(() => u.chip.dataset.state === 'ready', 'automatic card shown');
    u.field.dispatch('keydown', { key: 'Escape' });
    assert.equal(u.shows().state, 'offer');
    typeOn(u, '!');
    assert.equal(armed(u).length, 0, 'removed by Escape: not armed for the same link');
    u.view.by('composer-send').click();
    await u.view.until(() => u.view.by('composer').dataset.sends === '1', 'the send was answered');
    u.clock.now = 5000;
    u.type(`again ${URL1}`);
    expire(u, 'pause in the next draft');
    await u.page(1, 'the next draft\'s same link is made again');
  } finally { await u.cleanup(); }
});

test('MSGR-14.27 R4 an explicit Generate preview overrides the removal', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    u.type(`see ${URL1}`); expire(u, 'first pause');
    await u.page(0, 'first fetch'); u.pages[0].resolve(Buffer.from('page'));
    await u.view.until(() => u.chip.dataset.state === 'ready', 'automatic card shown');
    u.view.by('composer-preview-remove').click();
    u.clock.now = 5000;
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await u.page(1, 'the trusted Generate makes it again');
  } finally { await u.cleanup(); }
});

test('MSGR-14.27 R5 a failed automatic preview is silent, never retried automatically for that link, and Generate stays offered', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    u.type(`see ${URL1}`); expire(u, 'first pause');
    await u.page(0, 'fetch started'); u.pages[0].reject(new Error('preview refused'));
    await u.view.until(() => u.chip.dataset.answers === '1', 'the automatic generate was answered');
    assert.equal(note(u).textContent, '', 'nothing is said for an automatic failure');
    assert.deepEqual([u.shows().state, u.shows().generate], ['offer', true]);
    u.clock.now = 5000;
    typeOn(u, ' and more');
    assert.equal(armed(u).length, 0, 'no automatic retry loop for the same link');
    await u.view.idle();
    assert.deepEqual([u.asks('preview.generate').length, u.pages.length], [1, 1]);
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await u.page(1, 'the explicit Generate still asks');
    u.pages[1].reject(new Error('preview refused'));
    await u.view.until(() => u.chip.dataset.answers === '2', 'the explicit generate was answered');
    assert.match(note(u).textContent, /Couldn't make a link preview/, 'an explicit failure is still said');
    u.clock.now = 10_000;
    // The explicit failure returned focus to Generate preview; typing the next link happens in the field (MSGR-11.181: an
    // expiry while Generate has focus makes nothing).
    u.field.focus();
    u.type(`see ${URL2}`);
    expire(u, 'a changed link may be tried automatically again');
    await u.page(2, 'the new link was fetched');
  } finally { await u.cleanup(); }
});

test('MSGR-14.27 R6 nothing is made automatically in edit mode or outside a direct chat (Note to Self)', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    u.view.by('composer').dataset.mode = 'edit';
    typeEach(u, `editing ${URL1}`);
    assert.equal(armed(u).length, 0, 'edit mode: not armed');
    u.view.by('composer').dataset.mode = 'compose';
    u.type(`draft ${URL1}`);
    u.view.by('composer').dataset.mode = 'edit';
    expire(u, 'armed in compose, expiring in edit mode');
    await u.view.idle();
    assert.deepEqual([u.asks('drafts.set').filter((p) => p.text.includes('https')), u.asks('preview.generate')], [[], []], 'edit text is never saved or asked');
    u.view.by('composer').dataset.mode = 'compose';
    await u.view.open('Note to Self');
    u.type(`note ${URL1}`);
    assert.equal(armed(u).length, 0, 'Note to Self: not armed');
    await u.view.idle();
    assert.deepEqual([u.asks('preview.generate').length, u.pages.length], [0, 0]);
  } finally { await u.cleanup(); }
});

for (const stop of ['chat switch', 'send', 'Escape']) test(`MSGR-14.27 R8 a ${stop} before the pause ends stops the armed timer: nothing is made`, async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    u.type(`see ${URL1}`);
    const [timer] = armed(u);
    assert.ok(timer, 'armed by the input');
    if (stop === 'chat switch') await u.view.open(PRIYA);
    else if (stop === 'send') {
      u.view.by('composer-send').click();
      await u.view.until(() => u.view.by('composer').dataset.sends === '1', 'the send was answered');
    } else u.field.dispatch('keydown', { key: 'Escape' });
    assert.equal(u.view.timers.includes(timer), false, `the ${stop} cleared the timer`);
    // A switch or a send also leaves nothing to make: even a late expiry re-checks (another chat, an emptied field).
    if (stop !== 'Escape') timer.fn();
    await u.view.idle();
    assert.deepEqual([u.asks('preview.generate').length, u.pages.length], [0, 0]);
    assert.notEqual(u.shows().state, 'loading');
  } finally { await u.cleanup(); }
});

// MSGR-11.181-DESKTOP nit 2: Tab fires no input event, so the timer armed by typing stays armed when the user tabs to Generate
// preview; its expiry must not start the automatic preview, which would disable and then hide the focused control.
test('MSGR-11.181 N1 an armed automatic timer expiring while Generate preview has keyboard focus makes nothing; Generate stays usable', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    u.type(`see ${URL1}`);
    assert.equal(armed(u).length, 1, 'the input armed the automatic timer');
    const generate = u.view.by('composer-preview-generate');
    generate.focus(); // Tab from the field: no input event, so nothing disarms the timer
    expire(u, 'pause while Generate preview has focus');
    // An automatic start would show loading at once (Generate disabled under the focus), before any bridge call.
    assert.deepEqual([u.shows().state, u.shows().generate, generate.disabled], ['offer', true, false], 'Generate preview stays offered and enabled');
    await u.view.idle();
    assert.equal(u.asks('preview.generate').length, 0, 'the expiry asked nothing while Generate preview had focus');
    assert.equal(u.pages.length, 0, 'zero outbound preview requests');
    assert.equal(u.view.focused(), generate, 'focus stays on Generate preview');
    // Positive control: back in the field, the next pause makes the card automatically.
    u.field.focus();
    typeOn(u, ' ok');
    expire(u, 'pause with focus back in the field');
    await u.page(0, 'the automatic preview still runs from the field');
    assert.equal(u.asks('preview.generate').length, 1);
    u.pages[0].resolve(Buffer.from('page'));
    await u.view.until(() => u.chip.dataset.state === 'ready', 'the automatic card is shown');
  } finally { await u.cleanup(); }
});

test('MSGR-14.27 R9 an automatic ask inside the boundary\'s 1000 ms throttle is answered failed, fetches nothing and stays silent', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    u.type(`see ${URL1}`);
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    assert.equal(armed(u).length, 0, 'the explicit Generate stopped the armed timer');
    await u.page(0, 'explicit fetch'); u.pages[0].resolve(Buffer.from('page'));
    await u.view.until(() => u.chip.dataset.state === 'ready', 'explicit card shown');
    u.type(`see ${URL2}`); // the first link changed: the card goes, and the new link is armed (the boundary clock has not moved)
    expire(u, 'pause inside the throttle interval');
    await u.view.until(() => u.chip.dataset.answers === '2', 'the throttled automatic generate was answered');
    assert.equal(u.pages.length, 1, 'the throttle held: no second fetch');
    assert.equal(u.shows().state, 'offer');
    assert.doesNotMatch(note(u).textContent, /Couldn't make/, 'silent');
    typeOn(u, ' ok');
    assert.equal(armed(u).length, 0, 'not retried automatically');
  } finally { await u.cleanup(); }
});
