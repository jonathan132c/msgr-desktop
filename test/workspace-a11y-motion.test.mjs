// MSGR-13.11-DESKTOP: reduced motion, as a STATIC cascade over every src/renderer/*.css. Each selector that starts an animation (or a
// transition) has a `prefers-reduced-motion: reduce` override that stops it, or is the documented opacity-only fade of MSGR-21.3.
// What this cannot show, named: that the stop is MEASURED in a real window (the shimmer's position, the dots' offset and the press
// transitions under Emulation.setEmulatedMedia, with a no-preference positive control) and the OS Reduce motion toggle itself. Those are
// the layout probe's and docs/manual-tests.md MSGR-13.11's (PENDING, attended), never claimed passed here. press.css's nested rules have
// their own reader (test/press.test.mjs); this suite only requires its reduce block to stop every transition.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

const dir = new URL('../src/renderer/', import.meta.url);
const files = (await readdir(dir)).filter((f) => f.endsWith('.css')).sort();
const sources = Object.fromEntries(await Promise.all(files.map(async (f) => [f, await readFile(new URL(f, dir), 'utf8')])));
const html = await readFile(new URL('index.html', dir), 'utf8');

/** Flat rules of a stylesheet: {selectors[], body, reduce}. @media recurses; @keyframes / @font-face are skipped; nested rules are not parsed. */
function rules(text, reduce = false) {
  const out = []; const css = text.replace(/\/\*[\s\S]*?\*\//g, '');
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    if (css[i] === ';' && css.slice(start, i).trim().startsWith('@')) { start = i + 1; continue; }
    if (css[i] !== '{') continue;
    let depth = 1, j = i + 1;
    while (j < css.length && depth > 0) { if (css[j] === '{') depth++; else if (css[j] === '}') depth--; j++; }
    const prelude = css.slice(start, i).trim(), inner = css.slice(i + 1, j - 1);
    if (prelude.startsWith('@media')) out.push(...rules(inner, reduce || /prefers-reduced-motion:\s*reduce/.test(prelude)));
    else if (!prelude.startsWith('@') && !inner.includes('{')) out.push({ selectors: prelude.split(',').map((s) => s.replace(/\s+/g, ' ').trim()), body: inner, reduce });
    start = j; i = j - 1;
  }
  return out;
}
const declared = (body, prop) => [...body.matchAll(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`, 'g'))].map((m) => m[1].trim());
const starts = (body) => [...declared(body, 'animation'), ...declared(body, 'animation-name')].some((v) => !/^none\b/.test(v));
const stops = (body) => [...declared(body, 'animation'), ...declared(body, 'animation-name')].some((v) => /^none\b/.test(v));
const fadeOnly = (body) => declared(body, 'animation').some((v) => /^fade-only\b/.test(v));

/** Every animation-starting selector with no reduce-block stop anywhere in `sheets`. */
function unstopped(sheets) {
  const all = Object.entries(sheets).filter(([f]) => f !== 'press.css').flatMap(([file, text]) => rules(text).map((r) => ({ ...r, file })));
  const reduceStops = new Set(all.filter((r) => r.reduce && (stops(r.body) || fadeOnly(r.body))).flatMap((r) => r.selectors));
  const found = [];
  for (const r of all.filter((x) => !x.reduce && starts(x.body))) for (const s of r.selectors) if (!reduceStops.has(s)) found.push(`${r.file}: ${s}`);
  return found;
}

test('MSGR-13.11 AC2 every animation of the workspace stops (or fades by opacity only) under prefers-reduced-motion: reduce', () => {
  assert.deepEqual(unstopped(sources), []);
});

test('MSGR-13.11 AC2 the typing row stops in every form: shimmer, dots, the swap-in and the exit that slid 6 px (#typing[data-out], the new stop)', () => {
  const all = Object.entries(sources).flatMap(([file, text]) => rules(text).map((r) => ({ ...r, file })));
  const stopFor = (selector) => all.filter((r) => r.reduce && r.selectors.includes(selector));
  for (const selector of ['.typing-text', '.typing-dot', '.swap-in', '#transcript > .msg[data-arrived]']) assert.ok(stopFor(selector).some((r) => stops(r.body)), selector);
  const out = stopFor('#typing[data-out]');
  assert.equal(out.length, 1, 'one reduce rule');
  assert.equal(out[0].file, 'a11y.css', 'in the ONE accessibility style file');
  assert.ok(stops(out[0].body), 'animation: none');
  assert.match(out[0].body, /opacity:\s*0\b/, 'it ends in the exit\'s end state at once, invisible, with no movement');
  assert.doesNotMatch(out[0].body, /transform/, 'and moves nothing');
});

test('MSGR-13.11 AC2 the documented reduced form of an arrival is opacity only: the fade-only keyframes animate nothing else', () => {
  const key = sources['workspace.css'].match(/@keyframes fade-only \{([^}]*\{[^}]*\})+[^}]*\}/)?.[0] ?? '';
  assert.ok(key.length > 0, 'fade-only keyframes exist');
  assert.match(key, /opacity/); assert.doesNotMatch(key, /transform|translate|scale|max-height|top|left|inset/);
  const fades = rules(sources['workspace.css']).filter((r) => r.reduce && fadeOnly(r.body)).flatMap((r) => r.selectors);
  assert.deepEqual(fades, ['#transcript > .msg-own[data-arrived]', '#transcript > .msg[data-arrived] > .msg-bubble']);
});

test('MSGR-13.11 AC2 the shared press style stops every transition under reduce, and no other sheet carries a transition', () => {
  const press = sources['press.css'];
  const reduce = press.slice(press.indexOf('prefers-reduced-motion: reduce'));
  assert.ok(press.includes('prefers-reduced-motion: reduce'));
  assert.match(reduce, /transition: none/);
  for (const [file, text] of Object.entries(sources)) {
    if (file === 'press.css') continue;
    const bare = rules(text).filter((r) => !r.reduce && declared(r.body, 'transition').some((v) => !/^none\b|^0s\b/.test(v)));
    assert.deepEqual(bare.map((r) => r.selectors.join(', ')), [], `${file} has no unstopped transition`);
  }
});

test('MSGR-13.11 AC2 negative control: the analysis reports the pre-fix cascade (workspace.css without a11y.css leaves #typing[data-out] animating)', () => {
  const { 'a11y.css': _gone, ...without } = sources;
  assert.deepEqual(unstopped(without), ['workspace.css: #typing[data-out]']);
  assert.deepEqual(unstopped({ ...without, 'x.css': '.x { animation: spin 1s infinite; }' }).sort(), ['workspace.css: #typing[data-out]', 'x.css: .x']);
});

test('MSGR-13.11 AC2 the accessibility sheet is linked after every theme file and just before press.css (which MSGR-27.3 keeps last), so its stop wins at equal specificity', () => {
  const links = [...html.matchAll(/<link rel="stylesheet" href="\.\/([a-z0-9-]+\.css)">/g)].map((m) => m[1]);
  assert.deepEqual(links.slice(-2), ['a11y.css', 'press.css']);
  assert.ok(links.indexOf('a11y.css') > links.indexOf('workspace.css'));
  assert.equal(links.filter((l) => l === 'a11y.css').length, 1);
});

test('MSGR-13.11 AC1 the focus-ring baseline in a11y.css uses the workspace ring tokens only, leaves text fields to their row, and never outranks a control\'s own ring', () => {
  const css = sources['a11y.css'].replace(/\/\*[\s\S]*?\*\//g, '');
  const ring = css.match(/^(:where\([\s\S]*?\)):focus-visible \{([^}]*)\}/m);
  assert.ok(ring, 'a :where(...):focus-visible rule: zero specificity, so every class-selector ring above it wins');
  assert.match(ring[1], /:not\([^)]*input, textarea\)/, 'text fields excluded: the reference row carries their ring');
  assert.match(ring[2], /outline:\s*var\(--ws-focus-ring\) solid var\(--color-accent\)/);
  assert.match(ring[2], /outline-offset:\s*var\(--ws-focus-ring\)/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(|\d+px/, 'no literal colour or length: tokens only');
});
