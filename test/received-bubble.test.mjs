// MSGR-27.15-DESKTOP: the received bubble rests on the received two-tone fade (--recv-fade, recv-1 to recv-2) with the recv-muted
// timestamp, and the accent surfaces (the sent bubble, the verified-badge seal) keep their WCAG pairs, read from the PRODUCTION
// stylesheets through test/fixtures/tokens/css-cascade.mjs (tokens.css's dark :root, its prefers-color-scheme light block and its
// [data-theme] overrides, resolved through the custom properties in all six System / Light / Dark contexts). Sources only: nothing
// is built and no window is opened (the measured rendering is test/layout/evidence.mjs's emojiOnly rows, re-derived by
// test/workspace-layout.test.mjs). The live System / Light / Dark switch and the reduced-motion press are the unedited
// appearance / press suites. Pre-fix red run retained as fixtures/tokens/retained/msgr-27-15-prefix-red.log
// (fixtures/tokens/prefix-red-msgr-27-15.mjs <base>).
import test from 'node:test';
import assert from 'node:assert/strict';
import { contrastRatio } from '../design/tokens/validate.mjs';
import { loadCascade, norm, resolve } from './fixtures/tokens/css-cascade.mjs';

const root = new URL('../', import.meta.url);
const cascade = await loadCascade(root);
const { contexts, declared, computed, read, tokensCss, sheets } = cascade;
const artifact = JSON.parse(await read('design/tokens/msgr-tokens.json'));
const hex = (ctx, name) => norm(resolve(`var(--color-${name})`, ctx.vars));
const fade = (a, b) => `linear-gradient(135deg,${a} 0%,${b} 100%)`;
const expected = { dark: { bg: fade('#4A5358', '#3E464B'), meta: '#C3CCCB' }, light: { bg: fade('#E4E8E1', '#D5DAD3'), meta: '#4A5451' } };

/** Everything AC1 pins, as a list of failures (empty = green), so the same function judges the real sheets and a broken candidate. */
function bubbleFindings(c) {
  const out = [];
  for (const ctx of c.contexts) {
    const want = expected[ctx.mode];
    const bg = c.computed('workspace.css', '.msg-bubble', 'background', ctx), meta = c.computed('workspace.css', '.msg-bubble .msg-meta', 'color', ctx);
    if (bg !== want.bg) out.push(`${ctx.name}: .msg-bubble background ${bg}`);
    if (meta !== want.meta) out.push(`${ctx.name}: .msg-bubble .msg-meta ${meta}`);
  }
  for (const r of c.componentRules) {
    if (r.context.media || r.file !== 'workspace.css' || !r.selectors.some((s) => s.includes('.msg-bubble'))) continue;
    if (r.decls.some((d) => d.value.includes('--color-neutral-'))) out.push(`${r.file}:${r.line} a .msg-bubble rule still reads a neutral token`);
  }
  return out;
}

test('MSGR-27.15 AC1: a received bubble is the recv fade (dark #4A5358 to #3E464B, light #E4E8E1 to #D5DAD3) with a recv-muted timestamp in every context', () => {
  assert.equal(contexts.length, 6);
  assert.deepEqual(bubbleFindings(cascade), []);
  for (const ctx of contexts) {
    assert.equal(computed('workspace.css', '.msg-bubble', 'background', ctx), expected[ctx.mode].bg, ctx.name);
    assert.equal(computed('workspace.css', '.msg-bubble .msg-meta', 'color', ctx), expected[ctx.mode].meta, ctx.name);
    assert.equal(computed('workspace.css', '.msg-bubble .msg-file-size', 'color', ctx), expected[ctx.mode].meta, `${ctx.name}: file size`);
    assert.equal(computed('workspace.css', '.msg-bubble .msg-file-state', 'color', ctx), expected[ctx.mode].meta, `${ctx.name}: file state`);
  }
  assert.match(declared('workspace.css', '.msg-bubble', 'background').value, /^var\(--color-recv-fade\)$/);
  assert.match(declared('workspace.css', '.msg-bubble .msg-meta', 'color').value, /^var\(--color-recv-muted\)$/);
});

