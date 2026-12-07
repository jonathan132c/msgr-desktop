// MSGR-11.148-DESKTOP: the Appearance choice cards as DesktopSettings.dc.html draws them (lines 29, 134, 136-142, 144), pinned
// against the SHIPPED src/renderer/index.html markup and settings.css rules (the repo's evidence level for CSS and markup: the
// node:test DOM does no layout, as MSGR-11.66 / MSGR-11.85 N2). AC1: each preview is the artboard's app mockup (a side panel
// and two bubbles, the accent on the outgoing one; Match system one accent bubble in each half), its border fixed per mode
// through tokens.css's mode-fixed names (never the theme-following --color-line-strong), the old stripe / 50-50 split gone and
// the header's named gaps saying what remains. AC2: the preview and ONE label/hint group sit --settings-choice-gap (10 px)
// apart, the label and hint 2 px apart, and the settings column's right border is var(--color-raised), the reference's
// var(--raised). Pre-fix red run retained as fixtures/settings/retained/msgr-11-148-prefix-red.log
// (fixtures/settings/prefix-red-msgr-11-148.mjs <base>).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const css = await read('src/renderer/settings.css');
const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
const header = css.slice(0, css.indexOf('*/'));
const html = await read('src/renderer/index.html');
const tokens = await read('src/renderer/tokens.css');

/** The declarations of the rule whose selector list is exactly `selector` (comments stripped), or null. */
function rule(selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = code.match(new RegExp(`(?:^|[}\\n])\\s*${esc}\\s*\\{([^}]*)\\}`));
  return m ? m[1].replace(/\s+/g, ' ').trim() : null;
}
/** A rule's declarations as a {property: value} map (asserting the rule exists). */
function decls(selector) {
  const body = rule(selector);
  assert.ok(body !== null, `settings.css has a rule for ${selector}`);
  return Object.fromEntries(body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]));
}
/** The :root named value `name`, or undefined. */
const named = (name) => code.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1].trim();

