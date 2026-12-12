// MSGR-169: acceptance assertions read the actual authored canvas and production artifact/renderer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, mkdtemp, mkdir, writeFile, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkContrast, checkHitTargets, checkProvenance, contrastRatio, parseArtifact, renderThemeCss,
  renderCss, resolveColor, resolveRefs, TokenError } from '../design/tokens/validate.mjs';
import { artifactFromCanvas, assertReleaseReady, canvasPalette, requiredExports } from '../design/tokens/source.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const fixture = async (name) => parseArtifact(await read(`test/fixtures/tokens/${name}.json`));
const artifact = parseArtifact(await read('design/tokens/msgr-tokens.json'));
const manifest = JSON.parse(await read('design/exports/provenance.json'));
const exportsText = Object.fromEntries(await Promise.all(Object.entries(manifest)
  .map(async ([id, e]) => [id, await read(e.file)])));
const contract = await read('contracts/msgr-12-3-desktop.yaml');
const mutate = (fn) => { const a = structuredClone(artifact); fn(a); return a; };

// MSGR-27.16: the palette is the CURRENT DesignSystem artboard's table (export DesignSystemMonochrome), 33 names.
test('AC1: the canonical canvas names, each with literal dark and light values (no aliases or provisional names)', () => {
  const expectedNames = ['bg', 'bg-deep', 'surface', 'surface-2', 'raised', 'line', 'line-strong', 'text', 'muted',
    'accent', 'accent-1', 'accent-2', 'neutral-1', 'neutral-2', 'on-accent', 'accent-soft', 'on-accent-muted', 'accent-hover',
    'recv-1', 'recv-2', 'recv-muted', 'warn', 'warn-1', 'warn-2', 'on-warn', 'warn-soft', 'warn-tint',
    'tint-green', 'tint-orange', 'tint-blue', 'tint-purple', 'ink-blue', 'ink-purple'];
  assert.deepEqual(Object.keys(artifact.color), expectedNames);
  assert.deepEqual(artifact.color, canvasPalette(exportsText.DesignSystemMonochrome));
  for (const token of Object.values(artifact.color)) {
    assert.match(token.dark, /^#[0-9A-F]{6}$/); assert.match(token.light, /^#[0-9A-F]{6}$/);
    assert.equal(token.provisional, undefined); assert.equal(token.ref, undefined);
    assert.equal(token.source.export, 'DesignSystemMonochrome'); assert.equal(token.lightSource.export, 'DesignSystemMonochrome');
  }
  assert.equal(artifact.color.accent.light, '#141A16'); assert.equal(artifact.color.bg.light, '#F7F8F4');
});
test('MSGR-27.16: the palette parser takes more than 24 names, still distinct, and a CSS value it renders differently fails', () => {
  const text = exportsText.DesignSystemMonochrome;
  assert.equal(Object.keys(canvasPalette(text)).length, 33);
  assert.throws(() => canvasPalette(text.replace("['accent-2', ", "['accent-1', ")), /at least 24 distinct named colors/);
  // warn-1 / warn-2 are declared only in the second theme-root block (line 23), which both modes inherit.
  assert.throws(() => canvasPalette(text.replace('--warn-1:#DE2D35;', '--warn-1:#000000;')), /warn-1\.dark: table and CSS disagree/);
  assert.throws(() => canvasPalette(text.replace('--accent-2:#0B0F11;', '--accent-2:#000000;')), /accent-2\.light: table and CSS disagree/);
});
test('MSGR-27.16 AC8: the current DesignSystem artboard is committed byte-exact with its manifest entry, and every colour cites it', () => {
  const e = manifest.DesignSystemMonochrome;
  assert.equal(e.file, 'design/exports/DesignSystem-monochrome.dc.html');
  assert.equal(e.sha256, 'f736a8990acc38a6b8982cadc3629d61ef9d824aeb5d468f32e8b0b25895b954');
  assert.equal(createHash('sha256').update(exportsText.DesignSystemMonochrome).digest('hex'), e.sha256);
  assert.equal(artifact.exports.DesignSystemMonochrome.sha256, e.sha256); assert.match(e.method, /verbatim authored board export/);
  for (const [name, token] of Object.entries(artifact.color)) {
    const line = exportsText.DesignSystemMonochrome.split('\n')[token.source.line - 1];
    assert.ok(line.startsWith(`['${name}', `) && line.includes(token.dark) && line.includes(token.light), `${name} cites its table row`);
  }
  assert.throws(() => assertReleaseReady(mutate((a) => { delete a.exports.DesignSystemMonochrome; }), exportsText), /missing required export DesignSystemMonochrome/);
  assert.throws(() => assertReleaseReady(artifact, { ...exportsText, DesignSystemMonochrome: `${exportsText.DesignSystemMonochrome} ` }), /digest mismatch: DesignSystemMonochrome/);
});
test('MSGR-27.16: accent-fade is a sourced gradient of the two accent stops, rendered per mode and refused when altered', async () => {
  assert.deepEqual(artifact.gradient, { 'accent-fade': { angle: 135, stops: [{ ref: '{color.accent-1}', at: '0%' }, { ref: '{color.accent-2}', at: '100%' }],
    source: { export: 'DesignSystemMonochrome', line: 23 } },
  'warn-fade': { angle: 135, stops: [{ ref: '{color.warn-1}', at: '0%' }, { ref: '{color.warn-2}', at: '100%' }],
    source: { export: 'DesignSystemMonochrome', line: 23 } },
  // MSGR-27.6-DESKTOP: the secondary controls' neutral fade, authored on line 31 of the same export.
  'neutral-fade': { angle: 135, stops: [{ ref: '{color.neutral-1}', at: '0%' }, { ref: '{color.neutral-2}', at: '100%' }],
    source: { export: 'DesignSystemMonochrome', line: 31 } },
  // MSGR-27.15-DESKTOP: the received bubble's recv fade, authored on line 23 beside the accent and warn fades.
  'recv-fade': { angle: 135, stops: [{ ref: '{color.recv-1}', at: '0%' }, { ref: '{color.recv-2}', at: '100%' }],
    source: { export: 'DesignSystemMonochrome', line: 23 } } });
  assert.match(exportsText.DesignSystemMonochrome.split('\n')[30], /--neutral-fade:linear-gradient\(135deg,var\(--neutral-1\) 0%,var\(--neutral-2\) 100%\)/);
  assert.match(exportsText.DesignSystemMonochrome.split('\n')[22], /--recv-fade:linear-gradient\(135deg,var\(--recv-1\) 0%,var\(--recv-2\) 100%\)/);
  assert.match(exportsText.DesignSystemMonochrome.split('\n')[22], /--accent-fade:linear-gradient\(135deg,var\(--accent-1\) 0%,var\(--accent-2\) 100%\)/);
  for (const mode of artifact.modes) {
    assert.match(renderCss(artifact, mode), /\n {2}--color-accent-fade: linear-gradient\(135deg, var\(--color-accent-1\) 0%, var\(--color-accent-2\) 100%\);/);
  }
  const css = await read('src/renderer/tokens.css');
  for (const mode of artifact.modes) assert.match(css, new RegExp(`--${mode}-color-accent-fade: linear-gradient\\(135deg, var\\(--${mode}-color-accent-1\\) 0%, var\\(--${mode}-color-accent-2\\) 100%\\);`));
  assert.ok(resolveRefs(artifact).includes('{color.accent-1}'));
  const angled = mutate((a) => { a.gradient['accent-fade'].angle = 90; });
  assert.throws(() => assertReleaseReady(angled, exportsText), /gradient differs from canonical canvas data/);
  assert.ok(checkProvenance(angled, exportsText).some((s) => s.startsWith('gradient.accent-fade:')));
  assert.throws(() => resolveRefs(mutate((a) => { a.gradient['accent-fade'].stops[1].ref = '{color.accent-3}'; })), /dangling token reference \{color\.accent-3\}/);
  const badStop = await read('test/fixtures/tokens/gradient-bad-stop.json');
  assert.throws(() => parseArtifact(badStop), /gradient\.accent-fade: stop #FFFFFF is not a \{color\.\*\} reference/);
});
test('MSGR-27.16: the destructive confirm paints on-warn on the warn FADE, never on the flat warn text colour', async () => {
  const rule = (await read('src/renderer/link.css')).match(/\.unlink-confirm \{([^}]*)\}/)?.[1] ?? '';
  assert.match(rule, /background: var\(--color-warn-fade\);/); assert.match(rule, /color: var\(--color-on-warn\);/);
  assert.doesNotMatch(rule, /background: var\(--color-warn\);/);
  assert.match(await read('src/renderer/tokens.css'), /--color-warn-fade: linear-gradient\(135deg, var\(--color-warn-1\) 0%, var\(--color-warn-2\) 100%\);/);
  for (const mode of artifact.modes) {
    for (const stop of artifact.gradient['warn-fade'].stops) {
      const ratio = contrastRatio(resolveColor(artifact, 'on-warn')[mode], resolveColor(artifact, stop.ref)[mode]);
      assert.ok(ratio >= 4.5, `${mode} on-warn on ${stop.ref}: ${ratio}`);
    }
  }
  // Why the fade: white on the dark flat warn (#FF6B6B) is about 2.8:1.
  assert.ok(contrastRatio(artifact.color['on-warn'].dark, artifact.color.warn.dark) < 4.5);
});
test('AC1: semver, three sourced font families and exact source-derived radii and spacing', () => {
  assert.match(artifact.version, /^\d+\.\d+\.\d+$/); assert.deepEqual(artifact.modes, ['dark', 'light']);
  assert.deepEqual(Object.values(artifact.font).map((f) => f.family), ['Bricolage Grotesque', 'Hanken Grotesk', 'JetBrains Mono']);
  assert.deepEqual(artifact.radius.scale, [12, 14, 16, 18, 22, 28]);
  assert.deepEqual(artifact.spacing.scale, [4, 8, 12, 16, 20, 24]);
  assert.deepEqual(checkProvenance(artifact, exportsText), []);
  assert.deepEqual(artifactFromCanvas(exportsText, manifest), artifact);
});
test('AC1: the canonical source table and its actual theme CSS must agree', () => {
  assert.throws(() => canvasPalette(exportsText.DesignSystemMonochrome.replace('--bg:#0F1315;', '--bg:#000000;')), /table and CSS disagree/);
});
test('MSGR-19.3: toast dimensions/motion cite the verbatim board export; altered values, missing provenance and drift fail', () => {
  const e = manifest.DesktopInAppNotification;
  assert.equal(createHash('sha256').update(exportsText.DesktopInAppNotification).digest('hex'), e.sha256);
  assert.equal(e.url, 'https://claude.ai/artifact/JFYEPyG36XYffcSr2oavRU');
  assert.match(e.method, /verbatim authored board export/);
  for (const [name, value] of Object.entries({ width: '360px', inset: '16px', gap: '10px', radius: '20px', padding: '14px',
    'avatar-size': '40px', 'avatar-radius': '13px', 'dismiss-size': '32px', 'reply-height': '38px', 'reply-radius': '12px', duration: '260ms' })) {
    assert.equal(artifact.toast[name].value, value);
  }
  assert.throws(() => assertReleaseReady(mutate((a) => { a.toast.width.value = '361px'; }), exportsText), /toast differs/);
  assert.throws(() => assertReleaseReady(mutate((a) => { delete a.toast.duration.source; }), exportsText), /toast differs/);
  assert.throws(() => assertReleaseReady(mutate((a) => { delete a.exports.DesktopInAppNotification; }), exportsText), /missing required export/);
  const noSource = mutate((a) => { delete a.toast.shadow.source; });
  assert.ok(checkProvenance(noSource, exportsText).some((s) => s.includes('toast.shadow: no source')));
});
// Review PRRT_kwDOVVY93c65y2_b / MSGR-16.5-DESKTOP AC2: the OS text size reaches the renderer only as the rem base, so every
// toast font size resolves to rem in every mode block of the generated tokens.css (the artifact keeps the authored px).
test('MSGR-19.3: every toast font size is a rem of tokens.css, from the authored px', async () => {
  const toasts = await read('src/renderer/toasts.css'), css = await read('src/renderer/tokens.css');
  const used = new Set([...toasts.matchAll(/font-size:\s*var\((--toast-[a-z0-9-]+)\)/g)].map((m) => m[1]));
  assert.deepEqual([...used].sort(), ['--toast-body-size', '--toast-now-size']);
  for (const name of used) {
    const values = [...css.matchAll(new RegExp(`${name}: ([^;]+);`, 'g'))].map((m) => m[1]);
    assert.equal(values.length, 3, `${name} in the dark, OS-light and explicit-light blocks`);
    for (const value of values) assert.match(value, /^\d+(\.\d+)?rem$/, `${name}: ${value}`);
  }
  assert.deepEqual([artifact.toast['body-size'].value, artifact.toast['now-size'].value], ['14px', '12px']);
  assert.match(css, /--toast-body-size: 0\.875rem;/); assert.match(css, /--toast-now-size: 0\.75rem;/);
  assert.match(css, /--toast-avatar-size: 40px;/);
});
test('MSGR-21.3: the 15 px motion starting radius is a generated shared token with retained export provenance', async () => {
  assert.deepEqual(artifact.radius.named.control, { value: 15, source: { export: 'DesktopMultiChat', line: 43 } });
  assert.match(exportsText.DesktopMultiChat.split('\n')[42], /aria-label="New message".*border-radius: 15px;/);
  const css = await read('src/renderer/tokens.css');
  assert.equal(css, renderThemeCss(artifact));
  for (const mode of artifact.modes) assert.match(renderCss(artifact, mode), /\n {2}--radius-control: 15px;/);
  const changed = mutate((a) => { a.radius.named.control.value = 16; });
  assert.throws(() => assertReleaseReady(changed, exportsText), /radius differs from canonical canvas data/);
  assert.ok(checkProvenance(changed, exportsText).some((issue) => issue.includes('radius.control: 16px is not on DesktopMultiChat line 43')));
});

for (const id of requiredExports) {
  test(`AC2: ${id} authored export exists with source URL, page and verified digest`, () => {
    const e = manifest[id]; assert.ok(e, id); assert.equal(artifact.exports[id].sha256, e.sha256);
    assert.equal(createHash('sha256').update(exportsText[id]).digest('hex'), e.sha256);
    assert.match(e.url, /^https:\/\/claude.ai\/artifact\/JFYEPyG36XYffcSr2oavRU#page-/);
    assert.equal(e.page, id === 'DesignSystem' ? 'Design system' : 'Desktop');
    assert.equal(e.retrieved, '2026-10-25'); assert.ok(e.method.includes('original authored HTML'));
    assert.match(contract, new RegExp(e.sha256));
  });
}
test('AC2: local artboard links are exported; no named prerequisites remain missing', async () => {
  assert.deepEqual(artifact.prerequisites, []);
  const files = await readdir(new URL('design/exports/', root));
  for (const text of Object.values(exportsText)) {
    for (const [, target] of text.matchAll(/href=["']([A-Za-z]+\.dc\.html)["']/g)) assert.ok(files.includes(target), target);
  }
  assert.match(contract, /prerequisites: \[\]/);
});

test('release refuses missing exports, stale hashes, renamed tokens, null modes, empty contrast and weakened targets', () => {
  const mutations = [
    [(a) => { delete a.exports.DesktopCall; }, /missing required export DesktopCall/],
    [(a) => { a.exports.Desktop.sha256 = '0'.repeat(64); }, /digest mismatch/],
    [(a) => { a.color.renamed = a.color.bg; delete a.color.bg; }, /color differs/],
    [(a) => { a.color.bg.light = null; }, /color differs/],
    [(a) => { a.color.bg.provisional = true; }, /color differs/],
    [(a) => { a.contrastPairs = []; }, /contrastPairs differs/],
    [(a) => { a.hitTarget = { desktop: 1, touch: 1 }; }, /hitTarget differs/],
    [(a) => { a.prerequisites = [{ name: 'missing', status: 'missing' }]; }, /missing design prerequisites/]
  ];
  for (const [fn, message] of mutations) assert.throws(() => assertReleaseReady(mutate(fn), exportsText), message);
  assert.equal(assertReleaseReady(artifact, exportsText), artifact);
});
test('production importer and renderer run successfully and preserve deterministic output', async () => {
  const beforeArtifact = await read('design/tokens/msgr-tokens.json'); const beforeCss = await read('src/renderer/tokens.css');
  for (const script of ['scripts/import-tokens.mjs', 'scripts/render-tokens.mjs']) {
    const result = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(await read('design/tokens/msgr-tokens.json'), beforeArtifact);
  assert.equal(await read('src/renderer/tokens.css'), beforeCss);
});
test('the production renderer exits nonzero before overwriting CSS when real input lacks a light value', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-token-release-'));
  try {
    for (const path of ['scripts', 'design/tokens', 'design/exports', 'src/renderer']) await mkdir(join(dir, path), { recursive: true });
    for (const path of ['scripts/render-tokens.mjs', 'design/tokens/source.mjs', 'design/tokens/validate.mjs']) {
      await copyFile(new URL(path, root), join(dir, path));
    }
    for (const [id, entry] of Object.entries(artifact.exports)) await writeFile(join(dir, entry.file), exportsText[id]);
    await writeFile(join(dir, 'design/tokens/msgr-tokens.json'), JSON.stringify(mutate((a) => { a.color.bg.light = null; })));
    const css = join(dir, 'src/renderer/tokens.css'); await writeFile(css, 'last known valid CSS');
    const result = spawnSync(process.execPath, [join(dir, 'scripts/render-tokens.mjs')], { encoding: 'utf8' });
    assert.equal(result.status, 1); assert.match(result.stderr, /color differs from canonical canvas data/);
    assert.equal(await readFile(css, 'utf8'), 'last known valid CSS');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('reference validation rejects dangling refs and cycles; malformed data names its error', async () => {
  assert.ok(resolveRefs(artifact).length > 0);
  assert.equal(resolveColor(artifact, '{color.accent}').dark, '#F2F4F1');
  assert.throws(() => resolveRefs(awaitedDangling), /dangling token reference/);
  const cyclic = mutate((a) => { a.color.bg = { ref: '{color.text}' }; a.color.text = { ref: '{color.bg}' }; });
  assert.throws(() => resolveRefs(cyclic), TokenError);
  assert.throws(() => parseArtifact({ ...artifact, version: '1' }), /version must be semver/);
  assert.throws(() => parseArtifact({ ...artifact, format: 'other' }), /format must be/);
  assert.throws(() => parseArtifact({ ...artifact, color: { bg: { dark: 'red', light: null } } }), /color\.bg\.dark/);
});
const awaitedDangling = await fixture('dangling-ref');
test('unsourced light values and false line citations are rejected', async () => {
  assert.deepEqual(checkProvenance(await fixture('unsourced-light'), exportsText), ['color.bg.light: #FFFFFF has no light-mode provenance']);
  assert.ok(checkProvenance(mutate((a) => { a.color.bg.dark = '#123456'; }), exportsText)[0].includes('is not on DesignSystemMonochrome line'));
});
test('contrast uses unrounded WCAG values and rejects the pair immediately below 4.5', async () => {
  assert.equal(contrastRatio('#000000', '#FFFFFF'), 21);
  const below = checkContrast(await fixture('contrast-below'), 'dark'); assert.equal(below.failures.length, 1);
  assert.ok(below.failures[0].ratio > 4.47 && below.failures[0].ratio < 4.5);
  const at = checkContrast(await fixture('contrast-at'), 'dark'); assert.equal(at.failures.length, 0); assert.equal(at.evaluated.length, 1);
});
for (const mode of ['dark', 'light']) {
  // MSGR-27.16: the current artboard's seven single-colour rows, its two `on fade` rows each checked on BOTH accent stops
  // and its `on-warn on warn fade` row on BOTH warn stops (the destructive button's fill; white on-warn on the flat warn
  // text colour fails, so that pair is not the button's). MSGR-27.15: `recv-muted on recv fade` adds both recv stops (15).
  test(`AC3: ${mode} evaluates all fifteen canvas text pairs at >=4.5:1`, () => {
    const result = checkContrast(artifact, mode);
    assert.deepEqual(result.unevaluated, []); assert.equal(result.evaluated.length, 15); assert.deepEqual(result.failures, []);
    for (const role of ['on-accent on accent-1', 'on-accent on accent-2', 'on-accent-muted on accent-1', 'on-accent-muted on accent-2',
      'on-warn on warn-1', 'on-warn on warn-2', 'recv-muted on recv-1', 'recv-muted on recv-2']) {
      assert.ok(result.evaluated.some((p) => p.role === role), role);
    }
  });
}
test('rendering refuses incomplete or unknown themes', () => {
  const incomplete = mutate((a) => { a.color.bg.light = null; });
  assert.throws(() => renderCss(incomplete, 'light'), /color.bg.light: missing value/);
  assert.throws(() => renderCss(artifact, 'unknown'), /unknown mode/);
  assert.equal(checkContrast(incomplete, 'light').unevaluated.length > 0, true);
});
test('AC3: hit targets enforce 31/32 desktop and 43/44 touch boundaries', async () => {
  assert.deepEqual(checkHitTargets(await fixture('hit-targets')), ['size.desktop-31: 31px is below the desktop hit-target minimum of 32px',
    'size.touch-43: 43px is below the touch hit-target minimum of 44px']);
  assert.deepEqual(artifact.hitTarget, { desktop: 32, touch: 44 }); assert.deepEqual(checkHitTargets(artifact), []);
});
test('AC3: production CSS consumes both modes, links before shell.css and keeps the renderer CSP', async () => {
  const css = await read('src/renderer/tokens.css'); assert.equal(css, renderThemeCss(artifact));
  assert.match(css, /@media \(prefers-color-scheme: light\)/);
  assert.match(css, /--color-accent: #F2F4F1/); assert.match(css, /--color-accent: #141A16/);
  const html = await read('dist/renderer/index.html');
  assert.ok(html.indexOf('href="./tokens.css"') >= 0 && html.indexOf('href="./tokens.css"') < html.indexOf('href="./shell.css"'));
  // script-src 'self' admits only the bundled scripts: the update UI (MSGR-16.17-DESKTOP) and the diagnostics consent
  // toggle (MSGR-16.15-DESKTOP); media-src admits bundled sounds and in-memory video blobs; everything else stays 'none'.
  assert.match(html, /content="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'none'; base-uri 'none'; form-action 'none'"/);
  assert.equal(await read('dist/renderer/tokens.css'), css);
  const shell = await read('src/renderer/shell.css');
  assert.doesNotMatch(shell, /#[0-9A-Fa-f]{3,8}\b|rgba?\(|hsla?\(|font-family:(?!\s*var\()/);
  for (const [, name] of shell.matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(css.includes(`${name}: `), name);
});
// MSGR-16.5-DESKTOP AC2: the mode-fixed names (--<mode>-color-<name>) the Appearance previews read are the SAME values the
// mode's own rendering gives --color-<name>, for every colour, so a preview can never drift from the shared tokens.
test('MSGR-16.5 AC2: tokens.css carries every colour of both modes under a mode-fixed name, equal to that mode\'s rendering', async () => {
  const css = await read('src/renderer/tokens.css');
  const decls = (text) => Object.fromEntries([...text.matchAll(/^\s+--([a-z0-9-]+): ([^;]+);/gm)].map((m) => [m[1], m[2]]));
  const fixed = decls(css.slice(css.lastIndexOf('/* Generated')));
  for (const mode of ['dark', 'light']) {
    const own = decls(renderCss(artifact, mode));
    for (const name of Object.keys(artifact.color)) {
      assert.equal(fixed[`${mode}-color-${name}`], own[`color-${name}`].replace(/var\(--color-/, `var(--${mode}-color-`), `${mode} ${name}`);
    }
  }
  assert.equal(fixed['light-color-bg'], '#F7F8F4'); assert.equal(fixed['dark-color-accent'], '#F2F4F1');
});
// MSGR-11.55-DESKTOP: #update-install's author background/color override the UA button:disabled colours, so the
// disabled (update.js sets it while update.install runs) and hover states are styled explicitly, from shared tokens only.
test('the update Install button styles its hover and disabled states with shared tokens only', async () => {
  const shell = await read('src/renderer/shell.css'); const css = await read('src/renderer/tokens.css');
  const rule = (selector) => new RegExp(`(?:^|\\})\\s*${selector.replace(/[()]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'm').exec(shell)?.[1];
  const hover = rule('#update-install:hover:not(:disabled)'), disabled = rule('#update-install:disabled');
  assert.ok(hover, 'a hover rule that never applies to a disabled button'); assert.ok(disabled, 'a disabled rule');
  assert.match(hover, /background:\s*var\(--color-accent-hover\)/);
  assert.match(disabled, /background:\s*var\(/); assert.match(disabled, /(?:^|;)\s*color:\s*var\(/);
  for (const body of [hover, disabled]) {
    for (const [, prop, value] of body.matchAll(/([a-z-]+)\s*:\s*([^;]+)/g)) {
      assert.match(value.trim(), /^var\(--[a-z0-9-]+\)$/, `${prop}: every value is one shared token`);
      assert.ok(css.includes(`${value.trim().slice(4, -1)}: `), value);
    }
  }
});
// MSGR-11.67-DESKTOP (MSGR-16.13-DESKTOP review nit): delivery.js writes the verified notes with textContent into
// #delivery-update-notes, so, as #update-notes, the shipped shell.css keeps their line breaks with white-space: pre-line.
test('MSGR-11.67: the delivery update prompt keeps the signed release notes\' line breaks', async () => {
  const shell = await read('src/renderer/shell.css');
  const rule = (selector) => new RegExp(`(?:^|\\})\\s*${selector}\\s*\\{([^}]*)\\}`, 'm').exec(shell)?.[1];
  for (const selector of ['#update-notes', '#delivery-update-notes']) {
    const body = rule(selector);
    assert.ok(body, `a ${selector} rule`);
    assert.match(body, /white-space:\s*pre-line/, selector);
  }
});
test('AC3: the same mobile import is plain JSON with bare hex, family names and numeric dimensions', () => {
  for (const token of Object.values(artifact.color)) for (const mode of artifact.modes) assert.match(token[mode], /^#[0-9A-F]{6}$/);
  for (const value of [...artifact.radius.scale, ...artifact.spacing.scale]) assert.equal(typeof value, 'number');
  assert.match(contract, /- desktop\n\s*- mobile/); assert.match(contract, /version: 1.0.0/);
});
