// MSGR-17.15-DESKTOP: the shared pins of the capability tests. Not a *.test.mjs file, so node --test does not collect it.
//
// A feature's capability test pins ITS OWN channels: where they sit relative to each other (assertRegistryRun /
// assertPreloadRun anchor on the run's first channel and compare only the run's length), never what comes before or after.
// A channel another feature appends to the registry or to the preload therefore moves nothing this feature's test compares.
// The renderer-facing boundary (the preload's frozen list equals the registry, exactly) is pinned ONCE, by
// assertPreloadIsRegistry, called only from capabilities.test.mjs (capability-pin.test.mjs scans for that). That every channel
// has exactly one owning contract record is assertOwnedOnce: a coverage check, never a hand-ordered copy of the registry.
import assert from 'node:assert/strict';

/** The whole `const channels = Object.freeze([ ... ]);` array of a preload source: its quoted names in order, or null when the
 * list holds anything but quoted names, commas and whitespace (a spread, an identifier, a call), so nothing can ride along. */
export const preloadChannels = (source) => {
  const body = source.match(/const channels = Object\.freeze\(\[([^\]]*)\]\);/)?.[1];
  if (body === undefined || body.replace(/'[a-zA-Z.]+'/g, '').replace(/[\s,]/g, '') !== '') return null;
  return [...body.matchAll(/'([a-zA-Z.]+)'/g)].map((m) => m[1]);
};

function assertRun(keys, run, msg) {
  assert.ok(Array.isArray(run) && run.length > 0, 'a pinned run names at least one channel');
  const at = keys.indexOf(run[0]);
  assert.ok(at >= 0, `${msg ?? 'run'}: ${run[0]} is listed`);
  assert.deepEqual(keys.slice(at, at + run.length), run, msg);
}

/** `run` is listed contiguously and in order in the registry (anchored on its first channel; nothing else is compared). */
export const assertRegistryRun = (capabilities, run, msg) => assertRun(Object.keys(capabilities), run, msg);

/** `run` is listed contiguously and in order in the preload's frozen list, whatever the line wrapping or its neighbours. */
export function assertPreloadRun(source, run, msg) {
  const channels = preloadChannels(source);
  assert.ok(channels, `${msg ?? 'run'}: the preload's frozen list holds only quoted channel names`);
  assertRun(channels, run, msg);
}

/** Ownership coverage, order-independent: every registry channel is owned by exactly ONE of `lists` (each a contract record's
 * channels) and no list names a channel the registry lacks. The caller collects the lists as it reads them, so a feature adds
 * its record without touching a shared line, and neither the registry's order nor the lists' order is compared. */
export function assertOwnedOnce(capabilities, lists) {
  assert.ok(Array.isArray(lists) && lists.length > 0, 'at least one owning list');
  const owners = new Map();
  for (const list of lists) for (const name of list) owners.set(name, (owners.get(name) ?? 0) + 1);
  const keys = Object.keys(capabilities);
  assert.deepEqual(keys.filter((name) => owners.get(name) !== 1).map((name) => `${name} x${owners.get(name) ?? 0}`), [],
    'each registry channel is owned exactly once');
  assert.deepEqual([...owners.keys()].filter((name) => !Object.hasOwn(capabilities, name)), [], 'no owned channel outside the registry');
}

/** THE security-boundary pin: the preload bridges exactly the registry's channels, in order, and nothing else. */
export function assertPreloadIsRegistry(source, capabilities) {
  const channels = preloadChannels(source);
  assert.ok(channels, 'the preload declares a frozen list of quoted channel names only (no spread, identifier or call)');
  assert.deepEqual(channels, Object.keys(capabilities));
}
