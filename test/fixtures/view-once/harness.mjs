// TEST BUILD ONLY (MSGR-14.14-DESKTOP): the protected view-once viewer composed exactly as main.ts composes it (view-once-compose.ts
// composeViewOnce), over the attachment fixture (fixtures/attachments/harness.mjs: the real encrypted store, real libsignal peers,
// the production attachment path, the isolated media worker's own code behind a structured-clone channel, the production dispatcher).
// PRODUCTION here: view-once.ts / view-once-state.ts / view-once-boundary.ts / view-once-security.ts, attachments.ts spendViewOnce,
// protection-capability.ts's decision. CONTROLLED inputs, only at the edges: the capability report, host identity and certification
// records the decision runs over (`policy`; `production: true` injects NOTHING, so the composed default runs on this very host), the
// window's no-payload clear signal (recorded), a per-message chat lock, a held consume write and a faulted ciphertext delete.
// A policy built here is a controlled fixture proving the policy's rules, NEVER certification evidence.
import { rm } from 'node:fs/promises';
import { liveMessage } from '../../../dist/main/attachments.js';
import { baselineMatrix, buildCapabilityReport } from '../../../dist/main/protection-capability.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { alice, entrypoint } from '../messages/harness.mjs';
import { attachmentsFixture } from '../attachments/harness.mjs';
import { build, macHost, nativeObservation, probe } from '../protection/hosts.mjs';

// Loaded dynamically so this harness still loads on a pre-fix base (no such module): the suites then go red on their own assertions
// (the retained pre-fix run, fixtures/view-once/prefix-red-msgr-14-14.mjs), instead of on an import error.
const composeModule = await import('../../../dist/main/view-once-compose.js').catch(() => null);
export const everything = ['screenshot-exclusion', 'view-once-window'];
/** A controlled report in which `host` is observed natively protected for both required capabilities, and (unless `records` says) certified for both. */
export function allowing(host = macHost(), { records, results = {} } = {}) {
  const report = buildCapabilityReport(baselineMatrix(build, probe), everything.map((c) => nativeObservation(host, c, results[c] ?? 'protected')));
  return { report, identity: host, records: records ?? (host.os === 'darwin' ? everything.map((c) => `macos-13-plus:${c}`) : []) };
}
/** The baseline matrix for `host` (nothing observed) and no certification: what production composes, on a chosen host. */
export const baseline = (host = macHost(), records = []) => ({ report: baselineMatrix(build, probe), identity: host, records });

const viewOnceKey = (id) => id.startsWith('view-once/');

/** The attachment fixture plus the composed viewer; `policy` = {report, identity, records} (default: allowing macHost), `production: true` = no injection. */
export async function viewOnceFixture({ policy = allowing(), production = false, ...options } = {}) {
  return wire(await attachmentsFixture(options), { policy, production, options });
}

function wire(a, { policy, production, options }) {
  const log = [], signals = [], locked = new Set(), views = { calls: 0, inputs: [], hold: null };
  const state = { holdConsume: null, failConsume: false };
  const wrapped = new WeakMap();
  const store = () => {
    const s = a.h.store();
    if (!s) return null;
    const known = wrapped.get(s);
    if (known) return known;
    const w = Object.freeze({
      get: (ns, id) => s.get(ns, id), ids: (ns) => s.ids(ns),
      getAttachment: async (id) => { log.push({ kind: 'read-blob' }); return s.getAttachment(id); },
      put: async (ns, id, value) => {
        if (ns === 'inbox' && viewOnceKey(id)) {
          log.push({ kind: 'consume-put', purged: value?.purged });
          if (state.holdConsume && value?.purged === false) await state.holdConsume();
          if (state.failConsume && value?.purged === false) throw new Error('fixture: consume write failed');
        }
        await s.put(ns, id, value);
        if (ns === 'inbox' && viewOnceKey(id)) log.push({ kind: 'consume-put-done', purged: value?.purged });
      },
    });
    wrapped.set(s, w);
    return w;
  };
  const media = Object.freeze({ view: async (bytes) => {
    views.calls++; views.inputs.push(bytes); log.push({ kind: 'media-view' });
    if (views.hold) await views.hold.enter();
    return a.media.view(bytes);
  } });
  const absent = { boundary: {}, service: null, protect: () => undefined, settled: async () => undefined };
  const composed = composeModule === null ? absent : composeModule.composeViewOnce({
    store, live: (ref) => liveMessage(a.h.search, a.h.chats, ref), protection: () => a.protection, lockedMessage: (ref) => locked.has(ref), media,
    // The window: main's ONE fixed script (clearScript) is what reaches the page; the recorded signal is its event name.
    attachments: () => a.attachments, window: () => ({ webContents: { executeJavaScript: async (code) => { signals.push(code === composeModule.clearScript ? 'view-once:clear' : `unexpected script: ${code}`); } } }), app: { version: '0.1.0', electron: '45.0.0' },
    now: () => a.h.clock.now, ...(production ? {} : policy),
  });
  const handlers = Object.freeze({ ...a.handlers, ...composed.boundary });
  const call = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
  const v = {
    ...a, viewOnce: composed, call, log, signals, locked, views, state, policy,
    /** `bytes` received from Alice as a VIEW-ONCE file and downloaded (or failed); its message ref. */
    async receiveViewOnce(bytes, { fileName = 'secret.png', contentType = 'image/png', viewOnce = true } = {}) {
      const a1 = a.f.device(alice, 1);
      if (!v.paired) { await a.f.pairWith(a1); v.paired = true; }
      const doc = a.peerUpload(bytes, { fileName, contentType, timestamp: a.h.clock.now - 100 + (v.n = (v.n ?? 0) + 1) });
      doc.attachments[0].viewOnce = viewOnce;
      await a.f.deliver([await a.f.frame(a1, doc)]);
      await a.settled(`received view-once ${fileName}`);
      return (await v.transcript('Alice Liddell')).at(-1).messageRef;
    },
    open: (messageRef) => call('viewOnce.open', { messageRef }),
    status: (messageRef) => call('viewOnce.status', { messageRef }),
    /** The attachment's own stored record of `messageRef`. */
    record: (messageRef) => a.h.store().get('inbox', `attachment/${messageRef}`),
    consumeRecord: (messageRef) => a.h.store().get('inbox', `view-once/${messageRef}`),
    thumbRecord: (messageRef) => a.h.store().get('inbox', `attachment-thumb/${messageRef}`),
    blob: (messageRef) => { const r = a.h.store().get('inbox', `attachment/${messageRef}`); return a.h.store().getAttachment(`msgr-attachment/${r.files[0].attachmentId}`); },
    /** Quit and relaunch over the same encrypted store: a fresh message path, attachment path and viewer; the peers keep their state. */
    async restart() {
      await v.viewOnce.settled(); a.attachments.stop(); a.media.stop(); await a.attachments.settled();
      const over = await a.f.relaunch();
      await rm(a.files, { recursive: true, force: true });
      const next = wire(await attachmentsFixture({ ...options, over }), { policy, production, options });
      next.paired = v.paired; next.n = v.n;
      return next;
    },
    async cleanup() { await v.viewOnce.settled(); await a.cleanup(); },
  };
  return v;
}
