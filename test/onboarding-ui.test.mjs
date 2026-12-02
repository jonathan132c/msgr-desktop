// MSGR-12.13-DESKTOP AC1-AC5: launch routing and the onboarding steps as a DRIVEN UI flow through the production renderer
// scripts (sync.js, ui.js, onboarding.js verbatim; fixtures/onboarding/onboarding-ui.mjs) over the production dispatcher,
// sync and onboarding boundaries and services, on a real encrypted store whose initial state the phone (real libsignal,
// fixtures/sync/phone.mjs) sent over the production initial-sync path (fixtures/sync/harness.mjs). The account state is
// stubbed by WHAT the phone sends (the retained MSGR-7.4-IOS vector with or without its optional settings.username), the
// server's username availability by the injected client (usernameStub: available / taken). A relaunch is the harness's
// store close + reopen with fresh services and a fresh window. Visibility is measured (element and ancestors not hidden,
// and the view ui.js routes to); the whole flow is logged, so "never shown" covers every intermediate state. The SAME flow
// against the real Electron app (production window, preload and dispatcher, trusted input, a relaunched second process for
// AC5) is test/probe/onboarding.mjs in `npm run probe`, gated here by probe-evidence.test.mjs; the window's layout of the
// same markup is measured by `npm run layout` (workspace-layout.test.mjs gates it).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createOnboarding, onboardingFormat, onboardingNamespace, onboardingRecordId } from '../dist/main/onboarding.js';
import { indexHtml, loadOnboardingUi, usernameStub } from './fixtures/onboarding/onboarding-ui.mjs';
import { syncHarness } from './fixtures/sync/harness.mjs';
import { chunkSnapshot, vector } from './fixtures/sync/phone.mjs';

const T = 1800000900000;
const snapshotBytes = ({ username }) => {
  const doc = JSON.parse(vector.snapshot);
  if (!username) delete doc.settings.username;
  return Buffer.from(JSON.stringify(doc), 'utf8');
};
/** A linked computer whose initial-sync request went out; `applied` delivers the phone's snapshot first. */
async function linkedComputer({ applied = null } = {}) {
  const h = await syncHarness();
  try {
    await h.sync.start(); await h.settled('snapshot request sent'); await h.phoneReads();
    if (applied) await deliverSnapshot(h, applied);
  } catch (error) { await h.cleanup(); throw error; }
  return h;
}
async function deliverSnapshot(h, opts) {
  await h.deliver(await h.frames(chunkSnapshot(snapshotBytes(opts))));
  assert.equal(h.sync.status().state, 'applied', 'the phone\'s snapshot applied through the production sync path');
}
const services = (h, client) => createOnboarding({ store: () => h.store(), linked: () => true, usernames: () => client, now: () => T });
const window = async (h, client = usernameStub()) => {
  const onboarding = services(h, client);
  const ui = await loadOnboardingUi({ sync: () => h.sync, onboarding: () => onboarding });
  return { ui, onboarding, client };
};
/** Poll rounds (fire the due polls, wait until the bridge answered and the scripts handled it) until `ready` holds. */
const settle = (ui, ready, name) => ui.settle(ready, name);
const textOf = (node) => (node.children.length ? node.children.map(textOf).join('') : node.textContent);
const buttons = (node) => (node.tagName === 'button' ? [node] : []).concat(...node.children.map(buttons));
/** Requests this computer made over the harness's network edge besides the initial sync's own. */
const otherRequests = (h) => h.requests.filter((r) => !r.path.startsWith('/v1/keys/') && !r.path.startsWith('/v1/messages/'));

test('AC1: a linked account with no username gets the username entry as the FIRST screen; before the phone\'s state applies the link screen stays', async () => {
  const h = await linkedComputer();
  try {
    const { ui } = await window(h);
    await settle(ui, () => ui.by('sync').hidden === false && ui.by('onboarding').dataset.state === 'undecided', 'linked, waiting for the phone');
    assert.equal(ui.body.dataset.view, 'link', 'undecided: neither the workspace nor onboarding flashes before the account state is known');
    assert.equal(ui.shown('onboarding'), false);
    await deliverSnapshot(h, { username: false });
    await settle(ui, () => ui.body.dataset.view === 'onboarding', 'onboarding view');
    assert.equal(ui.shown('onboarding'), true, '#onboarding is measured visible');
    assert.equal(ui.shown('onboarding-username'), true, 'the username step shows');
    assert.deepEqual(['onboarding-profile', 'onboarding-contacts'].map(ui.shown), [false, false], 'and only it');
    assert.equal(ui.by('onboarding-username-title').textContent, 'Pick a username');
    assert.equal(ui.focused(), ui.by('onboarding-name'), 'focus is in the username field');
    assert.equal(ui.log.findIndex((s) => s.view === 'workspace'), -1, 'the workspace never showed first');
    // The rail cannot leave onboarding (its controls are not rendered here, and a click is refused anyway).
    ui.click('rail-chats'); ui.click('rail-settings');
    assert.equal(ui.body.dataset.view, 'onboarding');
  } finally { await h.cleanup(); }
});

