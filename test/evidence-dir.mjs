// Digest-keyed evidence directories. A retained evidence set (the files one producer writes for one sourceDigest) lives
// under <base>/<digest16>/, the first 16 hex characters of that digest, so two PRs that regenerate the same set each ADD a
// directory and git merges them cleanly (fixed paths made every concurrent pair conflict). Producers only ever add: one that
// deleted or rewrote a sibling directory would turn the merge into a rename/rename conflict again. Stale directories are
// removed by scripts/evidence-prune.mjs, in a commit that contains only those deletions.
import { mkdir, readFile } from 'node:fs/promises';

export const digestNamePattern = /^[0-9a-f]{16}$/;

/** The directory name for a sourceDigest; refuses anything that is not a hex digest rather than inventing a name. */
export function digestName(digest) {
  if (typeof digest !== 'string' || !/^[0-9a-f]{16,}$/.test(digest)) throw new Error(`not a hex source digest: ${digest}`);
  return digest.slice(0, 16);
}

export const digestDir = (base, digest) => new URL(`${digestName(digest)}/`, base);

/** Producer side: create (never replace or prune) the directory for this digest and return it. */
export async function makeDigestDir(base, digest) {
  const dir = digestDir(base, digest);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** Consumer side: read one text file of the current set, or fail naming the producer to re-run. */
export async function readEvidence(dir, name, producer) {
  try { return await readFile(new URL(name, dir), 'utf8'); } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    throw new Error(`no ${name} for the current sources (${dir.href.split('/').at(-2)}/): re-run \`${producer}\` after changing them`);
  }
}

// MSGR-660: a producer's last step. The report is written FIRST; cleanup is best-effort and never decides the exit code,
// so a temp-dir rm that races Electron (ENOTEMPTY) can neither skip the report nor turn a missing one into exit 0.
// Exits non-zero whenever the report was not written.
export async function finishProbe({ write, cleanup, exit, code = 0 }) {
  let written = false;
  try { await write(); written = true; } catch { /* reported by the exit code below */ }
  try { await cleanup(); } catch (error) { console.error(`probe cleanup left something behind: ${error?.message ?? error}`); }
  exit(written ? code : 1);
}
