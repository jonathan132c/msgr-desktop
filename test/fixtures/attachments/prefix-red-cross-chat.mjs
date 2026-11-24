// TEST BUILD ONLY (MSGR-14.21-DESKTOP): archive the unmodified base INSIDE this worktree, overlay ONLY the attachment UI
// suite, build the base sources, and run the three cross-chat regressions. Retain a log only if all three fail on the
// intended composer-note assertion; setup errors, missing modules, timeouts and other failures are not pre-fix evidence.
// The controller runs this once; it is not part of npm run check. No production source or retained digest is substituted.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '') || process.argv.length !== 3) {
  process.stderr.write('usage: node test/fixtures/attachments/prefix-red-cross-chat.mjs <base-commit>\n'); process.exit(2);
}
const revision = execFileSync('git', ['rev-parse', `${base}^{commit}`], { cwd: root, encoding: 'utf8', timeout: 30000 }).trim();
const suite = 'test/attachments-ui.test.mjs';
const args = ['--test', '--test-reporter=tap', '--test-timeout=120000', '--test-name-pattern=MSGR-14\\.21 ', suite];
const expected = ['drop', 'paste', 'picker'].map((input) => `MSGR-14.21 ${input}: other-chat refusal and retry recovery`);
// Inside the worktree on purpose (retained/README.md): the base `npm run build` and the symlinked work/node_modules
// resolve modules from this repo, so an os.tmpdir() location is declined; removed in the finally below, and (MSGR-11.168)
// git-ignored as .prefix-red-cross-chat-* so a crashed run never shows as untracked.
const work = await mkdtemp(join(root, '.prefix-red-cross-chat-'));
const redact = (s) => (s ?? '').split(work).join('<base>').split(root).join('<repo>/');
try {
  const archive = join(work, 'base.tar');
  // The base tree carries large retained evidence (screenshots, traces): extraction can exceed 30 s on a loaded host.
  execFileSync('git', ['archive', '--format=tar', '-o', archive, revision], { cwd: root, timeout: 300_000 });
  execFileSync('tar', ['-xf', archive, '-C', work], { cwd: root, timeout: 300_000 });
  await rm(archive);
  await symlink(join(root, 'node_modules'), join(work, 'node_modules'), 'dir');
  await cp(join(root, suite), join(work, suite));
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8', timeout: 600_000 });
  if (build.error || build.signal || build.status !== 0) throw new Error(`base build failed (${build.error?.code ?? build.signal ?? build.status}):\n${redact(build.stdout)}${redact(build.stderr)}`);
  // Never inherit MSGR_RENDERER_SRC pointing at the fixed checkout: every renderer script must come from the archived base.
  const run = spawnSync(process.execPath, args, { cwd: work, encoding: 'utf8', timeout: 900_000,
    env: { ...process.env, MSGR_RENDERER_SRC: join(work, 'src/renderer') } });
  const output = run.stdout ?? '', failures = [...output.matchAll(/^not ok \d+ - (.+)$/gm)];
  const intended = !run.error && !run.signal && run.status === 1 && failures.length === expected.length
    && /^# pass 0$/m.test(output) && /^# fail 3$/m.test(output) && /^# cancelled 0$/m.test(output)
    && failures.every((failure, i) => {
      const block = output.slice(failure.index, failures[i + 1]?.index ?? output.length);
      return failure[1] === expected[i] && /code: 'ERR_ASSERTION'/.test(block) && /operator: 'match'/.test(block)
        && block.includes('MSGR-14.21: unavailable note identifies another chat');
    });
  if (!intended) throw new Error(`expected exactly three other-chat note assertion failures; no retained evidence written (${run.error?.code ?? run.signal ?? run.status}):\n${redact(output)}${redact(run.stderr)}`);
  const header = ['# MSGR-14.21-DESKTOP pre-fix red run: all three cross-chat composer-note assertions failed.',
    `# Base: ${revision} (git archive); ONLY ${suite} overlaid; built with unmodified base production sources.`,
    `# Command: node --test --test-reporter=tap --test-timeout=120000 --test-name-pattern="MSGR-14\\.21 " ${suite} (exit ${run.status})`,
    '# MSGR_RENDERER_SRC=<base>/src/renderer (verbatim archived renderer, not the fixed checkout).',
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute worktree paths redacted.`,
    '# Written by test/fixtures/attachments/prefix-red-cross-chat.mjs; a build failure or timeout does not qualify.', ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/prefix-red-cross-chat.log', import.meta.url), `${header.join('\n')}\n${redact(output)}${redact(run.stderr)}`);
  process.stdout.write('three intended pre-fix assertion failures; wrote test/fixtures/attachments/retained/prefix-red-cross-chat.log\n');
} finally {
  await rm(work, { recursive: true, force: true });
}
