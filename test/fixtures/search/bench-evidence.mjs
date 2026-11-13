// Search benchmark evidence contract (MSGR-13.3-DESKTOP), shared by the producer (scripts/search-bench.mjs, `npm run
// bench:search`) and the gate (test/search-bench.test.mjs), the same split as test/probe/evidence.mjs: `npm run check` never
// re-times anything, it verifies the RETAINED per-OS artifact, stamped with a digest over every source that decides what was
// measured. Change one without re-running the bench and the gate goes red. The 500 ms target is the story's PROPOSED,
// unmeasured one: the artifact records whether it was met; a miss is a recorded fact, not a gate failure.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const ticket = 'MSGR-13.3-DESKTOP', schema = 'msgr-search-bench/1';
export const repoRoot = new URL('../../../', import.meta.url);
export const retainedDir = new URL('retained/', import.meta.url);
export const reportName = (platform, arch) => `bench-${platform}-${arch}.json`;
/** The reproducible dataset: a fixed PRNG seed and shape. */
export const dataset = Object.freeze({ seed: 0x13033, messages: 100_000, conversations: 200, vocabulary: 6000, batch: 5000, expiringPercent: 2 });
export const proposedTargetMs = 500, runsPerQuery = 40;
/** The named queries, in order: what each one exercises. */
export const queryNames = Object.freeze(['rare word', 'common word', 'two terms (AND)', 'prefix (2 letters)', 'prefix (4 letters)', 'in-chat scope', 'miss']);
export const benchSources = Object.freeze(['src/main/search.ts', 'src/main/device-store.ts', 'src/main/chats.ts', 'scripts/search-bench.mjs',
  'src/main/profiles.ts', 'src/main/profile-codec.ts', 'src/main/username.ts',
  'test/fixtures/search/bench-evidence.mjs', 'test/fixtures/fake-secret-store.mjs']);

export async function benchDigest(root = repoRoot) {
  const hash = createHash('sha256');
  for (const file of benchSources) {
    const text = (await readFile(new URL(file, root), 'utf8')).replace(/\r\n/g, '\n');
    hash.update(`${file}\0${text.length}\0${text}\0`);
  }
  return hash.digest('hex');
}
/** Nearest-rank percentile of a list of milliseconds. */
export const percentile = (values, p) => { const s = [...values].sort((a, b) => a - b); return s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)] ?? 0; };
