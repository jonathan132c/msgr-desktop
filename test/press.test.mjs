// MSGR-27.3-DESKTOP: the shared press style, read from the PRODUCTION sources. Every component stylesheet under src/renderer/
// (nested rules expanded) is searched for press rules (the AC3 source search: exactly ONE shared definition, in press.css, for
// buttons, chips, tabs and icon buttons), the definition's geometry / fill / spring / reduced-motion declarations are pinned,
// the entrypoint's wiring is checked, and the keyboard half (src/renderer/press.js, verbatim, in a vm harness:
// fixtures/press/press-ui.mjs) is driven by Space / Enter / pointer / focus events. The rendered press is MEASURED in Electron
// by test/layout/press.mjs (npm run layout) and gated by test/workspace-layout.test.mjs. Pre-fix red run retained as
// fixtures/press/retained/msgr-27-3-prefix-red.log (fixtures/press/prefix-red-msgr-27-3.mjs <base>).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { loadPress } from './fixtures/press/press-ui.mjs';
import { nestedRules, topSplit } from './fixtures/tokens/css-cascade.mjs';
import { cornerRead, edgeBand, neutralFadeImages, pressCaseVerdict, readAt } from './layout/press.mjs';
import { contrastRatio } from '../design/tokens/validate.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const sheetNames = (await readdir(new URL('src/renderer/', root))).filter((f) => f.endsWith('.css') && f !== 'tokens.css').sort();
const sheets = Object.fromEntries(await Promise.all(sheetNames.map(async (f) => [f, await read(`src/renderer/${f}`)])));
const tokensCss = await read('src/renderer/tokens.css');
const html = await read('src/renderer/index.html');
const pressSource = await read('src/renderer/press.js').catch(() => '');

// ---- The shared CSS reader (fixtures/tokens/css-cascade.mjs nestedRules: nested rules expanded, & = the parent's selector list). ----
const all = Object.entries(sheets).flatMap(([file, css]) => nestedRules(css, file));
const press = all.filter((r) => r.file === 'press.css');
// Read tolerantly, so a tree without the definition (the pre-fix base) fails each test on its own instead of the whole file.
const declsOf = (rule) => Object.fromEntries((rule?.decls ?? []).map((d) => [d.prop, d.value]));
const root$ = declsOf(press.find((r) => r.selectors.join() === ':root'));
const host = press.find((r) => r.selectors[0].startsWith(':where(') && !r.nested && !r.media);
const hostList = host ? topSplit(/^:where\((.*)\)$/s.exec(host.selectors[0])[1], ',') : [];
const byNested = (prelude, media = null) => press.find((r) => r.nested === prelude && r.media === media);
const layer = byNested('&::after');
const inertNot = ':not(:disabled, [aria-disabled="true"])'; // MSGR-11.237-DESKTOP nit 1: neither disabled nor aria-disabled="true"
const held = byNested(`&:is(:active, [data-pressed="true"])${inertNot}::after`);
const ghost = press.find((r) => r.nested?.startsWith('&:where(') && !r.media);
const ghostList = ghost ? topSplit(/^&:where\((.*)\)::after$/s.exec(ghost.nested)[1], ',') : [];
const reduced = byNested('&::after', '@media (prefers-reduced-motion: reduce)');
// MSGR-11.246-DESKTOP nit 1: the no-fill hosts it adds to the --raised list (after '.folder-menu-item'), in list order.
const noFill11246 = ['button.privacy-row', '.story-audience-new', '.settings-switch', '.group-add-tab:not([aria-selected="true"])', '.group-add-remove', '.story-compose-close'];

