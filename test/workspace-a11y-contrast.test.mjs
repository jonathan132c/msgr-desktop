// MSGR-13.11-DESKTOP: both token themes keep >= 4.5:1 text contrast and the interactive size tokens meet the 32 px (44 px touch) floors,
// asserted over the committed token artifact with design/tokens/validate.mjs (the MSGR-12.3 checks, re-asserted for the accessibility
// criterion with ZERO unevaluated pairs). What this cannot show, named: the PAINTED contrast of workspace text over its real background
// (gradients, translucent layers) in a real window, and OS text scaling, which the existing measured probes (text-size, workspace-layout)
// and docs/manual-tests.md MSGR-13.11 (PENDING, attended) own. tokens.css is generated, so a failing pair is fixed at the board export.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { checkContrast, checkHitTargets, contrastRatio, parseArtifact, resolveColor } from '../design/tokens/validate.mjs';
import { desktopFloor, touchFloor } from './fixtures/a11y/inventory.mjs';

const artifact = parseArtifact(await readFile(new URL('../design/tokens/msgr-tokens.json', import.meta.url), 'utf8'));

for (const mode of ['light', 'dark']) {
  test(`MSGR-13.11 AC2 the ${mode} theme: every text pair is >= 4.5:1, every pair is evaluated, none is skipped`, () => {
    const result = checkContrast(artifact, mode);
    assert.deepEqual(result.unevaluated, [], 'no pair without a value in this theme');
    assert.deepEqual(result.failures, []);
    assert.ok(result.evaluated.length >= 15, `the fifteen canvas pairs (${result.evaluated.length})`);
    for (const pair of result.evaluated) assert.ok(pair.ratio >= 4.5, `${pair.role} ${pair.ratio}`);
  });
}

test('MSGR-13.11 AC2 negative control: a pair below 4.5:1 is a failure, and a missing value is unevaluated, never a pass', () => {
  const worse = structuredClone(artifact);
  worse.color.muted.light = '#9A9A9A'; worse.color.bg.light = '#FFFFFF';
  assert.ok(contrastRatio('#9A9A9A', '#FFFFFF') < 4.5);
  assert.ok(checkContrast(worse, 'light').failures.length > 0);
  const missing = structuredClone(artifact);
  missing.color.text.light = null;
  assert.ok(checkContrast(missing, 'light').unevaluated.length > 0);
});

test('MSGR-13.11 AC2 interactive hit targets: the artifact declares 32 px desktop and 44 px touch minima and every interactive size token meets them', () => {
  assert.equal(artifact.hitTarget.desktop, desktopFloor);
  assert.equal(artifact.hitTarget.touch, touchFloor);
  assert.deepEqual(checkHitTargets(artifact), []);
  const interactive = Object.entries(artifact.size ?? {}).filter(([, t]) => t.interactive === true);
  assert.ok(interactive.length > 0, 'the artifact names interactive sizes');
  for (const [name, token] of interactive) assert.ok(token.value >= desktopFloor, `size.${name} ${token.value}`);
  for (const [name, token] of interactive.filter(([, t]) => (t.platforms ?? []).includes('touch'))) assert.ok(token.value >= touchFloor, `touch size.${name} ${token.value}`);
});

test('MSGR-13.11 AC2 negative control: a 31 px interactive token is reported against the desktop floor, a 43 px touch one against the touch floor', () => {
  const small = structuredClone(artifact);
  small.size = { ...small.size, probe31: { value: 31, interactive: true, platforms: ['desktop'] }, probe43: { value: 43, interactive: true, platforms: ['touch'] } };
  const found = checkHitTargets(small);
  assert.ok(found.some((f) => /probe31: 31px is below the desktop/.test(f)), found.join('\n'));
  assert.ok(found.some((f) => /probe43: 43px is below the touch/.test(f)), found.join('\n'));
});

test('MSGR-13.11 AC2 the pairs the artifact lists are the pairs the workspace paints text with: the page text, muted text and accent ink resolve in both themes', () => {
  for (const name of ['text', 'muted', 'bg', 'surface', 'accent', 'on-accent']) {
    const token = resolveColor(artifact, name);
    for (const mode of ['light', 'dark']) assert.match(token[mode] ?? '', /^#[0-9A-Fa-f]{6}$/, `${name} ${mode}`);
  }
});