test('MSGR-27.15 AC1: the fade is a generated, sourced token: the artifact names it and tokens.css renders it in every theme block', () => {
  assert.deepEqual(artifact.gradient['recv-fade'], { angle: 135, stops: [{ ref: '{color.recv-1}', at: '0%' }, { ref: '{color.recv-2}', at: '100%' }],
    source: { export: 'DesignSystemMonochrome', line: 23 } });
  assert.equal((tokensCss.match(/^\s*--color-recv-fade: linear-gradient\(135deg, var\(--color-recv-1\) 0%, var\(--color-recv-2\) 100%\);/gm) ?? []).length, 3, 'dark root, OS-light block, explicit light');
  for (const mode of ['dark', 'light']) assert.match(tokensCss, new RegExp(`--${mode}-color-recv-fade: linear-gradient\\(135deg, var\\(--${mode}-color-recv-1\\) 0%, var\\(--${mode}-color-recv-2\\) 100%\\);`));
  for (const [mode, one, two, muted] of [['dark', '#4A5358', '#3E464B', '#C3CCCB'], ['light', '#E4E8E1', '#D5DAD3', '#4A5451']]) {
    assert.equal(artifact.color['recv-1'][mode], one); assert.equal(artifact.color['recv-2'][mode], two); assert.equal(artifact.color['recv-muted'][mode], muted);
  }
});

test('MSGR-27.15 AC1 negative controls: an emoji-only received row stays bubble-less with the page muted time, and the sent bubble stays the accent fade', () => {
  for (const ctx of contexts) {
    assert.equal(computed('workspace.css', '.msg[data-emoji-only] .msg-bubble', 'background', ctx), 'none', ctx.name);
    assert.equal(computed('workspace.css', '.msg[data-emoji-only] .msg-bubble .msg-meta', 'color', ctx), hex(ctx, 'muted'), ctx.name);
    assert.equal(computed('workspace.css', '.msg-own', 'background', ctx), norm(resolve('var(--color-accent-fade)', ctx.vars)), `${ctx.name}: sent bubble`);
    assert.equal(computed('workspace.css', '.msg-own .msg-meta', 'color', ctx), hex(ctx, 'on-accent-muted'), `${ctx.name}: sent meta`);
  }
});

test('MSGR-27.15 AC1 broken candidate: with the bubble put back on the neutral fade, or its timestamp back on muted, the guard goes red', async () => {
  const css = sheets['workspace.css'];
  const neutral = css.replace(/(\.msg-bubble \{[^}]*?)var\(--color-recv-fade\)/, '$1var(--color-neutral-fade)');
  assert.notEqual(neutral, css, 'the mutation applied');
  assert.ok(bubbleFindings(await loadCascade(root, { 'workspace.css': neutral })).length > 0, 'the neutral fade is refused');
  const muted = css.replace('.msg-bubble .msg-meta { color: var(--color-recv-muted); }', '.msg-bubble .msg-meta { color: var(--color-muted); }');
  assert.notEqual(muted, css, 'the mutation applied');
  assert.ok(bubbleFindings(await loadCascade(root, { 'workspace.css': muted })).length > 0, 'the page muted timestamp is refused');
});

// The WCAG matrix over the committed token values, both modes, so the pairs are the ones the fades actually carry.
test('MSGR-27.15 AC2: accent and recv inks meet their ratios on both stops in both themes (18 pairs)', () => {
  assert.deepEqual(artifact.gradient['accent-fade'].stops.map((s) => s.ref), ['{color.accent-1}', '{color.accent-2}'], 'the matrix pins the real accent fade');
  assert.deepEqual(artifact.gradient['recv-fade'].stops.map((s) => s.ref), ['{color.recv-1}', '{color.recv-2}'], 'the matrix pins the real recv fade');
  const pairs = [];
  for (const mode of ['dark', 'light']) {
    const c = (name) => artifact.color[name][mode];
    for (const stop of ['accent-1', 'accent-2']) pairs.push([mode, 'on-accent', stop, 12], [mode, 'on-accent-muted', stop, 4.5]);
    for (const stop of ['recv-1', 'recv-2']) pairs.push([mode, 'recv-muted', stop, 4.5], [mode, 'text', stop, 4.5]);
    pairs.push([mode, 'accent', 'bg', 4.5]);
    for (const [, fg, bg, floor] of pairs.filter((p) => p[0] === mode)) {
      const ratio = contrastRatio(c(fg), c(bg));
      assert.ok(ratio >= floor, `${mode}: ${fg} on ${bg} is ${ratio}, below ${floor}`);
    }
  }
  assert.equal(pairs.length, 18);
  // The import-time check carries the recv pair too, so a regenerated artifact cannot drop it.
  const roles = artifact.contrastPairs.map((p) => p.role);
  assert.ok(roles.includes('recv-muted on recv-1') && roles.includes('recv-muted on recv-2'));
  // A sub-threshold pair is refused by the same ratio check.
  assert.ok(contrastRatio(artifact.color['recv-1'].dark, artifact.color['recv-1'].dark) < 4.5, 'a colour on itself is below 4.5:1');
});