test('MSGR-27.3 AC3: a source search finds ONE shared press definition, in press.css, for buttons, chips, tabs and icon buttons', async () => {
  const pressRules = all.filter((r) => r.selectors.some((s) => /:active\b|data-pressed/.test(s)));
  assert.deepEqual(pressRules.map((r) => [r.file, r.nested.replace(/\s+/g, ' ')]), [['press.css', `&:is(:active, [data-pressed="true"])${inertNot}::after`],
    ['press.css', `&:where(.chip):is(:active, [data-pressed="true"])${inertNot}`],
    ['press.css', `&:where(.chip[aria-pressed="true"], .chip[aria-selected="true"]):is(:active, [data-pressed="true"])${inertNot}`]],
  'the held layer and the chip ring are the only press rules, all parts of the one definition');
  for (const r of pressRules) assert.ok(r.selectors.length === 1 && r.selectors[0].startsWith(host.selectors[0]) && r.media === null, r.nested);
  for (const [file, css] of Object.entries(sheets)) if (file !== 'press.css') assert.doesNotMatch(css, /:active\b|data-pressed/, `${file} defines no press of its own`);
  // The one definition is one nested rule: the host list appears once and every press part hangs off it.
  assert.equal((sheets['press.css'].match(/:where\(\.button-accent/g) ?? []).length, 1, 'the host list is written once');
  for (const r of [layer, held, ghost, reduced]) assert.ok(r && r.selectors.length === 1 && r.selectors[0].startsWith(host.selectors[0]), 'nested under the one host rule');
  for (const control of ['.button-accent', '.button-icon', '.chip', '.rail-item']) assert.ok(hostList.includes(control), `the definition covers ${control}`);
  // Tabs are the folder tabs: .chip buttons with role=tab (index.html, folders.js).
  assert.match(html, /<button class="chip" type="button" role="tab"/);
  assert.match(await read('src/renderer/folders.js'), /el\('button', 'chip'\);[^\n]*setAttribute\('role', 'tab'\)/);
  for (const control of ['.devices-button', '.onboarding-primary', '.username-change', '.toast-send', '#update-install', '.msg-reply', '.msg-react', '.msg-delete', '.reaction-option'])
    assert.ok(hostList.includes(control), `the definition covers ${control}`);
});

test('MSGR-27.3 AC1: held, the layer is the control\'s border box grown exactly 1px per side with each corner 1px rounder; at rest it is the border box', () => {
  assert.equal(root$['--ps-grow'], '1px');
  assert.deepEqual(declsOf(host), { position: 'relative', isolation: 'isolate' });
  assert.ok(host.selectors[0].startsWith(':where('), 'zero specificity: a control\'s own position (absolute) still wins');
  const rest = declsOf(layer);
  assert.deepEqual([rest.content, rest.position, rest['z-index'], rest['pointer-events'], rest.border, rest['border-radius'], rest.background, rest.opacity],
    ['""', 'absolute', '-1', 'none', 'inherit', 'inherit', 'inherit', '0']);
  const sides = ['bt', 'br', 'bb', 'bl'];
  assert.deepEqual(topSplit(rest.inset.replace(/\s+/g, ' ').replace(/\) calc/g, '),calc'), ','), sides.map((s) => `calc(-1 * var(--ps-${s}, 0px))`));
  const on = declsOf(held);
  assert.equal(on.opacity, '1');
  assert.deepEqual(topSplit(on.inset.replace(/\s+/g, ' ').replace(/\) calc/g, '),calc'), ','), sides.map((s) => `calc(-1 * var(--ps-${s}, 0px) - var(--ps-grow))`));
  for (const [corner, v] of [['top-left', 'rtl'], ['top-right', 'rtr'], ['bottom-right', 'rbr'], ['bottom-left', 'rbl']])
    assert.equal(on[`border-${corner}-radius`], `calc(var(--ps-${v}, 0px) + var(--ps-grow))`);
});

test('MSGR-27.3 AC4: the press changes no control\'s size, padding, margin or focus ring, and no host fill or text colour', () => {
  const forbidden = ['width', 'height', 'min-width', 'min-height', 'max-width', 'padding', 'margin', 'outline', 'outline-offset', 'outline-color', 'box-shadow', 'transform', 'color'];
  for (const r of press.filter((x) => x.selectors.join() !== ':root')) {
    const isLayer = r.selectors.every((s) => s.endsWith('::after')), chipRing = r.nested?.startsWith('&:where(.chip') && r.nested.includes(':active');
    for (const d of r.decls) {
      if (chipRing && d.prop === 'box-shadow') continue; // the chip's 1px ring (outside the box; its outline is untouched)
      assert.ok(!forbidden.includes(d.prop) && !d.prop.startsWith('padding') && !d.prop.startsWith('margin') && !d.prop.startsWith('overflow'), `press.css:${r.line} ${d.prop}`);
      if (!isLayer) assert.ok(!/^background/.test(d.prop), `press.css:${r.line} ${d.prop}: the control keeps its own fill (accent fade, on-accent)`);
    }
  }
  // The accent controls keep their fill: the layer inherits it, and none of them is in the no-fill (raised) subset.
  for (const accent of ['.button-accent', '.onboarding-primary', '.username-change', '.toast-send', '#update-install', '.story-post'])
    assert.ok(hostList.includes(accent) && !ghostList.some((g) => g.startsWith(accent)), `${accent} keeps its accent fade`);
});

