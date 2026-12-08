// `npm run lint`: `node --check` over every JavaScript source the repo ships, found by git (tracked plus
// untracked-but-not-ignored), so a new file is covered without editing package.json. The lint script used to be
// one hand-maintained `node --check a && node --check b && ...` chain that every ticket appended to, so parallel
// tickets always conflicted on that one line.
import { execFileSync, execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const dirs = ['src/', 'test/', 'scripts/', 'design/', 'tools/'];
const skipped = /(^|\/)(node_modules|dist|out|build)\//;

/** Repo-relative paths of every .js / .mjs / .cjs file under `dirs` that exists in the worktree. */
export function syntaxFiles() {
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...dirs],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0');
  return [...new Set(listed)].filter((file) => /\.(m|c)?js$/.test(file) && !skipped.test(file)
    && existsSync(root + file)).sort();
}

async function main() {
  const check = promisify(execFile);
  const files = syntaxFiles();
  const failed = [];
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const file = files[next++];
      try {
        await check(process.execPath, ['--check', file], { cwd: root });
      } catch (error) {
        failed.push(`${file}\n${error.stderr || error.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  for (const failure of failed) console.error(failure);
  console.log(`node --check: ${files.length - failed.length}/${files.length} files passed`);
  process.exitCode = failed.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) await main();
