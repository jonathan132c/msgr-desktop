// TEST BUILD ONLY (MSGR-23.20-DESKTOP): New story through the PRODUCTION renderer script src/renderer/story-compose.js, run verbatim
// in a vm context over fixtures/settings/dom.mjs built from the shipped index.html (the #stories column with its two openers and
// the #story-compose dialog). The bridge is the production dispatcher (security.ts dispatchCapability) over the production
// stories-boundary.ts and stories-post.ts createStoryPoster, whose audience is one accepted direct chat (stories.ts
// myStoryAudience over an empty store and that chat-list row). FAKE: only the poster's lane (no libsignal, no relay): it records
// every document it is handed to seal (a copy, before the poster zeroes it) and answers each send from `answers` (default
// sent; 'retry' = a relay refusal). The DOM does no layout: presence, text, attributes and focus are asserted here; the measured
// dialog is test/layout/story-compose.mjs. Every wait is bounded and named on the bridge calls' own settlement.
// MSGR-23.22-DESKTOP: with `lists: true` the PRODUCTION story-lists.ts service (over a Map-backed store, three accepted direct chats
// "Alice Liddell" / "Erin Vale" / "fay.11", a group and Note to Self) and story-lists-boundary.ts are put behind the same bridge, and the
// poster gets its `lists` port, so a list is saved and posted through the real code; `acis` records who each seal was made for.
// `handlers` replaces the whole handler table (e.g. a controlled list boundary); modules are read through the namespace so this
// fixture loads on a pre-fix base (no story-lists module) for the retained red run.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { dispatchCapability } from '../../../dist/main/security.js';
import { storiesBoundary } from '../../../dist/main/stories-boundary.js';
import { vector } from '../sync/phone.mjs';
import { createDom } from '../settings/dom.mjs';
import { entry, within } from '../settings/settings-ui.mjs';

const postModule = await import('../../../dist/main/stories-post.js').catch(() => ({}));
const listsModule = await import('../../../dist/main/story-lists.js').catch(() => ({}));
const listsBoundary = await import('../../../dist/main/story-lists-boundary.js').catch(() => ({}));
const groupsModule = await import('../../../dist/main/story-groups.js').catch(() => ({}));
const groupsBoundary = await import('../../../dist/main/story-groups-boundary.js').catch(() => ({}));
const tenantsUnionId = '44444444-4444-4444-8444-444444444444', pendingAci = '00000000-0000-4000-8000-0000000000fe';
const repo = new URL('../../../', import.meta.url);
const read = (path) => readFile(new URL(path, repo), 'utf8');
export const peer = '11111111-1111-4111-8111-111111111111';
export const own = '00000000-0000-4000-8000-0000000000ff';
/** The accepted direct chats `lists: true` offers (name by aci) and the rows chats.ts would list around them. */
export const chatsOf = Object.freeze([{ aci: peer, title: 'Alice Liddell' }, { aci: '66666666-6666-4666-8666-666666666666', title: 'Erin Vale' },
  { aci: '77777777-7777-4777-8777-777777777777', title: 'fay.11' }]);
const mapStore = () => {
  const records = new Map();
  return { get: (ns, id) => records.get(`${ns}/${id}`), ids: (ns) => [...records.keys()].filter((k) => k.startsWith(`${ns}/`)).map((k) => k.slice(ns.length + 1)),
    put: async (ns, id, value) => { records.set(`${ns}/${id}`, value); }, records };
};