test('MSGR-27.3 AC2: a no-fill control (rail icons, ghost and outlined buttons, an unselected chip) shows --raised while held; filled ones show their own fill', () => {
  assert.deepEqual(declsOf(ghost), { background: 'var(--color-raised)' });
  for (const g of ['.rail-item:not([aria-current="page"])', '.onboarding-skip', '.link-new-code', '.msg-reply', '.msg-react', '.msg-delete',
    '.chat-row:not([aria-selected="true"])', '.settings-nav-item:not([aria-current="true"])']) assert.ok(ghostList.includes(g), g);
  // MSGR-27.6-DESKTOP: Multi, the unselected chip and the converted outlined buttons now rest on --color-neutral-fade, so their layer
  // inherits it and they leave the no-fill subset (the reference's .pg::before background: inherit).
  for (const g of ghostList) assert.doesNotMatch(g, /^\.(chip|multi-toggle|devices-button|stories-settings|composer-preview-generate)\b/, `${g} rests on the neutral fade`);
  for (const g of ghostList) assert.ok(hostList.includes(/^(?:button)?[.#][\w-]+/.exec(g)[0]), `${g} is one of the pressed controls`);
  // --color-raised is a theme token: one value per mode block of the generated tokens.css (dark :root, OS-light, explicit light).
  assert.ok((tokensCss.match(/--color-raised: #[0-9A-F]{6};/g) ?? []).length >= 3);
  // Declared after the layer's `background: inherit` at equal (zero) specificity, so it wins for the subset.
  assert.ok(press.indexOf(ghost) > -1 && sheets['press.css'].indexOf('background: var(--color-raised)') > sheets['press.css'].indexOf('background: inherit'));
});

test('MSGR-27.3 AC2: the .button-icon variants that drop the surface fill (chat search, quote cancel, preview remove, contact-profile back) show --raised while held', () => {
  // Each sets background: none on a borderless .button-icon, so the inherited layer would draw nothing at all.
  assert.match(sheets['workspace.css'], /\.chat-search \.button-icon \{ background: none;/);
  assert.match(sheets['workspace.css'], /\.composer-quote-cancel \{ background: none; \}/);
  assert.match(sheets['workspace.css'], /\.composer-preview-remove \{ background: none; \}/);
  assert.match(sheets['contact-profile.css'], /\.cp-back \{[^}]*background: none;/);
  assert.ok(ghostList.includes('.button-icon:where(.chat-search *, .composer-quote-cancel, .composer-preview-remove, .cp-back)'), ghostList.join(' | '));
});

test('MSGR-27.3 AC2: every standalone button is pressed, a no-fill one shows --raised, and the non-interactive profile square never shows a press', () => {
  for (const control of ['.settings-choice', '.privacy-switch', '.pinned-open', '.chat-requests', '.profile-edit-photo']) assert.ok(hostList.includes(control), `the definition covers ${control}`);
  for (const control of ['.privacy-switch', '.pinned-open']) assert.ok(ghostList.includes(control), `${control} has no fill, so it shows --raised`);
  for (const control of ['.settings-choice', '.chat-requests', '.profile-edit-photo']) assert.ok(!ghostList.some((g) => g.startsWith(control)), `${control} keeps its own fill`);
  assert.match(html, /<span id="rail-profile" class="rail-item rail-profile" role="img"/);
  const off = press.find((r) => r.nested?.replace(/\s+/g, ' ') === '&:where(.rail-profile)::after');
  assert.ok(off && off.media === null, 'the profile square (role=img) is neutralised');
  assert.deepEqual(declsOf(off), { display: 'none' });
  assert.ok(press.indexOf(off) > press.indexOf(ghost), 'declared after the raised rule');
});

test('MSGR-27.3 AC2: a held control whose label is on-accent gets a tint of its own label colour, never --raised under on-accent text', () => {
  const tint = press.find((r) => r.nested?.replace(/\s+/g, ' ') === '&:where(.username-copy, .msg-actions, .msg-own .msg-file-action, .msg-own .msg-gif-play)::after');
  assert.ok(tint && tint.media === null, 'the on-accent rule exists');
  assert.match(declsOf(tint).background ?? '', /currentColor/);
  assert.doesNotMatch(declsOf(tint).background ?? '', /--color-raised/);
  assert.ok(press.indexOf(tint) > press.indexOf(ghost), 'declared after the raised rule, so it wins at equal (zero) specificity');
});

test('MSGR-27.3 AC3: the press transition is ~200 ms on an overshooting curve (inset and radius), the fade-in shorter', () => {
  const ms = /^(\d+)ms$/.exec(root$['--ps-press-time']);
  assert.ok(ms && Number(ms[1]) >= 180 && Number(ms[1]) <= 220, root$['--ps-press-time']);
  const curve = /^cubic-bezier\(([^)]*)\)$/.exec(root$['--ps-press-ease']), [, y1, , y2] = curve[1].split(',').map(Number);
  assert.ok(Math.max(y1, y2) > 1, 'a control point above 1 overshoots');
  assert.deepEqual(topSplit(declsOf(layer).transition, ','), ['inset var(--ps-press-time) var(--ps-press-ease)', 'border-radius var(--ps-press-time) var(--ps-press-ease)', 'opacity var(--ps-fade-time)']);
  assert.ok(parseInt(root$['--ps-fade-time'], 10) < Number(ms[1]));
  assert.deepEqual(declsOf(byNested('&:where(.chip)')), { transition: 'box-shadow var(--ps-press-time) var(--ps-press-ease)' }, 'the chip ring springs the same');
});

test('MSGR-27.3 AC3: a held chip (its own clip keeps the layer inside its border) grows by a 1px ring in its border colour: line, accent once selected', () => {
  const ring = (prelude) => declsOf(press.find((r) => r.nested?.replace(/\s+/g, ' ') === prelude))['box-shadow'];
  assert.equal(ring(`&:where(.chip):is(:active, [data-pressed="true"])${inertNot}`), '0 0 0 var(--ps-grow) var(--color-line)');
  assert.equal(ring(`&:where(.chip[aria-pressed="true"], .chip[aria-selected="true"]):is(:active, [data-pressed="true"])${inertNot}`),'0 0 0 var(--ps-grow) var(--color-accent)');
  // Those are the chip's border colours (workspace.css), so the ring is its bordered shape grown, never a new colour.
  assert.match(sheets['workspace.css'], /\.chip \{[^}]*border: var\(--ws-line\) solid var\(--color-line\);[^}]*overflow: hidden;/);
  assert.match(sheets['workspace.css'], /\.chip\[aria-pressed="true"\], \.chip\[aria-selected="true"\] \{ border-color: var\(--color-accent\);/);
});

test('MSGR-27.3 AC2: under prefers-reduced-motion the press has no transition, while the held state itself stays outside the media query', () => {
  assert.deepEqual(declsOf(reduced), { transition: 'none' });
  assert.deepEqual(declsOf(byNested('&:where(.chip)', '@media (prefers-reduced-motion: reduce)')), { transition: 'none' }, 'nor the chip ring');
  assert.equal(held.media, null, 'the held state applies in every motion setting');
  assert.equal(ghost.media, null);
});

test('MSGR-27.6: the measured press band stays >= 12 on every edge of every case; a borderless neutral-fade control\'s top / left edges are read at their corners', () => {
  // ONE threshold, no exception: the band moves >= 12 levels and the pixels beyond it at most 3.
  for (const side of ['top', 'right', 'bottom', 'left']) {
    assert.ok(edgeBand({ side, band: 12, beyond: 3 }), `${side}: 12 / 3 passes`);
    assert.ok(!edgeBand({ side, band: 11, beyond: 0 }), `${side}: 11 levels is no visible band`);
    assert.ok(!edgeBand({ side, band: 6, beyond: 0 }), `${side}: the pale midpoint's 6 levels fail`);
    assert.ok(!edgeBand({ side, band: 40, beyond: 4 }), `${side}: the pixels beyond stay unchanged`);
  }
  const rest = (theme, border = [0, 0, 0, 0], radii = [15, 15, 15, 15]) => ({ border, radii, image: neutralFadeImages[theme] });
  // The icon (borderless, on the fade): top and left are read at the corner, right and bottom at their midpoints, in both themes.
  for (const theme of ['dark', 'light']) {
    assert.ok(cornerRead(rest(theme)));
    assert.deepEqual(['top', 'right', 'bottom', 'left'].map((side) => readAt(rest(theme), side)), ['corner', 'mid', 'mid', 'corner']);
  }
  // Every other control keeps four midpoints: a bordered one (ghost, chip), one off the fade (accent, rail), square corners.
  assert.ok(!cornerRead(rest('light', [1, 1, 1, 1])) && !cornerRead({ ...rest('light'), image: 'none' }) && !cornerRead(rest('light', [0, 0, 0, 0], [0, 0, 0, 0])));
  assert.ok(!cornerRead(null) && ['top', 'left'].every((side) => readAt(rest('light', [1, 1, 1, 1]), side) === 'mid'));
  // pressCaseVerdict requires each reading's `at` to be readAt's, so a pale edge read at its midpoint (or unlabelled) is refused.
  assert.match(pressCaseVerdict.toString(), /edgeBand\(p\) && p\.at === readAt\(c\.before, p\.side\)/);
});

const RAW_HEX = /#(?:[0-9A-Fa-f]{8}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{3,4})\b/;
test('MSGR-27.3 AC6: press.css / press.js carry no raw colour and no flat-accent fill; press.js holds no authority and logs nothing', () => {
  for (const text of [sheets['press.css'].replace(/\/\*[\s\S]*?\*\//g, ''), pressSource]) assert.doesNotMatch(text, RAW_HEX);
  // The flat accent only as a selected chip's 1px ring (its border colour), never as a fill.
  assert.ok(press.length > 0);
  for (const r of press) for (const d of r.decls) if (/^(background|fill)/.test(d.prop)) assert.doesNotMatch(d.value, /var\(--color-accent\)/, `press.css:${r.line}`);
  assert.doesNotMatch(pressSource, /\b(msgr|invoke|fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|localStorage|sessionStorage|indexedDB|console|postMessage|innerHTML|eval|Function|import|preventDefault|stopPropagation|stopImmediatePropagation)\b/);
});

test('MSGR-27.3 AC6: the entrypoint links press.css last (after workspace.css and every other theme file) and loads press.js under script-src \'self\'', () => {
  const links = [...html.matchAll(/<link rel="stylesheet" href="\.\/([^"]+)">/g)].map((m) => m[1]);
  assert.ok(links.indexOf('press.css') > links.indexOf('workspace.css') && links.at(-1) === 'press.css', links.join());
  assert.match(html, /<script src="\.\/press\.js" defer><\/script>/);
});

// ---- press.js, verbatim, in the vm harness. ----
const bordered = { borderTopWidth: '1px', borderRightWidth: '2px', borderBottomWidth: '3px', borderLeftWidth: '4px',
  borderTopLeftRadius: '18px', borderTopRightRadius: '12px 6px', borderBottomRightRadius: '50%', borderBottomLeftRadius: '0px' };
const measured = { '--ps-bt': '1px', '--ps-br': '2px', '--ps-bb': '3px', '--ps-bl': '4px', '--ps-rtl': '18px', '--ps-rtr': '12px', '--ps-rbr': '50%', '--ps-rbl': '0px' };

for (const key of [' ', 'Enter']) {
  test(`MSGR-27.3 AC1: a held ${key === ' ' ? 'Space' : 'Enter'} on a focused button sets data-pressed and measures it; its release clears it`, async () => {
    const { element, fire } = await loadPress();
    const b = element('button', { computed: bordered });
    fire('keydown', { key, target: b });
    assert.equal(b.getAttribute('data-pressed'), 'true');
    assert.deepEqual(b.props, measured);
    fire('keyup', { key: key === ' ' ? 'Enter' : ' ', target: b });
    assert.equal(b.getAttribute('data-pressed'), 'true', 'another key\'s release keeps it held');
    fire('keyup', { key, target: b });
    assert.equal(b.getAttribute('data-pressed'), null);
  });
}

test('MSGR-27.3 AC1: auto-repeat neither re-measures nor re-sets; focus loss and window blur release; other keys, modifiers, disabled and non-buttons do nothing', async () => {
  const { element, fire, window } = await loadPress();
  const b = element('button', { computed: bordered });
  fire('keydown', { key: ' ', target: b });
  b.computed = { borderTopWidth: '9px' };
  fire('keydown', { key: ' ', target: b, repeat: true });
  assert.equal(b.props['--ps-bt'], '1px', 'the repeat measured nothing');
  fire('focusout', { target: element('button') });
  assert.equal(b.getAttribute('data-pressed'), 'true', 'another control losing focus keeps it');
  fire('focusout', { target: b });
  assert.equal(b.getAttribute('data-pressed'), null);
  fire('keydown', { key: 'Enter', target: b });
  fire('blur', { target: window });
  assert.equal(b.getAttribute('data-pressed'), null, 'the window losing focus releases');
  const field = element('textarea'), off = element('button', { disabled: true }), other = element('button');
  fire('keydown', { key: 'Enter', target: field });
  fire('keydown', { key: ' ', target: off });
  fire('keydown', { key: 'a', target: other });
  fire('keydown', { key: 'Enter', target: other, metaKey: true });
  assert.deepEqual([field.getAttribute('data-pressed'), off.getAttribute('data-pressed'), other.getAttribute('data-pressed')], [null, null, null]);
  assert.deepEqual([off.props, other.props], [{}, {}]);
});

test('MSGR-27.3 AC1: a pointer down on a button (or inside one) measures that button for :active, without setting data-pressed', async () => {
  const { element, fire } = await loadPress();
  const b = element('button', { computed: bordered }), icon = element('svg', { parent: b }), off = element('button', { disabled: true, computed: bordered });
  fire('pointerdown', { target: icon });
  assert.deepEqual(b.props, measured);
  assert.equal(b.getAttribute('data-pressed'), null);
  fire('pointerdown', { target: off });
  assert.deepEqual(off.props, {});
  fire('pointerdown', { target: element('div') });
});

// ---- MSGR-11.237-DESKTOP: nit 1 (aria-disabled="true" is never pressed) and nit 2 (the dead --raised entries, the declined tint). ----
test('MSGR-11.237 N1 CSS: the held layer and both chip rings exclude disabled AND aria-disabled="true" (the exact value, never the bare attribute)', () => {
  const pressRules = all.filter((r) => r.selectors.some((s) => /:active\b|data-pressed/.test(s)));
  assert.equal(pressRules.length, 3, 'the held layer and the two chip rings');
  for (const r of pressRules) assert.ok(r.nested.endsWith(inertNot) || r.nested.endsWith(`${inertNot}::after`), `press.css:${r.line} ${r.nested}`);
  const css = sheets['press.css'].replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /:not\(:disabled\)/, 'no press rule still excludes only :disabled');
  assert.equal((css.match(/\[aria-disabled="true"\]/g) ?? []).length, 3);
  assert.doesNotMatch(css, /\[aria-disabled\]|\[aria-disabled="false"\]/, 'aria-disabled="false" rows (groups-add) still press');
});

test('MSGR-11.237 N1 press.js: an aria-disabled="true" button is neither held nor measured (Space, Enter, pointer on it or inside it); "false" and absent still are', async () => {
  for (const key of [' ', 'Enter']) {
    const { element, fire } = await loadPress();
    const off = element('button', { computed: bordered }), no = element('button', { computed: bordered }), yes = element('button', { computed: bordered });
    off.setAttribute('aria-disabled', 'true'); no.setAttribute('aria-disabled', 'false');
    fire('keydown', { key, target: off });
    assert.equal(off.getAttribute('data-pressed'), null, `${JSON.stringify(key)} on aria-disabled="true"`);
    assert.deepEqual(off.props, {});
    for (const b of [no, yes]) {
      fire('keydown', { key, target: b });
      assert.equal(b.getAttribute('data-pressed'), 'true');
      assert.deepEqual(b.props, measured);
      fire('keyup', { key, target: b });
    }
  }
  const { element, fire } = await loadPress();
  const off = element('button', { computed: bordered }), icon = element('svg', { parent: off }), no = element('button', { computed: bordered }), yes = element('button', { computed: bordered });
  off.setAttribute('aria-disabled', 'true'); no.setAttribute('aria-disabled', 'false');
  fire('pointerdown', { target: off }); fire('pointerdown', { target: icon });
  assert.deepEqual(off.props, {});
  assert.equal(off.getAttribute('data-pressed'), null);
  for (const b of [no, yes]) { fire('pointerdown', { target: b }); assert.deepEqual(b.props, measured); }
});

test('MSGR-11.237 N1 press.js: a press already held when the control turns aria-disabled="true" is still released by its keyup', async () => {
  const { element, fire } = await loadPress();
  const b = element('button', { computed: bordered });
  fire('keydown', { key: ' ', target: b });
  assert.equal(b.getAttribute('data-pressed'), 'true');
  b.setAttribute('aria-disabled', 'true');
  fire('keyup', { key: ' ', target: b });
  assert.equal(b.getAttribute('data-pressed'), null, 'released, never stuck held');
});

test('MSGR-11.237 N2: the --raised list no longer names .username-copy / .msg-actions (their on-accent tint always won), and the tint rule is unchanged', () => {
  assert.deepEqual(ghostList, ['.rail-item:not([aria-current="page"])', '.link-new-code', '.onboarding-skip', '.column-close', '.msg-reply', '.msg-react', '.msg-delete',
    '.msg-file-action', '.msg-gif-play', '.reaction-option:not([aria-pressed="true"])', '.reaction-more', '.toast-dismiss', '.privacy-switch', '.pinned-open',
    '.chat-row:not([aria-selected="true"])', '.settings-nav-item:not([aria-current="true"])', '.story-row:not([aria-current="true"])', '.picker-option:not([aria-selected="true"])',
    '.group-person:not([aria-checked="true"])', 'button.details-row', '.folder-menu-item', ...noFill11246, '.dsv-menu-item', '.story-tab:not([aria-selected="true"])', // MSGR-23.21-DESKTOP: an unselected Text / Photo / Video tab has no fill
    '.button-icon:where(.chat-search *, .composer-quote-cancel, .composer-preview-remove, .cp-back)']);
  for (const g of ['.username-copy', '.msg-actions']) assert.ok(!ghostList.includes(g), `${g} is not a --raised control`);
  const tintPrelude = '&:where(.username-copy, .msg-actions, .msg-own .msg-file-action, .msg-own .msg-gif-play)::after';
  const tint = press.find((r) => r.nested?.replace(/\s+/g, ' ') === tintPrelude);
  assert.ok(tint && press.indexOf(tint) > press.indexOf(ghost), 'the tint list is exactly those four controls, after the ghost rule');
  assert.match(declsOf(tint).background ?? '', /currentColor/);
});

test('MSGR-11.237 N2: the 20% tint is DECLINED in a source comment just before its rule, and the stated reason is measured: --color-on-accent over --color-raised is under 3:1 in both themes', () => {
  const css = sheets['press.css'], at = css.indexOf('&:where(.username-copy, .msg-actions, .msg-own');
  assert.ok(at > 0);
  const before = css.slice(0, at).trimEnd();
  assert.ok(before.endsWith('*/'), 'the comment block sits directly before the tint rule');
  const comment = before.slice(before.lastIndexOf('/*'));
  assert.match(comment, /MSGR-11\.237-DESKTOP nit 2[\s\S]*declined/);
  assert.match(comment, /named gap/);
  // The reason, executed over the generated tokens.css: the dark :root block and the explicit-light block.
  const block = (open) => { const from = tokensCss.indexOf(open); assert.ok(from >= 0, open); return tokensCss.slice(from, tokensCss.indexOf('\n}', from)); };
  const value = (text, name) => new RegExp(`--color-${name}: (#[0-9A-Fa-f]{6});`).exec(text)?.[1];
  for (const open of [':root {', ':root[data-theme="light"] {']) {
    const text = block(open), ratio = contrastRatio(value(text, 'on-accent'), value(text, 'raised'));
    assert.ok(ratio < 3, `${open} on-accent over raised is ${ratio}`);
  }
});

test('MSGR-27.3: press.js listens in the capture phase on the window, so no control\'s own handler can hide a press from it', async () => {
  const { listeners } = await loadPress();
  for (const type of ['pointerdown', 'keydown', 'keyup', 'focusout']) assert.ok(listeners[type]?.every((l) => l.capture), type);
});

// ---- MSGR-11.246-DESKTOP: nit 1 (clickable rows and buttons without a press) and nit 2 (the stale header comment). ----
// The controls this ticket leaves unpressed, each named with its reason in press.css's comment above the host rule.
const declined11246 = {
  '.story-audience-row': 'a div role=radio: press.js (closest button) neither holds nor measures it', '.toast-open': 'its own overflow-y scroll box would gain a 1px scroll range',
  '.story-tool': 'on the story canvas under --sc-ink: no on-ink press token', '.story-link-remove': 'on the story canvas under --sc-ink: no on-ink press token',
  // MSGR-23.21-DESKTOP: #story-media-cancel and #story-media-post left with the legacy photo / video dialog (the Photo / Video tabs replace it).
  '#story-own-previous': 'unstyled minimal own-story viewer', '#story-own-next': 'unstyled minimal own-story viewer', '#story-own-close': 'unstyled minimal own-story viewer',
  // MSGR-23.13-DESKTOP's story viewer: only its on-ink stage controls are declined (named in press.css's comment); its surface
  // buttons (.dsv-flank, .dsv-close, .dsv-menu-item) are press hosts (MSGR-23.13 round 2 nit, below).
  '.dsv-control': 'on the story stage in white chrome: no on-ink press token', '.dsv-link': 'on the story stage in white chrome: no on-ink press token',
  // MSGR-23.7-DESKTOP: the reply bar's React buttons sit on the same stage.
  '.dsv-react': 'on the story stage in white chrome: no on-ink press token' };
const rendererJs = await Promise.all((await readdir(new URL('src/renderer/', root))).filter((f) => f.endsWith('.js')).sort().map((f) => read(`src/renderer/${f}`)));
const buttons11246 = [ // every statically named renderer button: the class tokens and id of an index.html tag, or a script-made one's literal class
  ...[...html.matchAll(/<button\b([^>]*)>/g)].map((m) => ({ classes: (/class="([^"]*)"/.exec(m[1])?.[1] ?? '').split(/\s+/).filter(Boolean), id: /\bid="([^"]*)"/.exec(m[1])?.[1] ?? '' })),
  ...rendererJs.flatMap((js) => [...js.matchAll(/el\('button', '([^']+)'/g), ...js.matchAll(/createElement\('button'\)(?:(?!createElement)[\s\S]){0,300}?className = '([^']+)'/g)]
    .map((m) => ({ classes: m[1].split(/\s+/), id: '' }))) ];
const pressed = (b) => b.classes.some((c) => hostList.includes(`.${c}`) || hostList.includes(`button.${c}`)) || (b.id !== '' && hostList.includes(`#${b.id}`));
const names = (b) => [...b.classes.map((c) => `.${c}`), ...(b.id ? [`#${b.id}`] : [])];
const hostComment = () => { const css = sheets['press.css'], before = css.slice(0, css.indexOf(':where(.button-accent')).trimEnd(); return before.slice(before.lastIndexOf('/*')); };

test('MSGR-11.246 N1: every renderer button is a host of the ONE press definition, or a declined one named in press.css', () => {
  assert.ok(buttons11246.length > 150, `${buttons11246.length} buttons read`);
  const loose = buttons11246.filter((b) => !pressed(b) && !names(b).some((n) => n in declined11246)).map((b) => names(b).join(' ') || '(unnamed)');
  assert.deepEqual([...new Set(loose)], [], 'a clickable button that is neither a press host nor a named decline');
  for (const name of Object.keys(declined11246)) assert.ok(rendererJs.concat(html).some((s) => s.includes(name.slice(1))), `${name} still exists in the renderer sources`);
  for (const b of buttons11246) if (pressed(b)) assert.ok(!names(b).some((n) => n in declined11246), `${names(b)} is both pressed and declined`);
  const comment = hostComment();
  assert.match(comment, /MSGR-11\.246-DESKTOP nit 1 declined/);
  for (const name of Object.keys(declined11246)) assert.ok(comment.includes(name), `the comment above the host rule names ${name}`);
});

test('MSGR-11.246 N1 subset: the added no-fill hosts show --raised; those resting on a fill of their own keep it (the layer inherits it)', () => {
  const base = (g) => /^(?:button)?[.#][\w-]+/.exec(g)[0];
  const added = ['button.privacy-row', '.timer-option', '.story-audience-new', '.settings-switch', '.group-add', '.group-add-close', '.group-add-tab', '.group-add-remove',
    '.story-compose-close', '.story-link-add', '.story-post'];
  for (const h of added) assert.ok(hostList.includes(h), `${h} is a press host`);
  for (const g of noFill11246) assert.ok(ghostList.includes(g), `${g} has no fill, so it shows --raised`);
  const bases = ghostList.map(base);
  for (const own of ['.timer-option', '.group-add-close', '.story-link-add', '.group-add', '.story-post']) assert.ok(!bases.includes(own), `${own} rests on its own fill`);
  for (const g of ghostList) assert.ok(hostList.includes(base(g)), `${g} is one of the pressed controls`);
  for (const name of Object.keys(declined11246)) assert.ok(!hostList.includes(name) && !hostList.includes(`button${name}`), `${name} is declined, not a host`);
});

test('MSGR-23.13 round 2 nit: the story viewer\'s surface buttons meet the press check; .dsv-menu-item (no fill) shows --raised, .dsv-flank / .dsv-close keep their surface fill', async () => {
  for (const h of ['.dsv-flank', '.dsv-close', '.dsv-menu-item']) {
    assert.ok(hostList.includes(h), `${h} is a press host`);
    assert.ok(!(h in declined11246), `${h} is no longer declined`);
  }
  assert.ok(ghostList.includes('.dsv-menu-item'), '.dsv-menu-item has no fill of its own (background: none), so it shows --raised');
  for (const own of ['.dsv-flank', '.dsv-close']) assert.ok(!ghostList.includes(own), `${own} rests on --color-surface, which its layer inherits`);
  const viewerCss = await read('src/renderer/story-viewer.css');
  for (const own of ['.dsv-flank', '.dsv-close']) assert.match(viewerCss, new RegExp(`\\${own} \\{[^}]*background: var\\(--color-surface\\)`), `${own}'s own fill`);
  assert.deepEqual(Object.keys(declined11246).filter((k) => k.startsWith('.dsv-')), ['.dsv-control', '.dsv-link', '.dsv-react'], 'only the on-ink stage controls stay declined'); // MSGR-23.7-DESKTOP: + the reply bar's React
});

test('MSGR-11.246 N2: the header comment no longer says ghost/outlined buttons and an unselected chip show --raised', () => {
  const header = /^\/\*[\s\S]*?\*\//.exec(sheets['press.css'])[0].replace(/\s+/g, ' ');
  assert.doesNotMatch(header, /ghost and outlined buttons, an unselected chip\) shows the raised/);
  assert.match(header, /MSGR-11\.246-DESKTOP nit 2/);
  assert.match(header, /resting on --color-neutral-fade[\s\S]{0,200}inherits the fade/);
});