// The verified badge's seal: the accent fade fill, the on-accent check, the page-background ring (verified-badge.css, MSGR-30.3).
function sealFindings(c) {
  const out = [];
  for (const ctx of c.contexts) {
    const want = (prop, sel, token) => { const got = c.computed('verified-badge.css', sel, prop, ctx); if (got !== hex(ctx, token)) out.push(`${ctx.name}: ${sel} ${prop} ${got}`); };
    want('stop-color', '.verified-fade-from', 'accent-1'); want('stop-color', '.verified-fade-to', 'accent-2');
    want('stroke', '.verified-seal', 'bg'); want('stroke', '.verified-check', 'on-accent');
    const fill = c.declared('verified-badge.css', '.verified-seal', 'fill')?.value;
    if (fill !== 'url(#verified-fade)') out.push(`${ctx.name}: seal fill ${fill}`);
  }
  return out;
}
test('MSGR-27.15 AC3: the verified seal is the accent fade (135 degrees), its check on-accent and its ring the page background in every context', async () => {
  assert.deepEqual(sealFindings(cascade), []);
  for (const ctx of contexts) {
    assert.equal(computed('verified-badge.css', '.verified-fade-from', 'stop-color', ctx), artifact.color['accent-1'][ctx.mode], ctx.name);
    assert.equal(computed('verified-badge.css', '.verified-fade-to', 'stop-color', ctx), artifact.color['accent-2'][ctx.mode], ctx.name);
    assert.equal(computed('verified-badge.css', '.verified-seal', 'stroke', ctx), artifact.color.bg[ctx.mode], ctx.name);
    assert.equal(computed('verified-badge.css', '.verified-check', 'stroke', ctx), artifact.color['on-accent'][ctx.mode], ctx.name);
  }
  const js = await read('src/renderer/verified-badge.js');
  assert.match(js, /const fadeId = 'verified-fade'/);
  assert.match(js, /id: fadeId, x1: '0', y1: '0', x2: '1', y2: '1'/, '135 degrees');
  assert.match(js, /node\('stop', \{ class: 'verified-fade-from', offset: '0' \}\), node\('stop', \{ class: 'verified-fade-to', offset: '1' \}\)/);
});
test('MSGR-27.15 AC3 broken candidates: a ring on --color-surface, or the first stop on a neutral token, turns the guard red', async () => {
  const css = sheets['verified-badge.css'];
  for (const [from, to] of [['stroke: var(--color-bg);', 'stroke: var(--color-surface);'], ['stop-color: var(--color-accent-1);', 'stop-color: var(--color-neutral-1);']]) {
    const mutated = css.replace(from, to);
    assert.notEqual(mutated, css, `the mutation ${to} applied`);
    assert.ok(sealFindings(await loadCascade(root, { 'verified-badge.css': mutated })).length > 0, to);
  }
});

// Accent surfaces named by the ticket that already rest on the accent tokens (MSGR-27.16): pinned, not restyled.
test('MSGR-27.15 accent surfaces: the primary button, the sent bubble and the selected chip rest on the accent fade, in every context', () => {
  for (const ctx of contexts) {
    const accentFade = norm(resolve('var(--color-accent-fade)', ctx.vars));
    for (const [file, selector] of [['workspace.css', '.button-accent'], ['workspace.css', '.msg-own'], ['workspace.css', '.chip[aria-pressed="true"]']]) {
      assert.equal(computed(file, selector, 'background', ctx), accentFade, `${ctx.name}: ${selector}`);
    }
    assert.equal(computed('workspace.css', '.msg-own', 'color', ctx), hex(ctx, 'on-accent'), `${ctx.name}: sent text`);
  }
});

