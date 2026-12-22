// MSGR-27.10-DESKTOP: the destructive warn fade and the flat warn text, read from the PRODUCTION stylesheets (the generated
// tokens.css in every System / Light / Dark context, resolved by hand through the custom properties; the measured renderings are
// test/layout/warn-fade.mjs, `npm run layout`). Filled destructive buttons are the 135-degree warn fade (warn-1 to warn-2) with
// on-warn ink (link.css .unlink-confirm, MSGR-27.16); the flat --warn is TEXT only: the destructive menu items. Also the WCAG pairs
// over the committed token values and the source sweep: no flat-warn or raw-red fill in a component sheet.
// Pre-fix red run retained as fixtures/tokens/retained/msgr-27-10-prefix-red.log (fixtures/tokens/prefix-red-msgr-27-10.mjs <base>):
// only the AC3 menu rows and the AC1 named-gap note are red there; the token, contrast, fill-sweep and press rows pin behaviour
// MSGR-27.16 and MSGR-27.6 already shipped, so they are green before this ticket (pins, not this ticket's fix). That log predates
// MSGR-33.8's shots-dot.css, whose flat-warn dot fill this ticket converts to the fade: on a base carrying it the AC4 fill sweep is red too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { contrastRatio } from '../design/tokens/validate.mjs';
import { declsOf, loadCascade, norm, resolve } from './fixtures/tokens/css-cascade.mjs';

const root = new URL('../', import.meta.url);
const { sheets, componentRules, contexts, declared, computed, read } = await loadCascade(root);
const artifact = JSON.parse(await read('design/tokens/msgr-tokens.json'));
const html = await read('src/renderer/index.html');
const nameOf = (ctx) => ctx.name;

const expected = {
  dark: { warn: '#FF6B6B', 'warn-1': '#DE2D35', 'warn-2': '#B01820', 'on-warn': '#FFFFFF' },
  light: { warn: '#C81E28', 'warn-1': '#DE2D35', 'warn-2': '#B01820', 'on-warn': '#FFFFFF' }
};
const fade = 'linear-gradient(135deg,#DE2D35 0%,#B01820 100%)';
const menuDeletes = ['#folder-menu-delete', '#row-menu-delete', '#row-menu-disband', '#quote-menu-delete', '#message-menu-delete'];

test('MSGR-27.10 AC1 token: the warn fade is warn-1 to warn-2 at 135 degrees and on-warn is white, in all six contexts', () => {
  assert.equal(contexts.length, 6);
  for (const ctx of contexts) {
    for (const [name, value] of Object.entries(expected[ctx.mode])) assert.equal(norm(resolve(`var(--color-${name})`, ctx.vars)), value, `${nameOf(ctx)}: --color-${name}`);
    assert.equal(norm(resolve('var(--color-warn-fade)', ctx.vars)), fade, `${nameOf(ctx)}: --color-warn-fade`);
    for (const mode of ['dark', 'light']) assert.equal(norm(resolve(`var(--${mode}-color-warn-fade)`, ctx.vars)), fade, `${nameOf(ctx)}: --${mode}-color-warn-fade`);
  }
  assert.deepEqual(artifact.gradient?.['warn-fade']?.stops?.map((s) => s.ref), ['{color.warn-1}', '{color.warn-2}']);
  assert.equal(artifact.gradient['warn-fade'].angle, 135);
});