test('AC1: the view rules: only #onboarding renders in the onboarding view (no rail, workspace or link screen)', async () => {
  const css = await readFile(new URL('../src/renderer/onboarding.css', import.meta.url), 'utf8');
  const ws = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  assert.match(css, /body\[data-view="onboarding"\] main\.link-page \{ display: none; \}/);
  assert.match(ws, /\.rail, \.workspace \{ display: none; \}/, 'the rail and the workspace render only in their own views');
  assert.doesNotMatch(ws, /data-view="onboarding"/);
});

test('AC2: a linked account whose username is set lands on the main screen and onboarding is NEVER shown', async () => {
  const h = await linkedComputer({ applied: { username: true } });
  try {
    const { ui, client } = await window(h);
    await settle(ui, () => ui.body.dataset.view === 'workspace', 'workspace view');
    assert.equal(ui.by('onboarding').dataset.state, 'done');
    assert.equal(ui.log.some((s) => s.onboarding || s.view === 'onboarding'), false, 'at no point of the flow');
    assert.equal(ui.shown('onboarding'), false);
    assert.deepEqual(client.calls, [], 'no username request');
    ui.tick();
    assert.deepEqual(ui.calls.filter((c) => c.channel === 'onboarding.status').length, 1, 'done: the status poll stopped');
  } finally { await h.cleanup(); }
});

test('AC2: the phone\'s username arriving while the window waits still goes straight to the main screen', async () => {
  const h = await linkedComputer();
  try {
    const { ui } = await window(h);
    await settle(ui, () => ui.by('onboarding').dataset.state === 'undecided' && !ui.by('sync').hidden, 'undecided');
    await deliverSnapshot(h, { username: true });
    await settle(ui, () => ui.body.dataset.view === 'workspace', 'workspace view');
    assert.equal(ui.log.some((s) => s.onboarding || s.view === 'onboarding'), false);
  } finally { await h.cleanup(); }
});

test('AC3: Continue is disabled while the field is empty or the server reports the name taken, enabled once available; no Skip on the username step', async () => {
  const h = await linkedComputer({ applied: { username: false } });
  try {
    const { ui, client } = await window(h, usernameStub({ taken: ['rowan'] }));
    await settle(ui, () => ui.body.dataset.view === 'onboarding', 'onboarding view');
    const next = ui.by('onboarding-next');
    assert.equal(next.disabled, true, 'empty field');
    ui.type('rowan');
    assert.equal(next.disabled, true, 'while being checked');
    ui.tick();
    await ui.until(() => ui.by('onboarding-field').dataset.state === 'unavailable', 'taken answer');
    assert.equal(next.disabled, true, 'the server reports rowan unavailable');
    assert.match(ui.by('onboarding-help').textContent, /taken/);
    ui.type('mara');
    assert.equal(next.disabled, true);
    ui.tick();
    await ui.until(() => next.disabled === false, 'available answer');
    assert.equal(next.textContent, 'Continue as mara.42'); assert.equal(ui.by('onboarding-disc').textContent, '.42');
    ui.type('');
    assert.equal(next.disabled, true, 'emptied again');
    ui.type('1x');
    ui.tick();
    await ui.until(() => ui.by('onboarding-field').dataset.state === 'invalid', 'invalid answer');
    assert.equal(next.disabled, true);
    assert.deepEqual(client.calls, [{ op: 'reserve', nickname: 'rowan' }, { op: 'reserve', nickname: 'mara' }], 'an invalid name is never sent to the server');
    assert.deepEqual(buttons(ui.by('onboarding-username')).map((b) => b.id), ['onboarding-next'], 'the username step has no Skip');
    const html = await indexHtml();
    const step = html.slice(html.indexOf('<div id="onboarding-username"'), html.indexOf('<div id="onboarding-profile"'));
    assert.doesNotMatch(step, />Skip</, 'nor does its shipped markup');
    assert.match(step, /<button id="onboarding-next" class="onboarding-primary" type="button" disabled>Continue<\/button>/, 'disabled in the markup itself');
  } finally { await h.cleanup(); }
});

