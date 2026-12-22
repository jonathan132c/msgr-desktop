// MSGR-27.22-DESKTOP: the conversation header's action buttons (call, timer, search, details) sit one third of the former
// --space-2 apart (8 px / 3, rounded = 3 px), as ONE --ws- value; their 44 px click targets and 20 px icons are untouched.
// Static CSS / markup assertions only; the measured gap in Electron is test/layout/probe.mjs (`headerActions`), re-derived by
// workspace-layout.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const rule = (css, selector) => {
  const match = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `${selector} rule exists`);
  return match[1].replace(/\s+/g, ' ').trim();
};

test('MSGR-27.22 AC1/AC2: the conversation header actions sit one third of the former --space-2 apart, as ONE --ws- value', async () => {
  const tokens = await read('src/renderer/tokens.css'), css = await read('src/renderer/workspace.css');
  const base = Number(tokens.match(/--space-2: (\d+)px;/)?.[1]);
  assert.equal(base, 8, 'the former gap is the --space-2 token');
  const third = Math.round(base / 3);
  assert.equal(third, 3);
  assert.equal(css.match(/--ws-head-action-gap: [^;]+;/g)?.length, 1, 'declared once');
  assert.ok(css.includes(`--ws-head-action-gap: ${third}px;`), 'one third of --space-2, rounded');
  assert.equal(rule(css, '.conversation-actions'), 'display: flex; gap: var(--ws-head-action-gap);');
  const sheets = (await readdir(new URL('../src/renderer/', import.meta.url))).filter((name) => name.endsWith('.css'));
  let selectors = 0;
  for (const name of sheets) selectors += ((await read(`src/renderer/${name}`)).match(/\.conversation-actions\s*[,{]/g) ?? []).length;
  assert.equal(selectors, 1, 'no other sheet or media block restyles the header actions');
  assert.ok(!/\.conversation-actions[^{]*\{[^}]*var\(--space-2\)/.test(css), 'the --space-2 gap is gone');
});

test('MSGR-27.22 AC3: icon and click-target sizes are untouched', async () => {
  const tokens = await read('src/renderer/tokens.css'), css = await read('src/renderer/workspace.css'), html = await read('src/renderer/index.html');
  assert.ok(tokens.includes('--size-control: 44px;'));
  assert.match(rule(css, '.button-icon'), /width: var\(--size-control\); height: var\(--size-control\);/);
  assert.match(rule(css, '.button-accent'), /min-width: var\(--size-control\); height: var\(--size-control\);/);
  assert.match(rule(css, '.conversation-head'), /gap: var\(--space-3\);/);
  const actions = html.match(/<div class="conversation-actions">(.*?)<\/div>/s)?.[1] ?? '';
  const svgs = actions.match(/<svg [^>]*>/g) ?? [];
  assert.equal(svgs.length, 3);
  for (const svg of svgs) assert.match(svg, /width="20" height="20"/);
});

test('MSGR-27.22 AC3: the header actions keep their order', async () => {
  const html = await read('src/renderer/index.html');
  const actions = html.match(/<div class="conversation-actions">(.*?)<\/div>/s)?.[1] ?? '';
  assert.deepEqual([...actions.matchAll(/<button id="([^"]+)"/g)].map((match) => match[1]),
    // MSGR-15.9-DESKTOP's Call control (#call-place) leads; MSGR-15.10-DESKTOP's Video call (#call-video) follows it.
    ['call-place', 'call-video', 'conversation-call', 'conversation-timer-button', 'conversation-search', 'details-toggle']);
});