test('MSGR-27.10 AC1 named gap: MSGR-15.9-DESKTOP\'s call card ends a call on the warn fade; the workspace markup draws no call bar (it is the call window\'s, MSGR-15.11-DESKTOP, asserted below); link.css names the owners', () => {
  // MSGR-15.9-DESKTOP built the 1:1 call card: its End is the warn fade with on-warn ink. MSGR-15.11-DESKTOP's call bar lives in its own window
  // (call-window.html / call-window.css, measured by the next test), so the workspace's index.html still has none.
  assert.match(html, /<button id="call-end" class="call-button call-end" type="button">End<\/button>/, 'the call card\'s End');
  for (const ctx of contexts) {
    assert.equal(computed('call.css', '.call-end', 'background', ctx), fade, `${nameOf(ctx)}: .call-end fill`);
    assert.equal(computed('call.css', '.call-end', 'color', ctx), expected[ctx.mode]['on-warn'], `${nameOf(ctx)}: .call-end ink`);
  }
  assert.doesNotMatch(html, /call-bar|hand[- ]raised|call-leave|mic-toggle/i, 'no call bar markup');
  for (const [file, css] of Object.entries(sheets)) assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /call-bar|hand-raised|call-leave/, `${file}: no call bar rule`);
  assert.ok(/MSGR-27\.10-DESKTOP[\s\S]*?MSGR-15\.9[\s\S]*?MSGR-15\.11-DESKTOP/.test(sheets['link.css']), 'link.css names the call bar tickets (MSGR-15.9 / 15.11-DESKTOP) that must apply the fade');
});

test('MSGR-15.11 AC2: the call window\'s Leave and its pressed Mute microphone are the warn fade with on-warn ink in every context, never the flat warn; Close and the resting controls are not', async () => {
  const windowHtml = await read('src/renderer/call-window.html');
  assert.match(windowHtml, /<button id="call-leave" class="cw-leave" type="button" aria-label="Leave call">/, 'the shipped Leave call (icon-only, MSGR-11.285-DESKTOP)');
  assert.match(windowHtml, /<button id="call-mute" class="cw-button call-mute" type="button" aria-pressed="false" aria-label="Mute microphone"/, 'the shipped Mute microphone');
  assert.ok(componentRules.some((r) => r.file === 'call-window.css'), 'the sweep below reads call-window.css');
  for (const ctx of contexts) {
    for (const selector of ['.cw-leave', '.cw-button[aria-pressed="true"]']) {
      assert.equal(computed('call-window.css', selector, 'background', ctx), fade, `${nameOf(ctx)}: ${selector} fill`);
      assert.equal(computed('call-window.css', selector, 'color', ctx), expected[ctx.mode]['on-warn'], `${nameOf(ctx)}: ${selector} ink`);
    }
    const neutral = norm(resolve('var(--color-neutral-fade)', ctx.vars));
    assert.equal(computed('call-window.css', '.cw-button', 'background', ctx), neutral, `${nameOf(ctx)}: a resting control rests on the neutral fade`);
    assert.equal(computed('call-window.css', '.call-window[data-state="ended"] .cw-leave', 'background', ctx), neutral, `${nameOf(ctx)}: the ended window's Close is not destructive`);
    assert.equal(computed('call-window.css', '.cw-button:disabled', 'background', ctx), norm(resolve('var(--color-raised)', ctx.vars)), `${nameOf(ctx)}: a disabled control stays flat`);
  }
  const bare = sheets['call-window.css'].replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /var\(--color-warn\)/, 'the flat warn is never used, not even as text, in the call window');
  assert.equal(flatWarnFills(componentRules.filter((r) => r.file === 'call-window.css'), componentRoot).length, 0);
});

test('MSGR-27.10 task 2: every filled destructive button (12 in index.html) is the warn fade with on-warn ink, in every context', () => {
  const buttons = [...html.matchAll(/<button\b[^>]*\bclass="[^"]*\bunlink-confirm\b[^"]*"[^>]*>([^<]*)</g)].map((m) => m[1]);
  // MSGR-15.5-DESKTOP: 'Confirm' is #group-invite-confirm's OK (Reset / Turn off an invite link), which shares the same fill.
  assert.deepEqual(buttons.sort(), ['Block', 'Confirm', 'Delete', 'Delete', 'Delete', 'Disband', 'Disband group', 'Discard', 'Leave', 'Leave group', 'Report', 'Unlink']);
  for (const ctx of contexts) {
    assert.equal(computed('link.css', '.unlink-confirm', 'background', ctx), fade, `${nameOf(ctx)}: .unlink-confirm fill`);
    assert.equal(computed('link.css', '.unlink-confirm', 'color', ctx), expected[ctx.mode]['on-warn'], `${nameOf(ctx)}: .unlink-confirm ink`);
  }
});

