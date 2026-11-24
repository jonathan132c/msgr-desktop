// TEST BUILD ONLY (MSGR-23.4): production stories.ts with a controlled clock, record store and one-shot timer.
// Disk-failure injection happens at put(), before it commits; every advance waits on the service's own settled signal.
// MSGR-11.165-DESKTOP: recordToken() as device-store.ts's (stable until that record commits), and reads(ns, id) counts get()s.
import { createStories, storiesFormat, storiesNamespace, storyRecordId } from '../../../dist/main/stories.js';
import { within } from '../settings/settings-ui.mjs';

export function storyState({ seed = [], now = 1_800_000_000_000, titles } = {}) {
  const records = new Map(), tokens = new Map(), gets = new Map(), timers = [], writes = [], clock = { now };
  let fail = () => false;
  const store = {
    get: (ns, id) => { gets.set(`${ns}/${id}`, (gets.get(`${ns}/${id}`) ?? 0) + 1); return structuredClone(records.get(`${ns}/${id}`)); },
    ids: (ns) => [...records.keys()].filter((k) => k.startsWith(`${ns}/`)).map((k) => k.slice(ns.length + 1)),
    recordToken: (ns, id) => { if (!tokens.has(`${ns}/${id}`)) tokens.set(`${ns}/${id}`, Symbol()); return tokens.get(`${ns}/${id}`); },
    put: async (ns, id, value) => {
      if (fail(ns, id, value)) throw new Error('controlled story write failure');
      records.set(`${ns}/${id}`, structuredClone(value)); writes.push({ ns, id, value: structuredClone(value) });
      if (tokens.has(`${ns}/${id}`)) tokens.set(`${ns}/${id}`, Symbol());
    },
  };
  for (const e of seed) records.set(`${storiesNamespace}/${storyRecordId(e.authorAci, e.timestamp)}`, { format: storiesFormat, ...e });
  const stories = createStories({ store: () => store, now: () => clock.now, titles: titles ? () => titles : undefined, timer: (fn, ms) => {
    const t = { at: clock.now + ms, fn, cancelled: false }; timers.push(t); return () => { t.cancelled = true; };
  } });
  const armed = () => timers.filter((t) => !t.cancelled);
  const advance = async (ms) => {
    clock.now += ms;
    for (const t of armed().filter((t) => t.at <= clock.now)) { t.cancelled = true; t.fn(); }
    await within(stories.settled(), 'story expiry timer settled');
  };
  const reads = (ns, id) => gets.get(`${ns}/${id}`) ?? 0;
  return { stories, store, clock, writes, armed, advance, reads, failPut: (predicate) => { fail = predicate; } };
}
