// Digest-keyed evidence directories. A retained evidence set (the files one producer writes for one sourceDigest) lives
// under <base>/<digest16>/, the first 16 hex characters of that digest, so two PRs that regenerate the same set each ADD a
// directory and git merges them cleanly (fixed paths made every concurrent pair conflict). Producers only ever add: one that
// deleted or rewrote a sibling directory would turn the merge into a rename/rename conflict again. Stale directories are
// removed by scripts/evidence-prune.mjs, in a commit that contains only those deletions.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const git = (args, cwd) => { try { execFileSync('git', args, { cwd, stdio: 'ignore' }); return true; } catch { return false; } };

/** True when `file` (absolute) is evidence main already holds: at origin/main, or, without that ref, tracked in the index. */
export function onMain(file, cwd = repoRoot) {
  const rel = relative(cwd, file).split('\\').join('/');
  return git(['rev-parse', '--verify', '-q', 'origin/main^{commit}'], cwd)
    ? git(['cat-file', '-e', `origin/main:${rel}`], cwd)
    : git(['ls-files', '--error-unmatch', '--', rel], cwd);
}

/** A producer skips a set whose report main already holds: re-running it could only be refused by writeEvidence. */
export const heldByMain = (url, cwd = repoRoot) => existsSync(fileURLToPath(url)) && onMain(fileURLToPath(url), cwd);

/** A report that records a failed or incomplete run (result 'fail', status 'incomplete' or a non-zero exit code). */
export function reportFailed(url) {
  let report;
  try { report = JSON.parse(readFileSync(fileURLToPath(url), 'utf8')); } catch { return false; }
  return report?.result === 'fail' || report?.status === 'incomplete' || (typeof report?.code === 'number' && report.code !== 0);
}

/**
 * Producer side: write one evidence file, write-once against main. A file main already holds for this digest is never
 * rewritten (re-running a producer rewrites timestamps and pixels, and two branches that both rewrite it conflict on a
 * binary — the class this layout exists to remove). A new file, or one only this branch created (a retry), is written.
 * EVIDENCE_OVERWRITE=1 overrides; the normal remedy is new sources, hence a new digest directory.
 */
export async function writeEvidence(url, data, { cwd = repoRoot, env = process.env } = {}) {
  const file = fileURLToPath(url);
  if (env.EVIDENCE_OVERWRITE !== '1' && existsSync(file) && onMain(file, cwd)) {
    throw new Error(`refusing to rewrite ${relative(cwd, file)}: main already holds this digest's evidence and a set is write-once `
      + '(change a digested source for a new directory, or set EVIDENCE_OVERWRITE=1 deliberately)');
  }
  await writeFile(url, data);
}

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