// MSGR-11.256-DESKTOP nit 2: an aria-disabled voice action inside a RECEIVED bubble sits on the recv fade, where --color-muted is
// below 4.5:1 (dark recv-1 about 3.2), so it takes --color-recv-muted like the bubble's meta, file size and file state (its border
// follows through currentColor). The sent bubble and the speed select keep --color-muted. Pre-fix red run retained as
// fixtures/tokens/retained/msgr-11-256-prefix-red.log (fixtures/tokens/prefix-red-msgr-11-256.mjs <base>).
const recvVoice = '.msg-bubble .msg-voice .msg-file-action[aria-disabled="true"]', plainVoice = '.msg-voice .msg-file-action[aria-disabled="true"]';
const specificity = (selector) => (selector.match(/\.[\w-]+|\[[^\]]+\]|:[\w-]+/g) ?? []).length; // classes + attributes + pseudo-classes (no ids here)
function voiceInkFindings(c) {
  const out = [];
  for (const ctx of c.contexts) {
    const ink = c.computed('workspace.css', recvVoice, 'color', ctx);
    if (ink !== expected[ctx.mode].meta) out.push(`${ctx.name}: ${recvVoice} color ${ink}`);
  }
  return out;
}

test('MSGR-11.256 N2: an aria-disabled voice action inside a received bubble is recv-muted in every context, at 4.5:1 on both recv stops', () => {
  assert.deepEqual(voiceInkFindings(cascade), []);
  for (const ctx of contexts) {
    const ink = computed('workspace.css', recvVoice, 'color', ctx);
    assert.equal(ink, expected[ctx.mode].meta, ctx.name);
    for (const stop of ['recv-1', 'recv-2']) assert.ok(contrastRatio(ink, hex(ctx, stop)) >= 4.5, `${ctx.name}: ${ink} on ${stop}`);
  }
  // Premise control: the old ink (--color-muted) really is below 4.5:1 on the dark recv-1 stop, so the nit is real.
  assert.ok(contrastRatio(artifact.color.muted.dark, artifact.color['recv-1'].dark) < 4.5, 'muted on dark recv-1 is below 4.5:1');
});

test('MSGR-11.256 N2 cascade: the new rule beats the plain voice-action rule by specificity and by source order', () => {
  const recv = declared('workspace.css', recvVoice, 'color'), plain = declared('workspace.css', plainVoice, 'color');
  assert.ok(recv && plain, 'both rules exist');
  assert.equal(specificity(recvVoice), 4); assert.equal(specificity(plainVoice), 3);
  assert.ok(recv.rule.line > plain.rule.line, 'later in the sheet');
  assert.match(recv.value, /^var\(--color-recv-muted\)$/);
});

test('MSGR-11.256 N2 no-change pins: the plain voice action and the speed select keep --color-muted, no sent-bubble override exists', () => {
  for (const selector of [plainVoice, '.msg-voice-speed[aria-disabled="true"]']) assert.match(declared('workspace.css', selector, 'color').value, /^var\(--color-muted\)$/, selector);
  const own = cascade.componentRules.filter((r) => r.file === 'workspace.css' && !r.context.media && r.selectors.some((s) => s.includes('.msg-own') && s.includes('.msg-file-action') && s.includes('aria-disabled')));
  assert.deepEqual(own.map((r) => r.line), [], 'no .msg-own aria-disabled voice action rule');
  // The speed select is declined (not remapped): it rests on its own flat --color-raised fill, where --color-muted already meets 4.5:1.
  for (const mode of ['dark', 'light']) assert.ok(contrastRatio(artifact.color.muted[mode], artifact.color.raised[mode]) >= 4.5, `${mode}: muted on raised`);
  for (const ctx of contexts) assert.equal(computed('workspace.css', '.msg-voice-speed[aria-disabled="true"]', 'background', ctx), norm(resolve('var(--color-raised)', ctx.vars)), ctx.name);
});

test('MSGR-11.256 N2 broken candidate: with the recv-muted voice rule removed the guard goes red', async () => {
  const css = sheets['workspace.css'];
  const without = css.replace(/^\.msg-bubble \.msg-voice \.msg-file-action\[aria-disabled="true"\] \{[^}]*\}\n/m, '');
  assert.notEqual(without, css, 'the mutation applied');
  assert.ok(voiceInkFindings(await loadCascade(root, { 'workspace.css': without })).length > 0, 'the missing rule is refused');
});