const pickModule = await import('../../../dist/main/story-media-pick.js').catch(() => ({}));
/**
 * MSGR-23.21-DESKTOP (`media: true`): the PRODUCTION story-media-pick.ts handlers behind the same bridge, over FAKE ports (no file system, no
 * worker, no host, no relay): `dialog` (the path the user chose, the filters asked, the dialogs opened), `files` (path -> {type, size}, what
 * readPicked would read), a media worker answering a 2 x 2 JPEG with a 2 x 2 thumbnail, a playback host reporting `video.ms`, `staging`
 * (what attachments.ts would hold: refs, releases), `protection.allowed`. The poster's `media` port is the pick service's owns / release over
 * a fake upload (a valid pointer; `uploads` counts them). The preview canvas gets a fake 2-D context recording every `paints` / `clears`;
 * `setHidden(bool)` plays the page becoming hidden / visible (document.hidden + the visibilitychange listeners the script registered).
 */
function mediaPorts() {
  const dialog = { path: null, filters: [], count: 0 }, files = new Map(), video = { ms: 9000 }, protection = { allowed: true };
  const staging = { refs: new Set(), releases: [], begins: 0 }, uploads = { count: 0 };
  let counter = 0;
  const attachments = {
    begin: () => { staging.begins++; const ref = (++counter).toString(16).padStart(32, '0'); staging.refs.add(ref); return { state: 'open', ref }; },
    append: () => {}, pinStory: (ref) => staging.refs.has(ref), releaseStory: (ref) => { staging.refs.delete(ref); staging.releases.push(ref); },
  };
  const media = { prepare: async (bytes) => ({ ok: true, format: 'jpeg', bytes: Uint8Array.from(bytes), width: 2, height: 2,
    thumb: { width: 2, height: 2, rgba: Uint8Array.from({ length: 16 }, (_, i) => i + 1) } }) };
  const host = { load: async () => ({ state: 'ready', duration: video.ms, width: 2, height: 2 }), stop() {} };
  const read = async (path) => {
    const file = files.get(path);
    return file ? { name: 'ignored', type: file.type, size: file.size, chunks: async function* () { yield Buffer.alloc(file.size, 1); } } : null;
  };
  const dialogs = { pick: async (filter) => { dialog.count++; dialog.filters.push(filter); return dialog.path; }, saveTo: async () => null };
  // MSGR-11.279-DESKTOP nit 2: `wire.released` is main.ts's `released` port, set once the poster exists (loadComposeUi), late-bound like main.ts.
  const wire = { released: null };
  const service = pickModule.createStoryPick?.({ dialogs: () => dialogs, read, attachments: () => attachments, media, video: () => host, released: (ref) => wire.released?.(ref),
    allowed: () => protection.allowed, store: () => staging }) ?? null;
  const upload = async () => {
    uploads.count++;
    return { file: { attachmentId: '5b0e4c1a-2f3d-4e6a-9b8c-7d1e0f2a3b4c', contentType: 'image/jpeg', digest: Buffer.alloc(32, 3), key: Buffer.alloc(32, 1), nonce: Buffer.alloc(12, 2), size: 100,
      viewOnce: false, fileName: null, duration: null, width: 2, height: 2 }, sealed: Buffer.alloc(8) };
  };
  return { service, dialog, files, video, protection, staging, uploads, upload, wire };
}

