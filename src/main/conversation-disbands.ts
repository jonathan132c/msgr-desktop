import type { ChatActions } from './chat-actions.js';
import type { Chats } from './chats.js';
import { directCutoff, directCutoffId, wipedGroupId } from './conversation-cutoff.js';
import type { DeviceStore } from './device-store.js';
import type { GroupWipe } from './group-wipe.js';
import type { Mailbox } from './outbox.js';
import { readMessagesProgress, writeMessagesProgress, isGroupItem } from './messages-progress.js';
import { isLowerUuid } from './sync-codec.js';
import type { DeviceAuth } from './unlink.js';

const path = '/v1/conversation-disbands';
type Disband = { id: string; kind: 'direct' | 'group'; target: string; cutoff: number };
type Store = Pick<DeviceStore, 'get' | 'put'>;
type Send = (method: 'GET' | 'POST' | 'DELETE', path: string, auth: DeviceAuth, body?: string) =>
  Promise<{ status: number; body: Uint8Array }>;

interface Ports {
  store(): Store | null;
  auth(): DeviceAuth | null;
  ownAci(): string | null;
  chats: Chats;
  actions: ChatActions;
  groups: GroupWipe;
  mailbox: Pick<Mailbox, 'discardDirect'>;
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  send: Send;
}

function decode(value: unknown): Disband {
  if (!value || typeof value !== 'object') throw new Error('disband reply unreadable');
  const { id, kind, target, cutoff } = value as Partial<Disband>;
  if (!isLowerUuid(id) || !isLowerUuid(target) || (kind !== 'direct' && kind !== 'group')
    || typeof cutoff !== 'number' || !Number.isSafeInteger(cutoff) || cutoff < 0) throw new Error('disband reply unreadable');
  return { id, kind, target, cutoff };
}

export function createConversationDisbands(ports: Ports) {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work);
    queue = next.catch(() => undefined);
    return next;
  };
  const applyGroup = async (store: Store, target: string) => {
    await ports.exclusive(() => store.put('inbox', wipedGroupId(target), true));
    if (await ports.groups.wipe(target) === 'unavailable') throw new Error('group wipe unavailable');
  };
  const apply = async (store: Store, event: Disband) => {
    if (event.kind === 'group') return applyGroup(store, event.target);
    await ports.exclusive(async () => {
      if ((directCutoff(store, event.target) ?? -1) >= event.cutoff) return;
      await ports.mailbox.discardDirect(event.target, event.cutoff);
      const progress = readMessagesProgress(store);
      const keep = progress.outbound.filter((item) => isGroupItem(item) || item.peerAci !== event.target || item.timestamp > event.cutoff);
      if (keep.length !== progress.outbound.length) {
        progress.outbound = keep;
        await writeMessagesProgress(store, progress);
      }
      for (const id of ports.chats.directIds(event.target)) await ports.actions.deleteThrough(id, event.cutoff);
      await store.put('inbox', directCutoffId(event.target), event.cutoff);
    });
  };
  const acknowledge = async (auth: DeviceAuth, event: Disband) =>
    (await ports.send('DELETE', `${path}/${event.id}`, auth)).status === 204;

  const targetOf = (ref: string) => {
    const member = ports.chats.members().find((m) => m.row.ref === ref);
    if (member?.row.kind === 'direct' && isLowerUuid(member.aci)) return { kind: 'direct', target: member.aci } as const;
    const group = member?.row.kind === 'group' ? ports.chats.listedChat(ref)?.group : null;
    if (group && group.members.some((m) => m.aci === ports.ownAci() && m.role === 'admin')) return { kind: 'group', target: group.groupId } as const;
    return null;
  };

  return {
    allowed(ref: string): boolean {
      const auth = ports.auth();
      return auth !== null && targetOf(ref) !== null;
    },
    disband: (ref: string) => serial(async () => {
      const auth = ports.auth(), store = ports.store();
      const target = auth ? targetOf(ref) : null;
      if (!store || !auth || !target) return false;
      if (target.kind === 'group') {
        const pending = await ports.send('GET', path, auth);
        if (pending.status !== 200 || ports.store() !== store) return false;
        const response = await ports.send('DELETE', `/v1/groups/${target.target}`, auth);
        if (response.status !== 204 || ports.store() !== store) return false;
        await applyGroup(store, target.target);
        return true;
      }
      const response = await ports.send('POST', `${path}/direct`, auth, JSON.stringify({ peer: target.target }));
      if (response.status !== 200) return false;
      const event = decode(JSON.parse(Buffer.from(response.body).toString('utf8')));
      if (event.kind !== target.kind || event.target !== target.target || ports.store() !== store) return false;
      await apply(store, event);
      await acknowledge(auth, event).catch(() => false);
      return true;
    }),
    sync: () => serial(async () => {
      const auth = ports.auth(), store = ports.store();
      if (!store || !auth) return;
      while (ports.store() === store) {
        const response = await ports.send('GET', path, auth);
        if (response.status !== 200) return;
        const { events } = JSON.parse(Buffer.from(response.body).toString('utf8')) as { events?: unknown };
        if (!Array.isArray(events) || events.length > 100) return;
        for (const value of events) {
          if (ports.store() !== store) return;
          const event = decode(value);
          await apply(store, event);
          if (!await acknowledge(auth, event)) return;
        }
        if (events.length < 100) return;
      }
    }).catch(() => undefined),
    settled: async () => { await queue; },
  };
}
