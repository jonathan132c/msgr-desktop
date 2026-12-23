// MSGR-11.131-DESKTOP: trusted input into the production Electron window, preload, dispatcher, preview/draft boundaries and
// Messages over an encrypted store opened through the REAL OS secret store. Only phone/relay state, the page fetch and the
// page parser are controlled fixtures. No real site or utilityProcess preview parse is proved here. The fetch stays held
// while we measure computed enabled/disabled appearance and exercise quote + preview Escape in production script order.
import { safeStorage } from 'electron';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linkFlow, serveCapabilities, updater } from '../../dist/main/main.js';
import { createChats } from '../../dist/main/chats.js';
import { chatsBoundary } from '../../dist/main/chats-boundary.js';
import { openDeviceStore } from '../../dist/main/device-store.js';
import { linkBoundary } from '../../dist/main/link-boundary.js';
import { createLinkPreviews, linkPreviewsOn } from '../../dist/main/link-preview.js';
import { linkPreviewBoundary } from '../../dist/main/link-preview-boundary.js';
import { createMessages } from '../../dist/main/messages.js';
import { messagesBoundary } from '../../dist/main/messages-boundary.js';
import { nativeBoundary } from '../../dist/main/native-boundary.js';
import { createOnboarding } from '../../dist/main/onboarding.js';
import { onboardingBoundary } from '../../dist/main/onboarding-boundary.js';
import { createMessageSearch } from '../../dist/main/search.js';
import { searchBoundary } from '../../dist/main/search-boundary.js';
import { electronSecretStore } from '../../dist/main/secret-store.js';
import { syncBoundary } from '../../dist/main/sync-boundary.js';
import { updateBoundary } from '../../dist/main/update-boundary.js';
import { snapshot, T } from '../fixtures/chats/state.mjs';
import { linkHarness, phoneEnvelope } from '../fixtures/provisioning/flow.mjs';
import { syncHarness } from '../fixtures/sync/harness.mjs';
import { chunkSnapshot } from '../fixtures/sync/phone.mjs';
import { writeEvidence } from '../evidence-dir.mjs';

const stateSource = `(() => {
  const by = (id) => document.getElementById(id), g = by('composer-preview-generate'), r = by('composer-preview-remove');
  const shown = (e) => { const c = getComputedStyle(e), b = e.getBoundingClientRect(); return c.display !== 'none' && c.visibility !== 'hidden' && b.width > 0 && b.height > 0; };
  const c = getComputedStyle(g), b = g.getBoundingClientRect();
  // Resolve the existing shared colors in this element's theme; computed colors may be normalized to rgb().
  const palette = (token) => { const e = document.createElement('span'); e.style.color = 'var(' + token + ')';
    g.parentNode.appendChild(e); const color = getComputedStyle(e).color; e.remove(); return color; };
  return { view: document.body.dataset.view, state: by('composer-preview').dataset.state, disabled: g.disabled,
    visible: shown(g), height: b.height, color: c.color, cursor: c.cursor, control: parseFloat(c.getPropertyValue('--size-control')),
    muted: palette('--color-muted'), text: palette('--color-text'), remove: shown(r) && !r.disabled,
    send: !by('composer-send').disabled, focus: document.activeElement?.id ?? '',
    quote: shown(by('composer-quote')), quotes: Number(by('composer-quote').dataset.quotes ?? 0),
    answers: Number(by('composer-preview').dataset.answers ?? 0), sends: Number(by('composer').dataset.sends ?? 0),
    selected: document.querySelector('#chat-rows [aria-selected="true"]')?.dataset.ref ?? '',
    rows: document.querySelectorAll('#chat-rows [data-ref]').length,
    draft: by('composer').dataset.draft ?? '' };
})()`;

async function linkedDevice() {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-probe-preview-')), secret = electronSecretStore(safeStorage);
  const opened = await openDeviceStore(dir, secret);
  if (!opened.ok) { await rm(dir, { recursive: true, force: true }); throw new Error('preview probe OS store unavailable'); }
  const s = { dir, store: opened.store, reopen: () => openDeviceStore(dir, secret),
    cleanup: async () => { opened.store.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); } };
  const h = linkHarness({ store: s.store });
  try {
    const shown = await h.flow.newCode(), phone = phoneEnvelope(shown);
    h.channels[0].deliver(phone.frame); await h.flow.settled();
    const ctx = h.flow.context();
    if (ctx.state !== 'ready-for-initial-sync') throw new Error('preview probe did not link');
    return { s, flow: h.flow, ctx, phone };
  } catch (error) { await s.cleanup(); throw error; }
}

