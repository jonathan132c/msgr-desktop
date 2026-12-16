// TEST BUILD ONLY (MSGR-15.3-DESKTOP): the group service and boundary composed exactly as main.ts composeGroups() composes them,
// over the message path's fixture (fixtures/messages/harness.mjs messagesFixture: real encrypted store linked by the production
// link flow, the retained MSGR-7.4-IOS snapshot applied over the production initial-sync path with this account as the Book club
// admin, real libsignal phone and peers Alice (2 devices) and Bob, the real outbox / delivery session, chat list and the
// production messages.ts whose pinLane() carries the groupKey hand-off). PRODUCTION parts added here: groups.ts, groups-ports.ts
// httpsGroups over the harness's http, attachment-ports attachmentRoutes and readPicked, the ISOLATED media worker (the compiled
// dist/main/media-worker.js in a forked process) and groups-boundary.ts, reached only through security.ts dispatchCapability.
// FAKES, all at the edges: msgr-server's group + upload-url routes and the object store's signed PUT (fixtures/groups/relay.mjs),
// the OS open dialog (the path the test names) and the clock. Every wait is on a production settled() signal, bounded and named.
// MSGR_GROUPS_BREAK=edit-check loads the broken candidate (fixtures/groups/broken-candidate.mjs: the main-process editInfo
// re-check removed) instead of the production service, for the retained guard proof only.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachmentRoutes, readPicked } from '../../../dist/main/attachment-ports.js';
import { groupsBoundary } from '../../../dist/main/groups-boundary.js';
import { sealGroupState } from '../../../dist/main/groups-codec.js';
import { httpsGroups } from '../../../dist/main/groups-ports.js';
import { createMediaDecoder, mediaWorkerEnv, utilityChannel } from '../../../dist/main/media-decoder.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { readApplied } from '../../../dist/main/sync.js';
import { httpsKeyBundle, syncSessions } from '../../../dist/main/sync-ports.js';
import { alice, bob, entrypoint, groupId as bookClub, messagesFixture } from '../messages/harness.mjs';
import { chunkSnapshot, vector } from '../sync/phone.mjs';
import { groupRelay } from './relay.mjs';
import { brokenModule } from './broken-candidate.mjs';
import { brokenMembersModule } from './broken-candidate-msgr-15-4.mjs';
import { brokenDisbandModule } from './broken-candidate-msgr-33-5.mjs';
import { groupMembersBoundary } from '../../../dist/main/groups-members-boundary.js';

// MSGR-33.5-DESKTOP: the disband service and its boundary, loaded when present so this fixture still loads on a pre-fix base (no such
// modules: no handler, so groups.disband is an unknown channel there; retained red run fixtures/groups/prefix-red-msgr-33-5.mjs).
// MSGR_GROUPS_BREAK=disband-check | disband-own loads fixtures/groups/broken-candidate-msgr-33-5.mjs's candidate (the stored-roster admin
// re-check removed / the own-device lane skipped) instead, for the retained guard proof only.
const disbandBoundaryModule = await import('../../../dist/main/group-disband-boundary.js').catch(() => ({}));
const disbandSendModule = process.env.MSGR_GROUPS_BREAK?.startsWith('disband-')
  ? await brokenDisbandModule(process.env.MSGR_GROUPS_BREAK) : await import('../../../dist/main/group-disband-send.js').catch(() => ({}));

export { alice, bob, bookClub };
/** The retained vector's Book club key (msgr-ios linked-initial-state vector), 32 bytes. */
export const bookClubKey = Buffer.from(JSON.parse(vector.snapshot).groups[0].key, 'base64');
const breaks = process.env.MSGR_GROUPS_BREAK ?? '';
const { createGroups } = breaks === 'edit-check' ? await brokenModule(breaks) : await import('../../../dist/main/groups.js');
// MSGR-15.4-DESKTOP: MSGR_GROUPS_BREAK=member-check loads fixtures/groups/broken-candidate-msgr-15-4.mjs's candidate (the stored-roster
// admin re-check removed) instead of the production member service, for the retained guard proof only.
// MSGR-15.6-DESKTOP: MSGR_GROUPS_ADD_BREAK=add-check | add-members | add-reread composes the member service over fixtures/groups/broken-candidate-msgr-15-6.mjs's
// add service (one guarantee removed) instead, for the retained guard proof only. The module loads only when asked (it does not exist-check the base's add service).
const addBreak = process.env.MSGR_GROUPS_ADD_BREAK ?? '';
const { createGroupMembers } = breaks === 'member-check' ? await brokenMembersModule()
  : addBreak ? await (await import('./broken-candidate-msgr-15-6.mjs')).brokenAddMembersModule(addBreak) : await import('../../../dist/main/groups-members.js');