test('MSGR-27.10 AC2: white on both fade stops is >= 4.5:1 and the flat warn on the background is >= 4.5:1, in both themes', () => {
  const color = (name, mode) => { const v = artifact.color[name]?.[mode]; assert.match(v ?? '', /^#[0-9A-F]{6}$/, `${name}.${mode}`); return v; };
  const pairs = [];
  for (const mode of ['dark', 'light']) {
    pairs.push([mode, 'on-warn', 'warn-1', 4.5], [mode, 'on-warn', 'warn-2', 4.5], [mode, 'warn', 'bg', 4.5],
      // The destructive menu item's text sits on the menu surface and, hovered or focused, on the raised fill.
      [mode, 'warn', 'surface', 4.5], [mode, 'warn', 'raised', 4.5]);
  }
  assert.equal(pairs.length, 10, 'every pair, both themes');
  for (const [mode, fg, bg, min] of pairs) {
    const ratio = contrastRatio(color(fg, mode), color(bg, mode));
    assert.ok(ratio >= min, `${mode}: ${fg} on ${bg} = ${ratio.toFixed(2)} (needs ${min})`);
  }
  // The boundary is real: white on the FLAT dark warn fails, which is why a fill is the fade; and a lightened stop trips the check.
  assert.ok(contrastRatio('#FFFFFF', color('warn', 'dark')) < 4.5, 'white on the flat dark warn is below 4.5:1');
});

// The destructive menu item the cascade resolves: the winning rule's colour, an ID rule over .folder-menu-item.
const menuColor = (selector, ctx) => computed('workspace.css', selector, 'color', ctx) ?? computed('workspace.css', '.folder-menu-item', 'color', ctx);

test('MSGR-27.10 AC3: the folder menu\'s Delete and every other destructive menu item compute the theme\'s flat --warn text, in every context', () => {
  for (const ctx of contexts) {
    const warn = norm(resolve('var(--color-warn)', ctx.vars));
    assert.equal(warn, expected[ctx.mode].warn);
    for (const selector of menuDeletes) assert.equal(menuColor(selector, ctx), warn, `${nameOf(ctx)}: ${selector} text`);
  }
});

test('MSGR-27.10 AC3: the neutral menu items keep the text colour, Block is not recoloured, and the hover / focus fill is unchanged', () => {
  for (const ctx of contexts) {
    const text = norm(resolve('var(--color-text)', ctx.vars));
    assert.equal(computed('workspace.css', '.folder-menu-item', 'color', ctx), text, `${nameOf(ctx)}: .folder-menu-item`);
    for (const selector of ['#folder-menu-edit', '#row-menu-pin', '#row-menu-block', '#message-menu-edit', '#quote-menu-reply']) {
      assert.equal(menuColor(selector, ctx), text, `${nameOf(ctx)}: ${selector} stays neutral`);
    }
    assert.equal(computed('workspace.css', '.folder-menu-item:hover', 'background', ctx), norm(resolve('var(--color-raised)', ctx.vars)), `${nameOf(ctx)}: hover fill`);
    // Text only: a destructive menu item never gains a fill.
    for (const selector of menuDeletes) assert.equal(declared('workspace.css', selector, 'background'), null, `${selector} declares no fill`);
  }
});

// ---- AC4: the source sweep. ----
const FILL = ['background', 'background-color', 'background-image', 'fill', 'accent-color', 'border-image'];
const keepColour = (name) => /^--(?:(?:dark|light)-)?color-/.test(name);
const flatWarn = /var\(--(?:(?:dark|light)-)?color-warn\)/;
const redNames = /\b(?:red|crimson|firebrick|tomato|darkred|indianred)\b/i;
const reds = ['#FF6B6B', '#C81E28', '#DE2D35', '#B01820', '#FFB199', '#B93A10'];
const RAW_HEX = /#(?:[0-9A-Fa-f]{8}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{3,4})\b/g;
const componentRoot = Object.assign({}, ...componentRules.filter((r) => !r.context.media && !r.context.keyframes && r.selectors.join() === ':root').map(declsOf));

/** Every fill of `rules` that is the FLAT warn token or a named red once resolved through `rootVars` (warn-1 / warn-2 / warn-fade / warn-soft / warn-tint are allowed). */
function flatWarnFills(rules, rootVars) {
  const hits = [];
  for (const rule of rules) {
    for (const d of rule.decls) {
      if (!FILL.includes(d.prop)) continue;
      const value = resolve(d.value, rootVars, keepColour);
      if (flatWarn.test(value) || redNames.test(value)) hits.push([rule.file, rule.context.keyframes ? `@keyframes ${rule.context.keyframes} ${rule.selectors.join(', ')}` : rule.selectors.join(', '), d.prop, d.value]);
    }
  }
  return hits;
}

test('MSGR-27.10 AC4: no component stylesheet fills with the flat --warn or a named red (the search is non-empty and the sweep is not a no-op)', () => {
  assert.ok(componentRules.length > 500, `scanned ${componentRules.length} rules in ${Object.keys(sheets).length} sheets`);
  assert.ok(Object.keys(sheets).includes('link.css') && Object.keys(sheets).includes('workspace.css'));
  assert.deepEqual(flatWarnFills(componentRules, componentRoot), []);
  // The flat warn IS used, as text / border / stroke only, so the search has something to tell apart from a fill.
  const textUses = componentRules.filter((r) => r.decls.some((d) => !FILL.includes(d.prop) && flatWarn.test(d.value)));
  assert.ok(textUses.length >= 5, `flat warn used as text, border or stroke in ${textUses.length} rules`);
  // Planted violations: a flat-warn fill and a named red are each reported once; the fade is not.
  const planted = (decl) => flatWarnFills([{ file: 'x.css', context: {}, selectors: ['.x'], decls: [decl] }], componentRoot);
  assert.equal(planted({ prop: 'background', value: 'var(--color-warn)' }).length, 1);
  assert.equal(planted({ prop: 'background-color', value: 'red' }).length, 1);
  assert.equal(planted({ prop: 'background', value: 'var(--color-warn-fade)' }).length, 0);
  assert.equal(planted({ prop: 'color', value: 'var(--color-warn)' }).length, 0);
});

async function walk(dir) {
  const entries = await readdir(new URL(dir, root), { withFileTypes: true });
  return (await Promise.all(entries.map((e) => (e.isDirectory() ? walk(`${dir}${e.name}/`) : [`${dir}${e.name}`])))).flat();
}
test('MSGR-27.10 AC4: no raw red hex appears in src/ outside the generated tokens.css', async () => {
  const files = (await walk('src/')).filter((f) => /\.(?:ts|js|cjs|css|html)$/.test(f) && f !== 'src/renderer/tokens.css');
  assert.ok(files.includes('src/renderer/workspace.css') && files.includes('src/renderer/link.css') && files.includes('src/renderer/index.html'));
  const found = [];
  for (const file of files) {
    const text = (await read(file)).toUpperCase();
    for (const hex of reds) if (text.includes(hex)) found.push(`${file}: ${hex}`);
  }
  assert.deepEqual(found, []);
  const inline = [...html.matchAll(/style="([^"]*)"/g)].map((m) => m[1]).filter((s) => RAW_HEX.test(s) || redNames.test(s));
  assert.deepEqual(inline, [], 'no inline red style in index.html');
});

test('MSGR-27.10 task 4: the filled destructive buttons are press hosts (.devices-button) and keep their fade layer; the menu items stay no-fill hosts', async () => {
  const flat = (await read('src/renderer/press.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  const hosts = flat.slice(flat.indexOf(':where('), flat.indexOf('{', flat.indexOf(':where(')));
  assert.match(hosts, /\.devices-button\b/, '.devices-button is in press.css\'s host list');
  assert.match(hosts, /\.folder-menu-item\b/, '.folder-menu-item is a host');
  // The no-fill (raised) subset names .folder-menu-item (a menu item has no fill of its own) but never a filled destructive button.
  assert.doesNotMatch(flat, /\.unlink-confirm/, 'press.css never lists .unlink-confirm, so its layer inherits the fade');
});
