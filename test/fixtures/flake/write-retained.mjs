// TEST BUILD ONLY (MSGR-14.22-DESKTOP): retains the flake-hunt report. `node test/fixtures/flake/write-retained.mjs [N]` runs
// exactly `bash test/flake_hunt.sh "npm test" N` (default 8; K = the core count: flake_hunt's own default CPU hogs), streams
// its report, and writes it to flake-hunt-<platform>-<arch>.txt here. flake_hunt.sh is report-only (exit 0, stdout only), so
// this writer is how its report is kept. Its row knobs (FLAKE_HUNT_*_RE, documented in flake_hunt.sh) are set for node:test's
// spec output: a `✔` row is green; a `✖` row, a failing test's `test at <file>:<line>:<col>` location and any ENOTEMPTY line
// are red rows, so a red test names its suite file and a late-write removal failure names itself. The writer then checks
// the two named regressions SEPARATELY (test/compose-ui.test.mjs, test/attachments-ui.test.mjs: no red row from that file,
// no ENOTEMPTY row) and appends the verdicts; exit 1 when either is seen. Nothing here is part of `npm run check`.
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { arch, cpus, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const runs = process.argv[2] ?? '8';
if (!/^[1-9][0-9]*$/.test(runs)) { process.stderr.write('usage: node test/fixtures/flake/write-retained.mjs [N]\n'); process.exit(2); }
const command = ['bash', 'test/flake_hunt.sh', 'npm test', runs];
const env = { ...process.env, FLAKE_HUNT_PASS_RE: '^[[:space:]]*✔[[:space:]]+', FLAKE_HUNT_FAIL_RE: '^[[:space:]]*✖[[:space:]]+|^test at |^.*ENOTEMPTY',
  FLAKE_HUNT_TRIM_RE: ' \\([0-9.]+m?s\\)$' };
const started = new Date();
const child = spawn(command[0], command.slice(1), { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] });
let report = '';
child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => { report += chunk; process.stdout.write(chunk); });
const status = await new Promise((resolve) => { child.on('close', (code, signal) => resolve({ code, signal })); });
const lines = report.split('\n');
const finished = lines.some((l) => /^flake_hunt: (no flake was seen|[0-9]+ flaky row)/.test(l)) && !lines.some((l) => l.includes('INTERRUPTED'));
const regression = (file) => {
  const red = lines.filter((l) => /^\s*(FLAKE|SOLID)\b/.test(l) && l.includes(file));
  return { file, red, verdict: !finished ? 'INCOMPLETE (the hunt did not finish)' : red.length ? 'RED' : 'no red row from this suite' };
};
const named = [regression('test/compose-ui.test.mjs'), regression('test/attachments-ui.test.mjs')];
const enotempty = lines.filter((l) => /^\s*(FLAKE|SOLID)/.test(l) && /directory not empty|ENOTEMPTY/.test(l));
const header = ['# MSGR-14.22-DESKTOP retained flake-hunt report.',
  `# Command: ${command.slice(0, 2).join(' ')} "npm test" ${runs}   (exit ${status.code}${status.signal ? `, signal ${status.signal}` : ''}; K = flake_hunt's default, this host's core count)`,
  `# Row knobs: FLAKE_HUNT_PASS_RE='${env.FLAKE_HUNT_PASS_RE}' FLAKE_HUNT_FAIL_RE='${env.FLAKE_HUNT_FAIL_RE}' FLAKE_HUNT_TRIM_RE='${env.FLAKE_HUNT_TRIM_RE}'`,
  `# Host: ${platform()}-${arch()}, ${cpus().length} cores, node ${process.version}. Started ${started.toISOString()}, finished ${new Date().toISOString()}.`,
  '# Written by test/fixtures/flake/write-retained.mjs.', ''];
const verdicts = ['', '# Named regressions (checked separately):',
  ...named.map((n) => `#   ${n.file}: ${n.verdict}${n.red.length ? ` (${n.red.length} row(s): ${n.red.map((l) => l.trim()).join(' | ')})` : ''}`),
  `#   ENOTEMPTY rows (any suite): ${enotempty.length ? enotempty.map((l) => l.trim()).join(' | ') : 'none'}`, ''];
const out = new URL(`flake-hunt-${platform()}-${arch()}.txt`, import.meta.url);
await writeFile(out, `${header.join('\n')}${report.split(root).join('<repo>/')}${verdicts.join('\n')}`);
process.stdout.write(`${verdicts.join('\n')}wrote test/fixtures/flake/${fileURLToPath(out).split('/').pop()}\n`);
if (!finished || named.some((n) => n.red.length) || enotempty.length) process.exit(1);
