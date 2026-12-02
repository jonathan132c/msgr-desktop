// MSGR-12.13-DESKTOP AC1-AC5 as a DRIVEN UI flow against the REAL Electron app (`npm run probe`, called by launcher.mjs).
// PRODUCTION parts: the production main process and its window (dist/main/main.js: sandbox, preload, request filter), the
// production preload bridge, every shipped renderer script and stylesheet of index.html (onboarding.js, ui.js and sync.js
// among them), the production dispatcher (serveCapabilities -> dispatchCapability), the production sync and onboarding
// boundaries and services, the real encrypted device store opened through the REAL OS secret store (safeStorage), linked by
// the production link flow and filled by the production initial sync (fixtures/sync/harness.mjs: the phone is real
// libsignal). STUBBED: the account state, by what the phone sends (the retained MSGR-7.4-IOS vector with or without its
// optional settings.username), and the server's username availability (fixtures/onboarding/onboarding-ui.mjs usernameStub:
// taken / available). Input is trusted OS-level input into the real window and visibility is measured in the rendered page
// (onboarding-window.mjs). AC5's relaunch is a SECOND Electron process (onboarding-relaunch.mjs: a fresh production main
// process and window) over the same store directory, reopened from disk through the OS secret store after this process
// closed it; the parent waits on the child's own exit. Every wait is bounded and named on the effect's own signal.
import { safeStorage } from 'electron';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { linkFlow, serveCapabilities, updater } from '../../dist/main/main.js';
import { openDeviceStore } from '../../dist/main/device-store.js';
import { linkBoundary } from '../../dist/main/link-boundary.js';
import { nativeBoundary } from '../../dist/main/native-boundary.js';
import { createOnboarding, onboardingFormat, onboardingNamespace, onboardingRecordId } from '../../dist/main/onboarding.js';
import { onboardingBoundary } from '../../dist/main/onboarding-boundary.js';
import { electronSecretStore } from '../../dist/main/secret-store.js';
import { syncBoundary } from '../../dist/main/sync-boundary.js';
import { updateBoundary } from '../../dist/main/update-boundary.js';
import { usernameStub } from '../fixtures/onboarding/onboarding-ui.mjs';
import { linkHarness, phoneEnvelope } from '../fixtures/provisioning/flow.mjs';
import { syncHarness } from '../fixtures/sync/harness.mjs';
import { chunkSnapshot, vector } from '../fixtures/sync/phone.mjs';
import { observedOnboarding, windowDriver } from './onboarding-window.mjs';

const T = 1800000900000;
const snapshotBytes = ({ username }) => {
  const doc = JSON.parse(vector.snapshot);
  if (!username) delete doc.settings.username;
  return Buffer.from(JSON.stringify(doc), 'utf8');
};

/** A store the production link flow linked, opened through the REAL OS secret store, so another process can reopen it. */
async function osLinkedDevice() {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-probe-onboarding-'));
  const secret = electronSecretStore(safeStorage);
  const opened = await openDeviceStore(dir, secret);
  if (!opened.ok) throw new Error(`onboarding store did not open: ${opened.reason}`);
  const s = { dir, store: opened.store, reopen: () => openDeviceStore(dir, secret),
    cleanup: async () => { opened.store.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); } };
  try {
    const h = linkHarness({ store: s.store });
    const shown = await h.flow.newCode();
    const phone = phoneEnvelope(shown);
    h.channels[0].deliver(phone.frame);
    await h.flow.settled();
    const ctx = h.flow.context();
    if (ctx.state !== 'ready-for-initial-sync') throw new Error('onboarding fixture did not link');
    return { s, flow: h.flow, ctx, phone };
  } catch (error) { await s.cleanup(); throw error; }
}
/** A linked computer whose initial-sync request went out; `applied` delivers the phone's snapshot first. */
async function linkedComputer(applied = null) {
  const h = await syncHarness({ device: await osLinkedDevice() });
  try {
    await h.sync.start(); await h.settled('onboarding: snapshot request sent'); await h.phoneReads();
    if (applied) await deliverSnapshot(h, applied);
  } catch (error) { await h.cleanup(); throw error; }
  return h;
}
async function deliverSnapshot(h, opts) {
  await h.deliver(await h.frames(chunkSnapshot(snapshotBytes(opts))));
  if (h.sync.status().state !== 'applied') throw new Error('the phone\'s snapshot did not apply');
}
const otherRequests = (h) => h.requests.filter((r) => !r.path.startsWith('/v1/keys/') && !r.path.startsWith('/v1/messages/'));
const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function onboardingProbe({ check, within, wc }) {
  const ui = windowDriver(wc, within);
  const serve = (h, onboarding) => serveCapabilities({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(linkFlow),
    ...syncBoundary(() => h.sync), ...onboardingBoundary(() => onboarding) });
  const restore = () => serveCapabilities({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(linkFlow) });
  try {
    await firstLaunch({ check, within, ui, serve });
    await withUsername({ check, ui, serve });
  } finally { restore(); await ui.reload('onboarding: production table restored'); }
}

