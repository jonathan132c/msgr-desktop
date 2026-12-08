// The delivery lane's PR review leaves bulk retained evidence out of the reviewed diff (the MSGR board's
// repos.DESKTOP.prReview.pathIgnoreGlobs: test/fixtures/*/retained/*.{tap,png,log}, the voice-notes and profile retained
// JSON, and test/*/reports/*.{json,png}; bench and latency JSON stay reviewed, since a regression shows there as met: false),
// because a ticket's evidence is tens of thousands of lines and its correctness is pinned by the freshness tests, not read
// by a reviewer. That is only safe while nothing executable or configuration-bearing can sit on those paths, so this pins
// it: every file under an evidence root is a plain, non-executable data file of an evidence type. A script, a symlink, an
// executable bit or a package.json/tsconfig planted there would otherwise ship unreviewed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
// Any retained/ or reports/ directory under test/: a superset of what the board's fnmatch globs (where * crosses /) can match.
export const evidenceRoot = /^test\/(.+\/)?(retained|reports)\//;
export const evidenceTypes = /\.(tap|json|png|log|md)$/;
export const configNames = /(^|\/)(package\.json|tsconfig[^/]*\.json|jsconfig\.json)$/;

/** Problems with one `git ls-files -s` row (mode, path), or null when it is a plain evidence data file. */
export function evidenceProblem(mode, path) {
  if (!evidenceRoot.test(path)) return null;
  if (mode !== '100644') return `${path}: mode ${mode} (only plain, non-executable files may sit under an evidence root)`;
  if (configNames.test(path)) return `${path}: a package/tsconfig file under an evidence root would change how code builds or runs`;
  if (!evidenceTypes.test(path)) return `${path}: not an evidence type (.tap .json .png .log .md); code belongs outside retained/ and reports/`;
  return null;
}

test('every file under an evidence root is a plain evidence data file, so the review lane may leave it out', () => {
  const rows = execFileSync('git', ['ls-files', '-s', '-z', '--', 'test'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0').filter(Boolean).map((row) => { const [meta, path] = row.split('\t'); return [meta.split(' ')[0], path]; });
  assert.ok(rows.some(([, path]) => evidenceRoot.test(path)), 'the evidence roots were found');
  assert.deepEqual(rows.map(([mode, path]) => evidenceProblem(mode, path)).filter(Boolean), []);
});

test('the evidence-root rule refuses scripts, symlinks, executables and build configuration', () => {
  assert.equal(evidenceProblem('100644', 'test/fixtures/profile/retained/0123456789abcdef/cases.json'), null);
  assert.equal(evidenceProblem('100644', 'test/layout/reports/0123456789abcdef/darwin-arm64-1280.png'), null);
  assert.equal(evidenceProblem('100644', 'test/call-media/reports/darwin-arm64.json'), null);
  assert.equal(evidenceProblem('100755', 'src/main/main.ts'), null, 'outside an evidence root, no rule applies');
  assert.match(evidenceProblem('100644', 'test/fixtures/a/b/retained/deep.mjs'), /not an evidence type/, 'nested roots count too');
  assert.match(evidenceProblem('100644', 'test/fixtures/x/retained/evil.mjs'), /not an evidence type/);
  assert.match(evidenceProblem('100644', 'test/probe/reports/run.sh'), /not an evidence type/);
  assert.match(evidenceProblem('120000', 'test/fixtures/x/retained/link.json'), /mode 120000/);
  assert.match(evidenceProblem('100755', 'test/layout/reports/x.json'), /mode 100755/);
  assert.match(evidenceProblem('100644', 'test/fixtures/x/retained/package.json'), /package\/tsconfig/);
  assert.match(evidenceProblem('100644', 'test/probe/reports/0123456789abcdef/tsconfig.build.json'), /package\/tsconfig/);
});

// No app code reads evidence: an import of a JSON under an evidence root would show only the import line to the reviewer.
test('no source under src/ references an evidence root', () => {
  let out = '';
  try { out = execFileSync('git', ['grep', '-l', '-E', '(^|[^a-z-])retained/|/reports/', '--', 'src'], { cwd: root, encoding: 'utf8' }); }
  catch (error) { if (error.status !== 1) throw error; } // git grep exits 1 when nothing matches
  const hits = out.split('\n').filter(Boolean);
  assert.deepEqual(hits, []);
});
