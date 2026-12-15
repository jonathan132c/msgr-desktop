// Pin a feature's channels by NAME, never by position from the end, so appending a channel elsewhere changes no test.
// capabilities.test.mjs keeps the one exact, ordered pin of the whole registry and of the preload allowlist.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The run of `list` (an array, or the capabilities registry's keys) starting at names[0], as long as `names`:
// deepEqual it to `names` to pin a contiguous, ordered run.
export function runOf(list, names) {
  if (!Array.isArray(list)) list = Object.keys(list);
  const i = list.indexOf(names[0]);
  assert.ok(i >= 0, `${names[0]} is listed`);
  return list.slice(i, i + names.length);
}

// The quoted names of src/preload/preload.cjs's frozen channel allowlist, in order.
const source = readFileSync(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
const list = source.match(/const channels = Object\.freeze\((\[[^\]]*\])\);/);
assert.ok(list, 'preload declares its frozen channel list');
export const preloadChannels = Object.freeze(JSON.parse(list[1].replaceAll("'", '"')));