test('AC3: a late answer for an older text never enables Continue; an unreachable server keeps it disabled', async () => {
  const h = await linkedComputer({ applied: { username: false } });
  try {
    const stub = usernameStub();
    const { ui } = await window(h, stub);
    await settle(ui, () => ui.body.dataset.view === 'onboarding', 'onboarding view');
    const next = ui.by('onboarding-next');
    stub.hold = true;
    ui.type('alpha'); ui.tick();
    await stub.waitParked(1, 'alpha check reached the server edge');
    ui.type('al'); ui.tick();
    await ui.until(() => ui.by('onboarding-field').dataset.state === 'invalid', 'the newer text answered');
    stub.parked[0].release();
    await ui.idle('the stale answer arrived and was handled');
    assert.equal(next.disabled, true, 'the stale "alpha is available" answer was dropped');
    assert.equal(ui.by('onboarding-field').dataset.state, 'invalid');
    stub.hold = false;
    const offline = await linkedComputer({ applied: { username: false } });
    try {
      const w = await window(offline, usernameStub({ offline: true }));
      await settle(w.ui, () => w.ui.body.dataset.view === 'onboarding', 'onboarding view');
      w.ui.type('rowan'); w.ui.tick();
      await w.ui.until(() => w.ui.by('onboarding-field').dataset.state === 'offline', 'offline answer');
      assert.equal(w.ui.by('onboarding-next').disabled, true);
    } finally { await offline.cleanup(); }
  } finally { await h.cleanup(); }
});

test('AC4: profile setup and find contacts each show ONE Skip; skipping both lands on the main screen with only the username set', async () => {
  const h = await linkedComputer({ applied: { username: false } });
  try {
    const { ui, client } = await window(h);
    await settle(ui, () => ui.body.dataset.view === 'onboarding', 'onboarding view');
    ui.type('rowan'); ui.tick();
    await ui.until(() => ui.by('onboarding-next').disabled === false, 'available');
    ui.click('onboarding-next');
    await ui.until(() => ui.shown('onboarding-profile'), 'profile step');
    assert.equal(ui.shown('onboarding-username'), false);
    // MSGR-15.1-DESKTOP: the step also holds the editor's photo button and Continue (profile-edit.js, not loaded here); still ONE Skip.
    assert.deepEqual(buttons(ui.by('onboarding-profile')).map((b) => b.id), ['onboarding-profile-skip', 'ob-profile-photo', 'ob-profile-save']);
    assert.deepEqual(buttons(ui.by('onboarding-profile')).map(textOf).filter((t) => t === 'Skip'), ['Skip']);
    ui.click('onboarding-profile-skip');
    await ui.until(() => ui.shown('onboarding-contacts'), 'find contacts step');
    assert.deepEqual(buttons(ui.by('onboarding-contacts')).map(textOf), ['Skip']);
    assert.match(textOf(ui.by('onboarding-contacts')), /never reads an address book/);
    ui.click('onboarding-contacts-skip');
    await ui.until(() => ui.body.dataset.view === 'workspace', 'main screen');
    assert.equal(ui.shown('onboarding'), false);
    assert.deepEqual(h.store().get(onboardingNamespace, onboardingRecordId), { format: onboardingFormat, username: 'rowan.42', claimedAt: T, completedAt: T },
      'only the username (and when): no profile field was written');
    assert.deepEqual(client.calls.map((c) => c.op), ['reserve', 'confirm'], 'one reservation and its confirm; nothing else asked');
    assert.deepEqual(otherRequests(h), [], 'no profile write, address-book upload or other request left this computer');
    const used = new Set(ui.calls.map((c) => c.channel));
    for (const c of ['onboarding.status', 'onboarding.username', 'onboarding.claim', 'onboarding.complete']) assert.ok(used.has(c), `${c} was used`);
    assert.deepEqual([...used].filter((c) => !c.startsWith('onboarding.') && c !== 'sync.status' && c !== 'sync.conversations'), [], 'and nothing else but the Conversations region\'s reads');
  } finally { await h.cleanup(); }
});