// AC1, AC3, AC4 in this process; AC5 by relaunching over the same store in a second Electron process.
async function firstLaunch({ check, within, ui, serve }) {
  const h = await linkedComputer();
  try {
    const answers = [], client = usernameStub({ taken: ['rowan'] });
    serve(h, observedOnboarding(createOnboarding({ store: () => h.store(), linked: () => true, usernames: () => client, now: () => T }), answers));
    await ui.reload('onboarding: launch with the phone\'s state not yet applied');
    const waiting = await ui.until("s.synced && s.route === 'undecided'", 'linked, waiting for the phone\'s state');
    check('onboarding AC1: before the phone\'s state applies, the real window stays on the link screen (neither onboarding nor the workspace)',
      waiting.view === 'link' && waiting.link && !waiting.onboarding && !waiting.workspace && !waiting.rail && answers.length > 0
      && answers.every((a) => a === 'undecided:'), { ...waiting, answers: [...new Set(answers)] });

    await ui.recordViews();
    await deliverSnapshot(h, { username: false });
    const first = await ui.until("s.view === 'onboarding' && s.username", 'onboarding view after the phone\'s state (no username) applied');
    // Focus moves once #onboarding is visible (onboarding.js focusStep), on the window's own focusin; a miss is recorded, not thrown.
    const focused = await ui.until("s.focus === 'onboarding-name'", 'focus lands in the username field', 5000).catch(() => null);
    const views = await ui.views();
    check('onboarding AC1: a linked account with no username opens on the username entry as the first screen (measured in the real window, workspace never shown)',
      first.onboarding && first.username && !first.profile && !first.contacts && !first.workspace && !first.rail && !first.link
      && focused?.focus === 'onboarding-name' && Array.isArray(views) && !views.includes('workspace') && views.at(-1) === 'onboarding',
    { view: first.view, onboarding: first.onboarding, steps: [first.username, first.profile, first.contacts], workspace: first.workspace,
      rail: first.rail, link: first.link, focus: focused?.focus ?? 'not focused', views });

    // AC3: availability stubbed both ways (rowan taken, mara available), typed into the real field.
    const empty = await ui.until("s.field === 'empty'", 'username field empty');
    await ui.type('rowan', 'type a taken name');
    const taken = await ui.until("s.value === 'rowan' && s.field === 'unavailable'", 'taken answer shown');
    await ui.type('mara', 'type an available name');
    const available = await ui.until("s.value === 'mara' && !s.nextDisabled", 'Continue enabled on available');
    await ui.type('', 'empty the field');
    const emptied = await ui.until("s.value === '' && s.field === 'empty'", 'field emptied again');
    await ui.type('mara', 'type the available name again');
    const again = await ui.until("s.value === 'mara' && !s.nextDisabled", 'Continue enabled again');
    check('onboarding AC3: Continue is disabled while the field is empty or the stubbed server says taken, enabled once available, and the username step has no Skip',
      empty.nextDisabled && taken.nextDisabled && /taken/.test(taken.help) && !available.nextDisabled && available.nextText === 'Continue as mara.42'
      && available.disc === '.42' && emptied.nextDisabled && !again.nextDisabled && sameList(again.buttons.username, ['Continue as mara.42'])
      && sameList(client.calls.map((c) => `${c.op}:${c.nickname}`), ['reserve:rowan', 'reserve:mara', 'reserve:mara']),
    { empty: [empty.field, empty.nextDisabled], taken: [taken.field, taken.nextDisabled, taken.help], available: [available.nextDisabled, available.nextText, available.disc],
      emptied: [emptied.field, emptied.nextDisabled], buttons: again.buttons.username, calls: client.calls.map((c) => c.op) });

    // AC4: Continue (the claim), then Skip on profile setup and on find contacts, each a trusted click in the real window.
    await ui.click('onboarding-next', 'click Continue');
    const profile = await ui.until('s.profile && !s.username', 'profile setup step');
    await ui.click('onboarding-profile-skip', 'click Skip on profile setup');
    const contacts = await ui.until('s.contacts && !s.profile', 'find contacts step');
    await ui.click('onboarding-contacts-skip', 'click Skip on find contacts');
    const main = await ui.until("s.view === 'workspace' && s.workspace", 'main screen after both skips');
    const record = h.store().get(onboardingNamespace, onboardingRecordId);
    check('onboarding AC4: profile setup and find contacts each show one Skip; skipping both lands on the main screen with only the username stored',
      // MSGR-15.1-DESKTOP: the step also holds the editor's photo button and Continue (disabled without a first name); still ONE Skip.
      sameList(profile.buttons.profile.filter((b) => b === 'Skip'), ['Skip']) && profile.buttons.profile.includes('Add your first name to continue')
      && sameList(contacts.buttons.contacts, ['Skip']) && /never reads an address book/.test(contacts.contactsText)
      && main.workspace && main.rail && !main.onboarding && main.route === 'done'
      && sameList(record, { format: onboardingFormat, username: 'mara.42', claimedAt: T, completedAt: T })
      && sameList(client.calls.map((c) => c.op), ['reserve', 'reserve', 'reserve', 'confirm']) && otherRequests(h).length === 0,
    { profileButtons: profile.buttons.profile, contactsButtons: contacts.buttons.contacts, main: { view: main.view, workspace: main.workspace, onboarding: main.onboarding },
      record, calls: client.calls.map((c) => c.op), otherRequests: otherRequests(h).length });

    // AC5: quit (this process closes the store) and relaunch (a fresh Electron process opens it from disk).
    h.sync.stop(); h.session.stop(); h.store().close();
    const relaunched = await relaunch(h.linked.s.dir, within);
    const r = relaunched.result ?? {};
    check('onboarding AC5: a relaunched Electron process over the same store goes straight to the main screen (onboarding never routed)',
      relaunched.exit?.code === 0 && r.opened === true && r.synced === 'applied' && r.measured?.view === 'workspace' && r.measured?.workspace === true
      && r.measured?.onboarding === false && r.measured?.route === 'done' && Array.isArray(r.answers) && r.answers.length > 0
      && r.answers.every((a) => a === 'done:') && sameList(r.calls, []) && r.pid !== process.pid && r.recordUsername === 'mara.42',
    { exit: relaunched.exit, pid: r.pid === process.pid ? 'same' : 'separate', opened: r.opened, synced: r.synced, measured: r.measured && { view: r.measured.view,
      workspace: r.measured.workspace, onboarding: r.measured.onboarding, route: r.measured.route }, answers: r.answers && [...new Set(r.answers)], calls: r.calls, error: r.error });
  } finally { await h.cleanup(); }
}