/** answers: the relay's answer kinds, one per send, in order (then 'sent'); bridge: false = no window.msgr. */
export async function loadComposeUi({ answers = [], bridge = true, lists = false, groups = false, media = false, watch = null, handlers: handlerTable = null } = {}) {
  const html = await read('src/renderer/index.html');
  const dom = createDom();
  const column = dom.parse(html, '<section id="stories"', 'section'), dialog = dom.parse(html, '<section id="story-compose"', 'section');
  for (const node of [column, dialog]) dom.body.appendChild(node);
  const docs = [], sends = [], acis = [], groupDocs = [], queue = [...answers];
  const lane = Object.freeze({
    seal: async (aci, doc) => { docs.push(Buffer.from(doc)); acis.push(aci); return { messages: [{ destinationDeviceId: 1, destinationRegistrationId: 1, type: 'story', content: 'AA==' }], devices: [1] }; },
    correct: async () => false,
    // MSGR-23.10-DESKTOP: the group form records the document and the group it was sealed for, as one group batch.
    sealGroup: async (groupId, doc) => { groupDocs.push({ groupId, doc: Buffer.from(doc) }); return { messages: [{ destinationAci: peer, destinationDeviceId: 1, destinationRegistrationId: 1, type: 'story', content: 'AA==' }] }; },
    correctGroup: async () => false,
    send: async (input) => { sends.push(input); return { kind: queue.shift() ?? 'sent' }; },
  });
  const store = lists || groups ? mapStore() : { get: () => undefined, ids: () => [], put: async () => {} };
  const members = lists
    ? [...chatsOf.map((c, i) => ({ aci: c.aci, id: `conv-${i}`, row: { kind: 'direct', ref: String(i).repeat(32), title: c.title } })),
      { aci: null, id: 'group-1', row: { kind: 'group', ref: '8'.repeat(32), title: 'Book club' } }, { aci: null, id: 'self', row: { kind: 'noteToSelf', ref: '9'.repeat(32), title: 'Note to Self' } }]
    : [{ aci: peer, id: 'conv-peer', row: { kind: 'direct', ref: 'a'.repeat(32) } }];
  const service = lists ? listsModule.createStoryLists?.({ store: () => store, ownAci: () => own, members: () => members, now: () => 1_800_000_000_000 }) ?? null : null;
  // MSGR-23.10-DESKTOP: with `groups: true` the PRODUCTION story-groups.ts service reads a REAL linked-state record (the retained
  // vector's snapshot with "Tenants Union" as a 23-member group: this account + 21 members + one more member, 1 pending not counted).
  let groupService = null;
  if (groups) {
    const snapshot = JSON.parse(vector.snapshot), group = snapshot.groups.find((g) => g.groupId === tenantsUnionId) ?? snapshot.groups[0];
    const acis = Array.from({ length: 22 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
    group.groupId = tenantsUnionId; group.members = [{ aci: own, role: 'admin' }, ...acis.map((aci) => ({ aci, role: 'member' })), { aci: pendingAci, role: 'pending' }];
    const conversation = snapshot.conversations.find((c) => c.kind === 'group');
    Object.assign(conversation, { id: 'conv-tenants', groupId: tenantsUnionId, title: 'Tenants Union', blocked: false, requestState: 'accepted' });
    store.records.set('profile/linked-state', { format: 'msgr-linked-state/1', applied: { timestamp: vector.timestamp, snapshotId: '33333333-3333-4333-8333-333333333333' },
      contacts: snapshot.contacts, groups: [group], conversations: [conversation], settings: snapshot.settings });
    members.push({ aci: null, id: 'conv-tenants', groupId: tenantsUnionId, row: { kind: 'group', ref: '7'.repeat(32), title: 'Tenants Union' } });
    groupService = groupsModule.createStoryGroups?.({ store: () => store, ownAci: () => own, members: () => members }) ?? null;
  }
  const pick = media ? mediaPorts() : null;
  const poster = postModule.createStoryPoster?.({ store: () => store, ownAci: () => own, now: () => 1_800_000_000_000,
    lane: () => lane, members: () => members, timer: () => () => {}, lists: () => service, groups: () => groupService,
    ...(pick ? { media: { upload: pick.upload, owns: (ref) => pick.service?.owns(ref) === true, release: (ref) => pick.service?.release(ref), save: async () => true } } : {}) }) ?? null;
  if (pick) pick.wire.released = (ref) => { void poster?.forgetMedia?.(ref); };
  const handlers = handlerTable ?? Object.freeze({ ...storiesBoundary(() => null, () => poster), ...(service ? listsBoundary.storyListsBoundary?.(() => service) ?? {} : {}),
    ...(groupService ? groupsBoundary.storyGroupsBoundary?.(() => groupService) ?? {} : {}), ...(pick?.service?.handlers ?? {}) });
  const calls = [], inflight = new Set();
  const invoke = (channel, payload) => {
    calls.push({ channel, payload: structuredClone(payload) });
    const answer = dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload: structuredClone(payload) }).then((a) => structuredClone(a));
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  };
  const window = {};
  if (bridge) window.msgr = Object.freeze({ invoke });
  // MSGR-23.21-DESKTOP: the preview canvas's fake 2-D context (every putImageData / clearRect recorded) and the page-visibility seam.
  const paints = [], clears = [], visibility = [];
  const canvas = dom.byId.get('story-media-preview');
  if (canvas) canvas.getContext = () => ({ createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: (image) => { paints.push({ width: canvas.width, height: canvas.height, data: Array.from(image.data) }); }, clearRect: () => { clears.push(1); } });
  const addListener = dom.document.addEventListener;
  dom.document.addEventListener = (type, fn) => { if (type === 'visibilitychange') visibility.push(fn); addListener(type, fn); };
  const setHidden = (hidden) => { dom.document.hidden = hidden; for (const fn of visibility) fn({ type: 'visibilitychange' }); };
  // `watch` (a Set): every global name the script looks up is recorded into it (the sandbox is a Proxy), so a test can prove what it never touched.
  const sandbox = { window, document: dom.document, URL, TextEncoder, Promise, atob };
  // A name the sandbox lacks answers the plain ECMAScript builtin of a fresh realm (so Boolean / Array still resolve), never a host global.
  const builtins = vm.runInNewContext('globalThis');
  const context = vm.createContext(watch ? new Proxy(sandbox, { get: (t, k, r) => { if (typeof k === 'string') watch.add(k); return Reflect.has(t, k) ? Reflect.get(t, k, r) : builtins[k]; },
    has: (t, k) => { if (typeof k === 'string') watch.add(k); return Reflect.has(t, k); } }) : sandbox);
  vm.runInContext(await read('src/renderer/story-compose.js'), context, { filename: 'story-compose.js' });

  const by = (id) => dom.byId.get(id) ?? null;
  /** Every bridge call answered and the script's reaction run. Bounded and named. */
  const idle = (name) => within((async () => {
    for (;;) {
      while (inflight.size > 0) await Promise.all([...inflight]);
      await new Promise((resolve) => setImmediate(resolve));
      if (inflight.size === 0) return;
    }
  })(), name);
  const click = (node, { untrusted = false } = {}) => dom.dispatch(node, 'click', { isTrusted: !untrusted });
  /** A key pressed on the focused element (it bubbles to the dialog's listeners). */
  const key = (k, fields = {}) => dom.dispatch(dom.document.activeElement ?? dom.body, 'keydown', { key: k, ...fields });
  /** Types `text` into the story's text area (its value, then the input event the browser fires). */
  const type = (text) => { by('story-text').value = text; dom.dispatch(by('story-text'), 'input'); };
  const swatches = () => by('story-backgrounds').children;
  const posts = () => calls.filter((c) => c.channel === 'stories.post');
  /** MSGR-23.22: the custom-list rows after My story, the New custom list dialog's rows and typing into its name field. */
  const listRows = () => by('story-audience-lists').children;
  const people = () => by('story-list-people').children;
  const typeName = (text) => { by('story-list-name').value = text; dom.dispatch(by('story-list-name'), 'input'); };
  /** MSGR-23.21-DESKTOP: the Photo / Video tab, Choose, caption and the pick's bridge calls. */
  const tab = (mode) => by(`story-tab-${mode}`);
  const typeCaption = (value) => { by('story-media-caption').value = value; dom.dispatch(by('story-media-caption'), 'input'); };
  const callsOf = (channel) => calls.filter((c) => c.channel === channel);
  return { dom, by, idle, click, key, type, swatches, posts, calls, docs, sends, acis, groupDocs, groupService, document: dom.document, visible: dom.visible, service, store, members, listRows, people, typeName,
    pick, tab, typeCaption, callsOf, paints, clears, setHidden };
}