test('AC5: after onboarding completes, quitting and relaunching goes straight to the main screen; quitting mid-way resumes after the username', async () => {
  let h = await linkedComputer({ applied: { username: false } });
  try {
    const first = await window(h);
    await settle(first.ui, () => first.ui.body.dataset.view === 'onboarding', 'onboarding view');
    first.ui.type('rowan'); first.ui.tick();
    await first.ui.until(() => first.ui.by('onboarding-next').disabled === false, 'available');
    first.ui.click('onboarding-next');
    await first.ui.until(() => first.ui.shown('onboarding-profile'), 'profile step');
    await first.onboarding.settled();
    // Quit with the username claimed but onboarding unfinished: the relaunch resumes at profile setup, never the username.
    h = await h.restart();
    const middle = await window(h);
    await settle(middle.ui, () => middle.ui.body.dataset.view === 'onboarding', 'onboarding view after relaunch');
    assert.equal(middle.ui.shown('onboarding-profile'), true); assert.equal(middle.ui.shown('onboarding-username'), false);
    middle.ui.click('onboarding-profile-skip');
    await middle.ui.until(() => middle.ui.shown('onboarding-contacts'), 'contacts step');
    middle.ui.click('onboarding-contacts-skip');
    await middle.ui.until(() => middle.ui.body.dataset.view === 'workspace', 'main screen');
    await middle.onboarding.settled();
    // Quit and relaunch after completion; the synced settings still carry no username, so the record alone decides.
    h = await h.restart();
    assert.equal(h.sync.status().state, 'applied');
    const last = await window(h);
    await settle(last.ui, () => last.ui.body.dataset.view === 'workspace', 'main screen after relaunch');
    assert.equal(last.ui.log.some((s) => s.onboarding || s.view === 'onboarding'), false, 'onboarding never showed on the relaunch');
    assert.deepEqual(last.client.calls, []);
  } finally { await h.cleanup(); }
});

// MSGR-11.95-DESKTOP: the three review nits from MSGR-12.13-DESKTOP. Each nit's test was red on the pre-fix renderer
// (the kept-reservation test excepted: it pins existing behavior the retry must not break).
const usernameCalls = (ui) => ui.calls.filter((c) => c.channel === 'onboarding.username').length;
const reserves = (stub) => stub.calls.filter((c) => c.op === 'reserve').length;
/** One poll round: wait until the next poll is armed (the signal), fire it, then wait until it and what it started answered. */
const pollRound = async (ui, name) => {
  await ui.until(() => ui.scheduled() > 0, `${name}: next poll armed`);
  ui.tick();
  await ui.idle(`${name}: poll answered`);
};
/** The username step showing `rowan` answered offline (the server unreachable), the stub left offline. */
async function offlineCheck(h, stub) {
  const w = await window(h, stub);
  await settle(w.ui, () => w.ui.body.dataset.view === 'onboarding', 'onboarding view');
  w.ui.type('rowan'); w.ui.tick();
  await w.ui.until(() => w.ui.by('onboarding-field').dataset.state === 'offline', 'offline answer');
  await w.ui.idle('offline answer handled');
  return w;
}

test('MSGR-11.95 nit 1: the username field shows a visible keyboard focus indicator (a token-coloured outline on the field)', async () => {
  const css = await readFile(new URL('../src/renderer/onboarding.css', import.meta.url), 'utf8');
  const rule = css.match(/\.onboarding-field:focus-within \{([^}]*)\}/);
  assert.ok(rule, 'a .onboarding-field:focus-within rule exists (the input itself keeps outline: 0)');
  assert.match(rule[1], /outline: var\(--ob-focus\) solid var\(--color-accent\);/, 'a visible outline in the accent token, its width a named reference value');
  assert.match(css, /--ob-focus: [1-9]\d*px;/, 'the width is non-zero');
  assert.ok(css.indexOf('.onboarding-field:focus-within') > css.indexOf('.onboarding-field[data-state="unavailable"]'),
    'declared after the data-state border rules, so it shows whatever the field\'s state');
});

test('MSGR-11.95 nit 3: each step\'s position is announced once (the progress graphic is aria-hidden; the visible kicker remains)', async () => {
  const html = await indexHtml();
  for (const n of [1, 2, 3]) {
    const groups = html.match(new RegExp(`<div class="onboarding-progress"[^>]*Step ${n} of 3[^>]*>`, 'g')) ?? [];
    assert.equal(groups.length, 1, `step ${n}: one progress group`);
    assert.match(groups[0], /aria-hidden="true"/, `step ${n}: the progress group is hidden from screen readers`);
    assert.equal(html.split(`<span class="onboarding-kicker">Step ${n} of 3</span>`).length - 1, 1, `step ${n}: the kicker still says it once`);
  }
});

