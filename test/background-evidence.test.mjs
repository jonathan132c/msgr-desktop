// MSGR-16.8-DESKTOP: the retained NATIVE observation of the background presence (`npm run background:evidence`: test/probe/background-launcher.mjs, a node
// parent that spawns test/probe/background.mjs under the real Electron and OBSERVES its exit). The report is per host
// (test/fixtures/background/retained/native-<platform>-<arch>.json); a host with no report is evidence INCOMPLETE and named so, never passed. Windows and Linux
// reports exist only when someone runs the script on those hosts. Not a gate input (it needs a window server and the Electron runtime): the behaviour of the
// same composition over a fake Electron is test/background-presence.test.mjs's, and this file only judges what was retained.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const dir = new URL('./fixtures/background/retained/', import.meta.url);
const names = (await readdir(dir).catch(() => [])).filter((n) => /^native-(darwin|win32|linux)-(x64|arm64)\.json$/.test(n)).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, report: JSON.parse(await readFile(new URL(name, dir), 'utf8')) })));
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

for (const [label, host] of [['macOS 13+', /^native-darwin-/], ['Windows 10/11', /^native-win32-/], ['Debian/Ubuntu x64', /^native-linux-x64\.json$/]]) {
  const mine = reports.filter((r) => host.test(r.name));
  test(`MSGR-16.8 native evidence: ${label} has a retained background observation`, { todo: mine.length === 0 ? `no retained native report for ${label}: evidence incomplete (run \`npm run background:evidence\` on that host)` : false }, () => {
    assert.ok(mine.length > 0);
  });
}
for (const { name, report } of reports) {
  test(`MSGR-16.8 AC1 ${name}: the real tray, the real menu, the close that did not quit, Open and the Quit the parent observed, each judged separately`, () => {
    assert.equal(name, `native-${report.platform}-${report.arch}.json`);
    assert.equal(report.ticket, 'MSGR-16.8-DESKTOP');
    assert.equal(report.electron, pkg.devDependencies.electron, 'observed on the pinned Electron');
    assert.equal(report.failure, null);
    assert.deepEqual(Object.keys(report.verdicts), ['trayCreated', 'menuLabels', 'badgeSetWhileOpen', 'closeDidNotQuit', 'badgeKeptAfterClose', 'dotShownOnClose', 'openRecreatesOneWindow', 'quitStoppedTheProcess', 'badgeClearedBeforeQuit']);
    assert.deepEqual(Object.entries(report.verdicts).filter(([, ok]) => ok !== true).map(([k]) => k), [], 'every clause held');
    assert.deepEqual(report.observed, { aliveWhenParentChecked: true, exitCode: 0, exitSignal: null }, 'the PARENT saw the process alive after the close and exit 0 after Quit');
  });
}
