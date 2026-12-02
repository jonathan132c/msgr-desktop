// TEST BUILD ONLY (MSGR-23.4): production stories.ts with a controlled clock, record store and one-shot timer.
// Disk-failure injection happens at put(), before it commits; every advance waits on the service's own settled signal.
import { createStories, storiesFormat, storiesNamespace, storyRecordId, viewerPolicyCurrent } from '../../../dist/main/stories.js';
import { linkedStateRecordId, mergeSnapshot, syncNamespace } from '../../../dist/main/sync.js';
import { within } from '../settings/settings-ui.mjs';

export function storyState({ seed = [], now = 1_800_000_000_000, titles, members, snapshot } = {}) {
  const records = new Map(), tokens = new Map(), timers = [], writes = [], clock = { now };
  let fail = () => false;
  const store = {
    recordToken(ns, id) {
      const key = `${ns}/${id}`;
      if (!tokens.has(key)) tokens.set(key, Symbol());
      return tokens.get(key);
    },
    get: (ns, id) => structuredClone(records.get(`${ns}/${id}`)),
    ids: (ns) => [...records.keys()].filter((k) => k.startsWith(`${ns}/`)).map((k) => k.slice(ns.length + 1)),
    put: async (ns, id, value) => {
      if (fail(ns, id, value)) throw new Error('controlled story write failure');
      records.set(`${ns}/${id}`, structuredClone(value)); writes.push({ ns, id, value: structuredClone(value) });
      tokens.set(`${ns}/${id}`, Symbol());
    },
  };
  for (const e of seed) records.set(`${storiesNamespace}/${storyRecordId(e.authorAci, e.timestamp)}`, { format: storiesFormat, ...e });
  if (snapshot) records.set(`${syncNamespace}/${linkedStateRecordId}`, mergeSnapshot(null, snapshot,
    { timestamp: now, snapshotId: '5b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e' }));
  const stories = createStories({ store: () => store, now: () => clock.now, titles: titles ? () => titles : undefined, members,
    viewerPolicyCurrent: members ? undefined : () => viewerPolicyCurrent(store), timer: (fn, ms) => {
    const t = { at: clock.now + ms, fn, cancelled: false }; timers.push(t); return () => { t.cancelled = true; };
  } });
  const armed = () => timers.filter((t) => !t.cancelled);
  const advance = async (ms) => {
    clock.now += ms;
    for (const t of armed().filter((t) => t.at <= clock.now)) { t.cancelled = true; t.fn(); }
    await within(stories.settled(), 'story expiry timer settled');
  };
  return { stories, store, clock, writes, armed, advance, failPut: (predicate) => { fail = predicate; } };
}
