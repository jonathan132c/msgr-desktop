// MSGR-16.8-DESKTOP: `npm run background:evidence`. A NODE parent (so the exit of Electron is observed from outside the process that exits) that spawns
// `electron test/probe/background.mjs <report>`, waits for the child's own ALIVE-AFTER-CLOSE signal (the window closed and the process did not quit), checks the
// child has NOT exited, tells it to click Quit, and observes its exit code within a named bound. Judges every clause and retains the report at
// test/fixtures/background/retained/native-<platform>-<arch>.json (no timestamp: the file changes only when an observation does). Exit 1 on any failure.
// Not a gate input and not registered with scripts/source-evidence.mjs (a window server and the Electron runtime are required; Windows / Linux hosts run it
// themselves): test/background-evidence.test.mjs reads the retained report and names a missing one as evidence incomplete.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const electron = require('electron');
const probe = fileURLToPath(new URL('./background.mjs', import.meta.url));
const retained = fileURLToPath(new URL('../fixtures/background/retained/', import.meta.url));
const aliveWithinMs = 60_000, exitWithinMs = 10_000;
const reportFile = join(mkdtempSync(join(tmpdir(), 'msgr-background-report-')), 'report.json');

const child = spawn(electron, [probe, reportFile], { stdio: ['pipe', 'pipe', 'inherit'] });
let exited = null, buffer = '';
const exit = new Promise((resolve) => child.once('exit', (code, signal) => { exited = { code, signal }; resolve(exited); }));
const within = (promise, ms, name) => new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error(`${name}: no signal within ${ms} ms`)), ms); promise.then((v) => { clearTimeout(t); resolve(v); }, reject); });
const alive = new Promise((resolve) => child.stdout.on('data', (chunk) => { buffer += chunk; if (buffer.includes('ALIVE-AFTER-CLOSE')) resolve(true); }));

let failure = null, observed = {};
try {
  await within(Promise.race([alive, exit.then(() => { throw new Error(`the process exited before it signalled (code ${exited.code})`); })]), aliveWithinMs, 'the window closed and the process stayed up');
  observed.aliveWhenParentChecked = exited === null;
  child.stdin.write('quit\n');
  const result = await within(exit, exitWithinMs, 'Quit stopped the process');
  observed.exitCode = result.code; observed.exitSignal = result.signal;
} catch (error) { failure = error.message; child.kill('SIGKILL'); }

let checks = {};
try { checks = JSON.parse(readFileSync(reportFile, 'utf8')).checks; } catch { /* no report: the failure below names it */ }
const labels = (checks.menuItems ?? []).join(' | ');
const verdicts = {
  trayCreated: checks.trayCreated === true,
  menuLabels: labels === 'Open Messenger | separator | Quit Messenger',
  badgeSetWhileOpen: checks.badgeWithWindowOpen === 3,
  closeDidNotQuit: checks.windowAllClosedFired === 1 && checks.quitStartedByClose === false && checks.aliveAfterSecondClose === true && observed.aliveWhenParentChecked === true,
  badgeKeptAfterClose: checks.badgeAfterClose === 3,
  dotShownOnClose: checks.dotSwaps >= 1,
  openRecreatesOneWindow: checks.windowsAfterOpen === 1,
  quitStoppedTheProcess: observed.exitCode === 0 && observed.exitSignal === null && checks.willQuit === 1,
  badgeClearedBeforeQuit: checks.badgeAtBeforeQuit === 0,
};
const ok = failure === null && Object.values(verdicts).every(Boolean);
const report = { ticket: 'MSGR-16.8-DESKTOP', platform: process.platform, arch: process.arch, electron: process.versions.electron ?? JSON.parse(readFileSync(new URL('../../node_modules/electron/package.json', import.meta.url), 'utf8')).version,
  note: 'composeBackground over the real Electron app / Tray / Menu / nativeImage / BrowserWindow; the parent observed the exit. Not main.ts; real tray / menu bar rendering, a real login, and Windows / Linux hosts are attended (docs/manual-tests.md MSGR-16.8).',
  observed, verdicts, failure };
if (ok) {
  mkdirSync(retained, { recursive: true });
  writeFileSync(join(retained, `native-${process.platform}-${process.arch}.json`), `${JSON.stringify(report, null, 2)}\n`);
}
console.log(JSON.stringify(report, null, 2));
process.exitCode = ok ? 0 : 1;