test('MSGR-11.95 nit 2: an offline username check is retried by the status poll without editing the field', async () => {
  const h = await linkedComputer({ applied: { username: false } });
  try {
    const stub = usernameStub({ offline: true });
    const { ui } = await offlineCheck(h, stub);
    const next = ui.by('onboarding-next');
    assert.equal(next.disabled, true);
    stub.offline = false;
    await settle(ui, () => next.disabled === false, 'the server back: the poll retried the unchanged text');
    assert.equal(ui.by('onboarding-field').dataset.state, 'available');
    assert.equal(next.textContent, 'Continue as rowan.42');
    assert.equal(ui.by('onboarding-name').value, 'rowan', 'the field was never edited');
    ui.click('onboarding-next');
    await ui.until(() => ui.shown('onboarding-profile'), 'profile step');
    const before = reserves(stub);
    await pollRound(ui, 'after the username step');
    assert.equal(reserves(stub), before, 'no check once the username step is left');
  } finally { await h.cleanup(); }
});

test('MSGR-11.95 nit 2: the retry rides the poll: one check per poll while offline, never two in flight', async () => {
  const h = await linkedComputer({ applied: { username: false } });
  try {
    const stub = usernameStub({ offline: true });
    const { ui } = await offlineCheck(h, stub);
    for (let i = 0; i < 3; i++) {
      const before = usernameCalls(ui);
      await pollRound(ui, `offline poll ${i}`);
      assert.equal(usernameCalls(ui) - before, 1, `poll ${i}: exactly one retry`);
      assert.equal(ui.by('onboarding-field').dataset.state, 'offline');
    }
    stub.hold = true;
    const before = usernameCalls(ui);
    await ui.until(() => ui.scheduled() > 0, 'next poll armed'); ui.tick();
    await stub.waitParked(1, 'the retry reached the server edge and is held');
    await ui.until(() => ui.scheduled() > 0, 'the following poll armed'); ui.tick();
    await ui.until(() => ui.scheduled() > 0, 'that poll answered (the one after it armed)');
    assert.equal(usernameCalls(ui) - before, 1, 'a poll while a check is in flight starts no second one');
    stub.hold = false; stub.parked[0].release();
    await ui.idle('the held retry answered');
    await pollRound(ui, 'after the held retry');
    assert.equal(usernameCalls(ui) - before, 2, 'retries resume once it answered');
  } finally { await h.cleanup(); }
});

test('MSGR-11.95 nit 2: a reservation the claim could not confirm is kept and never re-checked; Continue claims it again', async () => {
  const h = await linkedComputer({ applied: { username: false } });
  try {
    const stub = usernameStub();
    const { ui } = await window(h, stub);
    await settle(ui, () => ui.body.dataset.view === 'onboarding', 'onboarding view');
    const next = ui.by('onboarding-next');
    ui.type('rowan'); ui.tick();
    await ui.until(() => next.disabled === false, 'available');
    stub.confirmAnswer = 'offline';
    ui.click('onboarding-next');
    await ui.until(() => ui.by('onboarding-field').dataset.state === 'offline' && next.disabled === false, 'claim unreachable');
    for (let i = 0; i < 3; i++) await pollRound(ui, `kept reservation poll ${i}`);
    assert.equal(reserves(stub), 1, 'no new reservation replaced the kept one');
    assert.equal(next.disabled, false); assert.equal(next.textContent, 'Continue as rowan.42');
    stub.confirmAnswer = 'confirmed';
    ui.click('onboarding-next');
    await ui.until(() => ui.shown('onboarding-profile'), 'the same reservation claimed');
    assert.deepEqual(stub.calls.filter((c) => c.op === 'confirm').map((c) => c.token), ['token-1', 'token-1']);
  } finally { await h.cleanup(); }
});

test('MSGR-11.95 nit 2: an answer for an older text is still dropped when it comes from a retry', async () => {
  const h = await linkedComputer({ applied: { username: false } });
  try {
    const stub = usernameStub({ offline: true });
    const { ui } = await offlineCheck(h, stub);
    const next = ui.by('onboarding-next');
    stub.offline = false; stub.hold = true;
    await ui.until(() => ui.scheduled() > 0, 'next poll armed'); ui.tick();
    await stub.waitParked(1, 'the retry of rowan is held at the server edge');
    stub.hold = false;
    ui.type('mara'); ui.tick();
    await ui.until(() => next.disabled === false, 'mara available');
    stub.parked[0].release();
    await ui.idle('the retry\'s rowan answer arrived and was handled');
    assert.equal(next.textContent, 'Continue as mara.42', 'the retry\'s answer for the older text was dropped');
    assert.equal(ui.by('onboarding-field').dataset.state, 'available');
  } finally { await h.cleanup(); }
});