export async function linkPreviewProbe({ check, within, wc, dir }) {
  const run = (code, name) => within(wc.executeJavaScript(code), 20000, `preview: ${name}`);
  // State waits observe the effect itself; geometry is measured after the condition holds, outside the observer, since
  // resolving the theme colors briefly inserts a measuring span. No timers, polling or synthetic user events.
  const until = async (condition, name) => {
    await run(`new Promise((resolve) => { const by = (id) => document.getElementById(id);
      const done = () => { if (${condition}) { o.disconnect(); document.removeEventListener('focusin', done, true); resolve(true); } };
      const o = new MutationObserver(done); o.observe(document.documentElement, { attributes: true, childList: true, subtree: true });
      document.addEventListener('focusin', done, true); done(); })`, name);
    return run(stateSource, `${name} measured`);
  };
  const click = async (selector, name) => {
    const at = await run(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({ block: 'center' });
      const r = e.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) throw new Error('preview control not displayed');
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`, name);
    wc.focus();
    for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 });
  };
  const escape = async () => {
    await run("document.getElementById('composer-field').focus()", 'focus composer for Escape');
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  };
  const reload = async () => {
    const loaded = within(new Promise((resolve) => wc.once('did-finish-load', resolve)), 20000, 'preview: reload finished');
    wc.reload(); await loaded;
  };
  const capture = async (phase) => {
    const file = `${process.platform}-${process.arch}-preview-${phase}.png`, bytes = (await wc.capturePage()).toPNG();
    await writeEvidence(new URL(file, dir), bytes); // dir: the launcher's digest-keyed report directory
    return { file, sha256: createHash('sha256').update(bytes).digest('hex') };
  };
  const h = await syncHarness({ device: await linkedDevice() });
  let messages, previews;
  let fetchEntered, cancelHandled;
  const fetched = new Promise((resolve) => { fetchEntered = resolve; }), cancelled = new Promise((resolve) => { cancelHandled = resolve; });
  const pages = [], calls = { generate: 0, cancel: 0, draftMatched: false };
  try {
    await h.sync.start(); await h.settled('preview snapshot requested'); await h.phoneReads();
    const doc = { ...snapshot, settings: { ...snapshot.settings, linkPreviews: true, username: 'preview.42' } };
    await h.deliver(await h.frames(chunkSnapshot(Buffer.from(JSON.stringify(doc), 'utf8'))));
    const chats = createChats({ store: () => h.store(), linked: () => true, drafts: () => h.mailbox.drafts(), now: () => T });
    const search = createMessageSearch({ store: () => h.store(), linked: () => true, now: () => T });
    await search.recordMessageHistory([{ conversationId: 'conv-mara', id: 'probe-preview-reply', at: T - 1000, outgoing: false,
      text: 'A fixture message to reply to', expiresAt: null }]);
    previews = createLinkPreviews({ enabled: () => linkPreviewsOn(h.store()),
      direct: (ref) => { const row = chats.rows().find((r) => r.ref === ref); return row ? row.kind === 'direct' : null; },
      fetchPage: (url, signal) => new Promise((resolve, reject) => {
        pages.push({ signal, resolve }); fetchEntered();
        signal.addEventListener('abort', () => reject(new Error('preview cancelled')), { once: true });
      }), parse: async () => ({ title: 'Fixture preview', description: 'Controlled page metadata' }) });
    messages = createMessages({ context: () => h.context(), store: () => h.store(), peers: () => null, fetchBundle: async () => null,
      enqueue: async () => {}, sendNow: async () => null, received: () => [], now: () => T, history: () => search, chats: () => chats,
      mailbox: () => h.mailbox, emit: async () => 'refused', exclusive: (work) => h.sync.exclusive(work), previews: () => previews,
      typing: () => {}, timer: () => () => {}, screenshots: () => null });
    const previewHandlers = linkPreviewBoundary(() => previews, () => search, () => chats, (ref) => messages.draft(ref), () => performance.now());
    const onboarding = createOnboarding({ store: () => h.store(), linked: () => true, usernames: () => null, now: () => T });
    serveCapabilities({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(linkFlow), ...syncBoundary(() => h.sync),
      ...onboardingBoundary(() => onboarding), ...chatsBoundary(() => chats, () => T), ...searchBoundary(() => search, () => chats, () => T),
      ...messagesBoundary(() => messages), ...previewHandlers,
      'preview.generate': (p) => { calls.generate++; calls.draftMatched = messages.draft(p.ref) === p.text; return previewHandlers['preview.generate'](p); },
      'preview.cancel': (p) => { calls.cancel++; const answer = previewHandlers['preview.cancel'](p); cancelHandled(); return answer; } });
    await reload();
    await until("document.body.dataset.view === 'workspace' && by('chat-rows').children.length > 0", 'workspace and chats shown');
    const ref = chats.rows().find((r) => r.title === 'Mara Okafor').ref;
    await click(`#chat-rows [data-ref="${ref}"]`, 'open direct chat');
    await until(`by('composer').dataset.draft === ${JSON.stringify(ref)} && by('transcript').children.length > 0`, 'draft restored and transcript shown');
    await run("document.getElementById('composer-field').focus()", 'focus composer for reply shortcut');
    // MSGR-13.9-DESKTOP: Reply to last message is strict per platform now (Cmd+R on macOS, Ctrl+R on Windows and Linux).
    const replyModifier = process.platform === 'darwin' ? 'meta' : 'control';
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'R', modifiers: [replyModifier] });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'R', modifiers: [replyModifier] });
    await until("by('composer-quote').dataset.quotes === '1'", 'quote staged');
    await run("document.getElementById('composer-field').focus()", 'focus composer');
    await wc.insertText('Read https://news.example/preview');
    // MSGR-11.181-DESKTOP: the trusted input also armed the real 1200 ms automatic timer. The offer wait moves keyboard focus
    // onto Generate preview the moment it is offered (script focus needs no trust; only an outline changes, not the measured
    // colour or height), and preview.js makes nothing on an expiry while Generate has focus, so the measurements and the
    // trusted click below drive the explicit path alone. Only the IPC hops between insertText and that wait could still see an
    // expiry; such a run fails the one-generate / one-fetch / focus checks loudly instead of racing silently. The offer
    // screenshot is taken once the removed preview's offer is back (below).
    const offer = await until("by('composer-preview').dataset.state === 'offer' && (by('composer-preview-generate').focus(), document.activeElement === by('composer-preview-generate'))",
      'offer after trusted text input, Generate focused');
    await click('#composer-preview-generate', 'trusted Generate');
    // data-state loading precedes the save/fetch. Wait on its bridge answer's entry into the controlled fetch as well.
    await until("by('composer-preview').dataset.state === 'loading' && by('composer-preview-generate').disabled", 'loading shown');
    await run(`new Promise((resolve) => { const f = () => { if (document.getElementById('composer-note').textContent === 'Generating link preview…') { o.disconnect(); resolve(true); } };
      const o = new MutationObserver(f); o.observe(document.getElementById('composer-note'), { childList: true }); f(); })`, 'generation announcement');
    // The direct page request is signalled in main; no fixed sleep or process inspection.
    await within(fetched, 20000, 'preview: controlled page fetch started');
    const loading = await run(stateSource, 'loading appearance'), loadingImage = await capture('loading');
    // Observed now, reported (in the required order) once the offer screenshot below exists.
    const generated = { generate: calls.generate, draftMatched: calls.draftMatched, fetches: pages.length };
    await escape();
    const first = await until("by('composer-quote').hidden", 'first Escape handled by quote');
    const kept = first.state === 'loading' && calls.cancel === 0 && !pages[0].signal.aborted;
    await escape();
    const second = await until("by('composer-preview').dataset.state === 'offer'", 'second Escape cancels preview');
    await within(cancelled, 20000, 'preview: cancellation handler completed');
    // The removed preview is not made again automatically for the same link, so this offer stays as it is captured.
    const offerImage = await capture('offer');
    check('preview: trusted Generate saves the authoritative draft and starts exactly one controlled fetch',
      generated.generate === 1 && generated.draftMatched && generated.fetches === 1 && loading.state === 'loading', generated);
    check('preview: loading Generate is visibly disabled at the shared control height, with Remove and Send usable',
      offer.visible && !offer.disabled && offer.color === offer.text && offer.cursor === 'pointer' && offer.height === offer.control
      && loading.visible && loading.disabled && loading.color === loading.muted && loading.color !== offer.color && loading.cursor === 'default'
      && loading.height === loading.control && loading.control > 0 && loading.remove && loading.send && loading.focus === 'composer-preview-remove',
      { offer, loading, screenshots: [offerImage, loadingImage] });
    check('preview: quote-handled Escape preserves the loading preview and an unhandled Escape cancels it',
      kept && !second.quote && calls.cancel === 1 && pages[0].signal.aborted,
      { firstState: first.state, quoteAfterFirst: first.quote, secondState: second.state, cancellations: calls.cancel, aborted: pages[0].signal.aborted });
  } finally {
    previews?.stop(); messages?.stop(); await messages?.settled();
    serveCapabilities({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(linkFlow) });
    await reload(); await h.cleanup();
  }
}