/** Launches a second Electron process of the production main process over `dir`; resolves with its exit and its report. */
async function relaunch(dir, within) {
  const out = join(await mkdtemp(join(tmpdir(), 'msgr-probe-relaunch-')), 'result.json');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.execPath, [fileURLToPath(new URL('./onboarding-relaunch.mjs', import.meta.url)), dir, out], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  try {
    const exit = await within(exited, 120000, 'relaunched Electron process exited');
    const result = await readFile(out, 'utf8').then(JSON.parse, () => ({ error: `no result; stderr: ${stderr.replace(/\/Users\/[^/\s]+/g, '<home>')}` }));
    return { exit, result };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await rm(join(out, '..'), { recursive: true, force: true });
  }
}

// AC2: the phone's synced settings carry a username; the launch lands on the main screen and onboarding is never routed.
async function withUsername({ check, ui, serve }) {
  const h = await linkedComputer({ username: true });
  try {
    const answers = [], client = usernameStub();
    serve(h, observedOnboarding(createOnboarding({ store: () => h.store(), linked: () => true, usernames: () => client, now: () => T }), answers));
    await ui.reload('onboarding: launch with a synced username');
    const main = await ui.until("s.view === 'workspace' && s.workspace", 'main screen with a synced username');
    // onboarding.js writes #onboarding[data-state] only from a status answer, so "every answer was done" means it never routed.
    check('onboarding AC2: a linked account whose synced settings carry a username lands on the main screen and onboarding is never routed',
      main.workspace && main.rail && !main.onboarding && !main.username && main.route === 'done' && answers.length > 0
      && answers.every((a) => a === 'done:') && client.calls.length === 0,
    { view: main.view, workspace: main.workspace, onboarding: main.onboarding, route: main.route, answers: [...new Set(answers)], calls: client.calls.length });
  } finally { await h.cleanup(); }
}
