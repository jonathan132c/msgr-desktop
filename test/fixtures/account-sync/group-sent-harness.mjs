// TEST BUILD ONLY (MSGR-6.20-DESKTOP): the message-path fixture (fixtures/messages/harness.mjs, real libsignal on every end, the real
// encrypted store, search.ts / chats.ts writers, outbox, delivery session, account sync) plus the ONE group the retained msgr-ios
// MSGR-6.19-IOS vector names (0f7a2b8e-..., the "Group key" vector's group), held through the production initial-sync path: the
// phone re-sends a newer snapshot naming it with THIS account an admin member, exactly as messagesHarness does for 44444444-....
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { chunkSnapshot, vector } from '../sync/phone.mjs';
import { messagesFixture } from '../messages/harness.mjs';

const fixture = JSON.parse(await readFile(new URL('./ios-group-sent-sync.json', import.meta.url), 'utf8'));
export const iosGroupVector = Object.freeze({ ...fixture, sha256Actual: createHash('sha256').update(fixture.json).digest('hex') });
export const iosGroupId = JSON.parse(fixture.json).groupId, READING = 'Reading circle';

/** A started message path whose synced state also holds the vector's group as the chat titled READING. */
export async function groupSentFixture(options) {
  const f = await messagesFixture(options);
  const state = JSON.parse(vector.snapshot), own = f.h.ctx.aci;
  const base = state.groups[0], conversation = state.conversations.find((c) => c.kind === 'group');
  state.groups = [{ ...base, groupId: iosGroupId, name: READING, members: [{ aci: own, role: 'admin' }, ...base.members.filter((m) => m.aci !== vector.ownAci)] }];
  state.conversations = [{ ...conversation, id: 'conv-reading-circle', groupId: iosGroupId, title: READING }];
  await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp: vector.timestamp + 2 })));
  await f.settled('vector group held');
  return f;
}
/** Every record the account-state, history, activity and linked-state writers hold, as bytes (a "nothing was written" comparison). */
export const writtenBytes = (f) => JSON.stringify(f.h.puts.filter((p) => p.id === 'account-state' || p.id === 'chat-activity' || p.id === 'linked-state'
  || p.id.startsWith('search-history-')).map((p) => [p.ns, p.id, p.json]));