/** A minimal element tree of one card's markup (spans only inside the button): {cls, attrs, children, text}. */
function tree(markup) {
  const root = { cls: [], attrs: '', children: [], text: '' }, stack = [root];
  for (const m of markup.matchAll(/<span([^>]*)>|<\/span>|([^<]+)/g)) {
    if (m[2] !== undefined) { stack.at(-1).text += m[2]; continue; }
    if (m[0] === '</span>') { stack.pop(); continue; }
    const node = { cls: (m[1].match(/class="([^"]*)"/)?.[1] ?? '').split(/\s+/).filter(Boolean), attrs: m[1], children: [], text: '' };
    stack.at(-1).children.push(node); stack.push(node);
  }
  return root;
}
const options = html.slice(html.indexOf('id="appearance-options"'), html.indexOf('</div>', html.indexOf('id="appearance-options"')));
const cards = Object.fromEntries([...options.matchAll(/<button class="settings-choice"[^>]*data-theme-choice="([a-z]+)">([\s\S]*?)<\/button>/g)].map((m) => [m[1], tree(m[2])]));
const has = (node, cls) => node.cls.includes(cls);

test('MSGR-11.148 AC1: the three Appearance cards are found in the shipped markup', () => {
  assert.deepEqual(Object.keys(cards), ['system', 'light', 'dark']);
});

test('MSGR-11.148 AC1: the Light and Dark previews are the artboard mockup: a side panel and a bubbles column of an incoming then an outgoing bubble', () => {
  for (const mode of ['light', 'dark']) {
    const preview = cards[mode].children[0];
    assert.ok(has(preview, 'settings-preview') && has(preview, `settings-preview-${mode}`), `${mode}: the card starts with its preview`);
    assert.match(preview.attrs, /aria-hidden="true"/, `${mode}: the preview stays aria-hidden`);
    assert.deepEqual(preview.children.map((c) => c.cls), [['settings-preview-panel'], ['settings-preview-bubbles']], `${mode}: panel then bubbles`);
    const bubbles = preview.children[1].children;
    assert.deepEqual(bubbles.map((c) => c.cls), [['settings-preview-bubble', 'settings-preview-bubble-in'], ['settings-preview-bubble', 'settings-preview-bubble-out']], `${mode}: incoming then outgoing`);
    assert.ok(bubbles.every((b) => b.children.length === 0 && b.text.trim() === ''), `${mode}: the bubbles are shapes, no text`);
  }
});

test('MSGR-11.148 AC1: the Match system preview is two halves, light then dark, each holding ONE accent bubble', () => {
  const preview = cards.system.children[0];
  assert.ok(has(preview, 'settings-preview') && has(preview, 'settings-preview-system'));
  assert.match(preview.attrs, /aria-hidden="true"/);
  assert.deepEqual(preview.children.map((c) => c.cls), [['settings-preview-half', 'settings-preview-half-light'], ['settings-preview-half', 'settings-preview-half-dark']]);
  for (const half of preview.children) assert.deepEqual(half.children.map((c) => c.cls), [['settings-preview-bubble']]);
});

test('MSGR-11.148 AC1: the mockup geometry is the artboard\'s (DesktopSettings.dc.html:136, 139, 142), every value a named one', () => {
  const values = { '--settings-preview-pad': '8px', '--settings-preview-gap': '6px', '--settings-panel-basis': '34%', '--settings-panel-radius': '8px',
    '--settings-bubble-height': '12px', '--settings-bubble-radius': '6px', '--settings-bubble-gap': '5px', '--settings-bubble-in-width': '60%',
    '--settings-bubble-out-width': '50%', '--settings-bubble-half-width': '70%' };
  for (const [name, value] of Object.entries(values)) assert.equal(named(name), value, name);
  const preview = decls('.settings-preview');
  assert.equal(preview.display, 'flex'); assert.equal(preview['box-sizing'], 'border-box');
  assert.equal(preview.height, 'var(--settings-preview-height)'); assert.equal(preview['border-radius'], 'var(--settings-preview-radius)');
  assert.equal(preview.gap, 'var(--settings-preview-gap)'); assert.equal(preview.padding, 'var(--settings-preview-pad)');
  assert.deepEqual(decls('.settings-preview-panel'), { flex: '0 0 var(--settings-panel-basis)', 'border-radius': 'var(--settings-panel-radius)' });
  assert.deepEqual(decls('.settings-preview-bubbles'), { flex: '1', display: 'flex', 'flex-direction': 'column', 'justify-content': 'flex-end', gap: 'var(--settings-bubble-gap)' });
  assert.deepEqual(decls('.settings-preview-bubble'), { display: 'block', height: 'var(--settings-bubble-height)', 'border-radius': 'var(--settings-bubble-radius)' });
  assert.deepEqual(decls('.settings-preview-bubble-in'), { 'align-self': 'flex-start', width: 'var(--settings-bubble-in-width)' });
  assert.deepEqual(decls('.settings-preview-bubble-out'), { 'align-self': 'flex-end', width: 'var(--settings-bubble-out-width)' });
  const system = decls('.settings-preview-system');
  assert.equal(system.overflow, 'hidden'); assert.equal(system.padding, '0'); assert.equal(system.gap, '0');
  assert.deepEqual(decls('.settings-preview-half'), { flex: '1', display: 'flex', 'align-items': 'flex-end', padding: 'var(--settings-preview-pad)' });
  assert.equal(decls('.settings-preview-half-dark')['justify-content'], 'flex-end', 'the dark half\'s bubble sits right');
  assert.deepEqual(decls('.settings-preview-half .settings-preview-bubble'), { width: 'var(--settings-bubble-half-width)' });
});

test('MSGR-11.148 AC1: each mockup colour is its mode\'s token under tokens.css\'s mode-fixed name; the accent is on the outgoing bubble', () => {
  for (const mode of ['light', 'dark']) {
    for (const part of ['surface', 'raised']) {
      assert.equal(named(`--settings-preview-${mode}-${part}`), `var(--${mode}-color-${part})`, `${mode} ${part}`);
      assert.ok(tokens.includes(`--${mode}-color-${part}: `), `tokens.css defines --${mode}-color-${part}`);
    }
    assert.equal(decls(`.settings-preview-${mode}`).background, `var(--settings-preview-${mode}-bg)`);
    assert.deepEqual(decls(`.settings-preview-${mode} .settings-preview-panel`), { background: `var(--settings-preview-${mode}-surface)` });
    assert.deepEqual(decls(`.settings-preview-${mode} .settings-preview-bubble-in`), { background: `var(--settings-preview-${mode}-raised)` });
    assert.deepEqual(decls(`.settings-preview-${mode} .settings-preview-bubble-out`), { background: `var(--settings-preview-${mode}-accent)` });
    assert.deepEqual(decls(`.settings-preview-half-${mode} .settings-preview-bubble`), { background: `var(--settings-preview-${mode}-accent)` });
    assert.equal(decls(`.settings-preview-half-${mode}`).background, `var(--settings-preview-${mode}-bg)`);
  }
});

test('MSGR-11.148 AC1 (regression 1): each preview\'s border is its mode\'s fixed line colour, never the theme-following --color-line-strong', () => {
  const lines = { light: 'var(--light-color-line)', dark: 'var(--dark-color-line)', system: 'var(--light-color-line-strong)' };
  for (const [mode, token] of Object.entries(lines)) {
    assert.equal(named(`--settings-preview-${mode}-line`), token, `${mode}: the artboard's border under the mode-fixed name`);
    assert.equal(decls(`.settings-preview-${mode}`).border, `1px solid var(--settings-preview-${mode}-line)`, `${mode} border`);
  }
  // The artboard's literals (#D5DAD3, #2A3338, #A9B2AC) are exactly those tokens' values.
  for (const [name, hex] of [['--light-color-line', '#D5DAD3'], ['--dark-color-line', '#2A3338'], ['--light-color-line-strong', '#A9B2AC']]) assert.ok(tokens.includes(`${name}: ${hex};`), name);
  assert.equal(decls('.settings-preview').border, undefined, 'the shared preview rule sets no (theme-following) border');
  assert.doesNotMatch(code.slice(code.indexOf('.settings-preview {')), /var\(--color-line-strong\)/, 'no preview rule reads the active theme\'s line colour');
});

test('MSGR-11.148 AC1: the flat accent stripe and the plain 50/50 split are gone; the header names what remains', () => {
  assert.doesNotMatch(code, /--settings-preview-stripe/);
  assert.doesNotMatch(code, /\.settings-preview[^{]*\{[^}]*linear-gradient/);
  assert.match(header, /Appearance previews/, 'the header speaks to the previews');
  assert.match(header, /DesktopSettings\.dc\.html:136-142/, 'citing the artboard mockup');
  assert.match(header, /no simplification remains/, 'naming that nothing of the mockup is left out');
  // The four pinned mode-fixed bg / accent lines stay byte-identical (workspace-ui.test.mjs pins them too).
  // MSGR-27.16-DESKTOP: the accent line now names the mode's accent FADE (the sent bubble's fill).
  for (const mode of ['light', 'dark']) {
    assert.ok(css.includes(`--settings-preview-${mode}-bg: var(--${mode}-color-bg);`));
    assert.ok(css.includes(`--settings-preview-${mode}-accent: var(--${mode}-color-accent-fade);`));
  }
});

test('MSGR-11.148 AC2 (regression 2): each card is [preview, ONE group of label then hint]', () => {
  for (const [mode, card] of Object.entries(cards)) {
    assert.equal(card.children.length, 2, `${mode}: two direct children`);
    const [preview, group] = card.children;
    assert.ok(has(preview, 'settings-preview'), `${mode}: preview first`);
    assert.deepEqual(group.cls, ['settings-choice-group'], `${mode}: the label/hint group second`);
    assert.deepEqual(group.children.map((c) => c.cls), [['settings-choice-label'], ['settings-choice-hint']], `${mode}: label then hint`);
  }
});

test('MSGR-11.148 AC2: the preview and the group sit 10 px apart, the label and hint 2 px (DesktopSettings.dc.html:134, 144)', () => {
  assert.equal(named('--settings-choice-gap'), '10px');
  const card = decls('.settings-choice');
  assert.equal(card.display, 'flex'); assert.equal(card['flex-direction'], 'column'); assert.equal(card.gap, 'var(--settings-choice-gap)');
  assert.equal(named('--settings-choice-text-gap'), '2px');
  assert.deepEqual(decls('.settings-choice-group'), { display: 'flex', 'flex-direction': 'column', gap: 'var(--settings-choice-text-gap)' });
});

test('MSGR-11.148 AC2 (regression 3): the settings column\'s right border is var(--color-raised), the reference aside\'s var(--raised)', () => {
  const nav = decls('.settings-nav');
  assert.equal(nav['border-right'], '1px solid var(--color-raised)');
  assert.ok(tokens.includes('--color-raised: '), 'tokens.css defines --color-raised');
  // The narrow-window bottom border is outside the ask and stays as it was.
  assert.match(code, /@media \(max-width: 940px\)[\s\S]*?border-right: 0; border-bottom: 1px solid var\(--color-line\);/);
});