/** Bounded, named wait. */
export async function within(promise, name, ms = 60_000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out: ${name}`)), ms); })]); }
  finally { clearTimeout(timer); }
}

/** Composes the production group service over message fixture `f` (and its relay); `media` is shared across a relaunch.
 *  `dialog.laneDown` makes the lane port answer null, as main.ts's messages.pinLane() does while the message path is down;
 *  `dialog.lane` (when set) replaces the lane at that edge. The group service's timer port is the scenario's own
 *  (`dialog.timers`: armed here, fired only by advanceGroups() once due). */
function compose(f, relay, media, dialog) {
  const auth = () => { const c = f.h.context(); return c.state === 'ready-for-initial-sync' ? c.deviceAuth() : null; };
  const timer = (fn, ms) => { const t = { at: f.h.clock.now + ms, fn, cancelled: false }; dialog.timers.push(t); return () => { t.cancelled = true; }; };
  // MSGR-33.14-DESKTOP: the client carries the group wipe's observer, as main.ts builds it (absent on a pre-fix base: nothing observes).
  const gone = (id) => f.groupDisband?.gone(id);
  const groups = createGroups({ store: () => f.h.store(), context: () => f.h.context(), chats: () => f.h.chats, client: () => httpsGroups(f.h.http, auth, gone, f.seenGroup),
    exclusive: (work) => f.h.sync.exclusive(work), lane: () => (dialog.laneDown ? null : dialog.lane ?? f.messages.pinLane()), media, pick: async () => { dialog.opened++; return dialog.next; },
    read: readPicked, attachments: () => attachmentRoutes(f.h.http), transfer: relay.transfer, now: () => f.h.clock.now, timer });
  // MSGR-15.4-DESKTOP: the member service exactly as main.ts composes it (same relay client, the initial sync's lane).
  // MSGR-15.6-DESKTOP review: `dialog.storeView` (when set) wraps the store the member service reads (a read counter) and
  // `dialog.history` replaces the search history at that edge (a history that refuses).
  const members = createGroupMembers({ store: () => { const s = f.h.store(); return s && dialog.storeView ? dialog.storeView(s) : s; },
    context: () => f.h.context(), chats: () => f.h.chats, client: () => httpsGroups(f.h.http, auth, gone, f.seenGroup),
    exclusive: (work) => f.h.sync.exclusive(work),
    // MSGR-15.6-DESKTOP: Add members' ports as main.ts composes them (the message path's lane, the search history, the clock); absent on a pre-fix base's createGroupMembers (ignored).
    // MSGR-33.8-DESKTOP: `dialog.shots` (when set) is the profile flag reader main.ts passes as `() => profiles` (absent = nobody).
    shots: () => dialog.shots ?? null,
    lane: () => (dialog.laneDown ? null : dialog.lane ?? f.messages.pinLane()), history: () => dialog.history ?? f.h.search, now: () => f.h.clock.now, timer });
  // MSGR-33.5-DESKTOP: the disband service exactly as main.ts composes it (the same relay client with the wipe's observer, the message
  // path's lane, the production own-device sessions and key-bundle fetch, delivery's sendNow, the initial sync's lane, THE wipe); only its
  // timer port is the scenario's own (`dialog.disbandTimers`: armed here, fired only by advanceDisband() once due).
  const disbandTimer = (fn, ms) => { const t = { at: f.h.clock.now + ms, ms, fn, cancelled: false }; dialog.disbandTimers.push(t); return () => { t.cancelled = true; }; };
  const wipe = { wipe: (id) => dialog.wipeDown ? Promise.resolve('unavailable') : f.groupWipe.wipe(id) };
  const disbander = disbandSendModule.createGroupDisbander?.({ store: () => f.h.store(), context: () => f.h.context(), chats: () => f.h.chats, wipe,
    exclusive: (work) => f.h.sync.exclusive(work), client: () => httpsGroups(f.h.http, auth, gone, f.seenGroup), lane: () => (dialog.laneDown ? null : f.messages.pinLane()),
    sessions: syncSessions, fetchBundle: httpsKeyBundle(f.h.http), send: (input) => f.messages.storyLane().send(input), timer: disbandTimer }) ?? null;
  const disbandHandlers = disbander && disbandBoundaryModule.groupDisbandBoundary ? disbandBoundaryModule.groupDisbandBoundary(() => disbander) : {};
  const handlers = Object.freeze({ ...f.handlers, ...groupsBoundary(() => groups), ...groupMembersBoundary(() => members), ...disbandHandlers });
  const responses = [];
  const call = async (channel, payload = {}, senderUrl = entrypoint) => {
    const answer = await dispatchCapability(handlers, { senderUrl, entrypoint, channel, payload });
    responses.push(JSON.stringify(answer));
    return answer;
  };
  return { groups, members, disbander, handlers, call, responses };
}

/** `options` go to the message fixture (MSGR-33.14-DESKTOP: `extraMembers: 1` is a group member who has no direct chat). */
export async function groupsFixture(options) {
  const f = await messagesFixture(options);
  const own = f.h.ctx.aci, relay = groupRelay(f, { own, accounts: [alice, bob] });
  const synced = readApplied(f.h.store()).groups.find((g) => g.groupId === bookClub);
  relay.seed(bookClub, { revision: synced.revision, members: synced.members, permissions: synced.permissions,
    stateCiphertext: sealGroupState({ name: 'Book club', description: 'Tuesdays', timerSeconds: synced.timerSeconds, avatarAttachmentId: null }, bookClubKey).toString('base64') });
  const files = await mkdtemp(join(tmpdir(), 'msgr-groups-')), exits = [];
  const media = createMediaDecoder(() => {
    const cp = fork(new URL('../attachments/worker-host.mjs', import.meta.url), ['serve'], { env: mediaWorkerEnv, serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    exits.push(once(cp, 'exit'));
    return utilityChannel({ postMessage: (m) => cp.send(m), on: (name, listener) => cp.on(name, listener), kill: () => cp.kill() });
  });
  const dialog = { next: null, opened: 0, laneDown: false, lane: null, history: null, storeView: null, shots: null, timers: [], disbandTimers: [] };
  const state = { f, ...compose(f, relay, media, dialog) };
  f.h.hooks.groups = () => state.groups; // MSGR-33.11-DESKTOP: the screenshot policy's bounded group-flag refresh calls the group service's info()
  const x = {
    get f() { return state.f; }, get groups() { return state.groups; }, get members() { return state.members; }, get handlers() { return state.handlers; },
    /** MSGR-33.5-DESKTOP: the disband service (null on a pre-fix base). */
    get groupDisbander() { return state.disbander; },
    get responses() { return state.responses; }, relay, dialog, own, call: (...args) => state.call(...args),
    /** Every settled() signal: the group services' own, then the message path's. */
    async settled(name = 'groups settled') {
      await within(state.groups.settled(), `${name}: groups`); await within(state.members.settled(), `${name}: members`);
      if (state.disbander) await within(state.disbander.settled(), `${name}: disband`);
      await state.f.settled(name);
    },
    /** MSGR-33.5-DESKTOP: armed, not yet fired or cancelled disband timers (each own-device send's deadline). */
    disbandTimers: () => dialog.disbandTimers.filter((t) => !t.cancelled),
    /** Moves the controlled clock by `ms` and fires every disband timer now due through its own callback. */
    advanceDisband(ms) {
      state.f.h.clock.now += ms;
      for (const t of dialog.disbandTimers.filter((d) => !d.cancelled && d.at <= state.f.h.clock.now)) { t.cancelled = true; t.fn(); }
    },
    /** Armed, not yet fired or cancelled group-service timers. */
    groupTimers: () => dialog.timers.filter((t) => !t.cancelled),
    /** Moves the controlled clock by `ms` and fires every group-service timer now due through its own callback. */
    advanceGroups(ms) {
      state.f.h.clock.now += ms;
      for (const t of dialog.timers.filter((d) => !d.cancelled && d.at <= state.f.h.clock.now)) { t.cancelled = true; t.fn(); }
    },
    /** The applied (synced or desktop-created) group, or undefined. */
    group: (id) => readApplied(state.f.h.store()).groups.find((g) => g.groupId === id),
    /** The row ref the chat list gives the renderer for `title`. */
    ref: (title) => state.f.ref(title),
    /** The picker's contacts [{name, ref}] (chats.status, then chats.contact per index): Alice Liddell and the untitled Bob ('' name). */
    async contacts() {
      const s = await state.f.call('chats.status'), out = [];
      for (let index = 0; index < s.contacts; index++) { const c = await state.f.call('chats.contact', { index }); out.push({ name: c.name, ref: c.ref }); }
      return out;
    },
    /** A NEWER phone snapshot naming this account `role` in the Book club (editInfo admins), over the production sync path. */
    async bookClubRole(role, extra = 2) {
      const doc = JSON.parse(vector.snapshot);
      for (const g of doc.groups) for (const m of g.members) if (m.aci === vector.ownAci) { m.aci = own; m.role = role; }
      await state.f.h.deliver(await state.f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(doc), 'utf8'), { timestamp: vector.timestamp + extra })));
      await state.f.settled('book club role applied');
      const g = relay.groups.get(bookClub); g.members = g.members.map((m) => (m.aci === own ? { ...m, role } : m));
    },
    /** Puts `bytes` in a real file and makes it the OS dialog's next pick. */
    async choose(name, bytes) { const path = join(files, name); await writeFile(path, bytes); dialog.next = path; return path; },
    /** Quit and relaunch over the same store (message path + group service recomposed; the relay keeps its groups). */
    async relaunch() {
      await state.groups.stop(); await state.members.stop(); await state.disbander?.stop();
      const g = await state.f.relaunch();
      relay.chain(g.h);
      Object.assign(state, { f: g }, compose(g, relay, media, dialog));
      g.h.hooks.groups = () => state.groups;
    },
    async cleanup() {
      try { await state.groups.stop(); await state.members.stop(); await state.disbander?.stop(); media.stop(); await within(Promise.all(exits), 'group media worker exits'); }
      finally { await rm(files, { recursive: true, force: true }); await state.f.cleanup(); }
    },
  };
  return x;
}
