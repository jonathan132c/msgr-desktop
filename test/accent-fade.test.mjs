// MSGR-27.16-DESKTOP: the monochrome accent and its two-tone fade, read from the PRODUCTION stylesheets. The generated
// src/renderer/tokens.css (its dark :root block, the prefers-color-scheme light block, the [data-theme] override and the
// mode-fixed copies) and every component stylesheet are parsed, and each surface's declarations are resolved by hand through
// the custom properties to concrete values, in every System / Light / Dark context. No computed-style or screenshot harness:
// the measured renderings are test/layout's (npm run layout). Also the WCAG contrast matrix over the committed token values
// (design/tokens/validate.mjs contrastRatio) and the source sweep: no green accent under src/ or design/tokens/, no raw colour
// hex in src/ outside the generated tokens.css. Pre-fix red run retained as
// fixtures/tokens/retained/msgr-27-16-prefix-red.log (fixtures/tokens/prefix-red-msgr-27-16.mjs <base>).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { contrastRatio } from '../design/tokens/validate.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const tokensCss = await read('src/renderer/tokens.css');
const artifact = JSON.parse(await read('design/tokens/msgr-tokens.json'));
const sheetNames = (await readdir(new URL('src/renderer/', root))).filter((f) => f.endsWith('.css') && f !== 'tokens.css').sort();
const sheets = Object.fromEntries(await Promise.all(sheetNames.map(async (f) => [f, await read(`src/renderer/${f}`)])));

// ---- A small CSS reader: rules with their @media / @keyframes context; comments blanked so line numbers hold. ----
const topSplit = (text, sep) => {
  const parts = []; let depth = 0, start = 0, quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote && text[i - 1] !== '\\') quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === sep && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
};
function rules(css, file) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const out = [];
  const walk = (start, end, context) => {
    let i = start;
    for (;;) {
      const open = text.indexOf('{', i);
      if (open < 0 || open >= end) return;
      const prelude = text.slice(i, open).trim();
      let depth = 1, j = open + 1;
      while (depth && j < end) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++; }
      const body = text.slice(open + 1, j - 1);
      if (/^@(media|supports)\b/.test(prelude)) walk(open + 1, j - 1, { ...context, media: prelude });
      else if (prelude.startsWith('@keyframes')) walk(open + 1, j - 1, { ...context, keyframes: prelude.slice(10).trim() });
      else {
        const decls = topSplit(body, ';').map((d) => {
          const colon = d.indexOf(':');
          const raw = d.slice(colon + 1).trim();
          return { prop: d.slice(0, colon).trim(), value: raw.replace(/\s*!important$/, ''), important: /!important$/.test(raw) };
        });
        out.push({ file, line: text.slice(0, open).split('\n').length, context, selectors: topSplit(prelude, ','), decls });
      }
      i = j;
    }
  };
  walk(0, text.length, {});
  return out;
}
const tokenRules = rules(tokensCss, 'tokens.css');
const componentRules = Object.entries(sheets).flatMap(([file, css]) => rules(css, file));
const declsOf = (rule) => Object.fromEntries(rule.decls.map((d) => [d.prop, d.value]));

// Every :root custom property the component stylesheets name (--ws-*, --link-*, --settings-*, ...): theme-independent.
const componentRoot = Object.assign({}, ...componentRules.filter((r) => !r.context.media && !r.context.keyframes && r.selectors.join() === ':root').map(declsOf));

// The token blocks a document matches for an OS scheme and an explicit html[data-theme] (absent = System), in cascade order
// (specificity, then source order), from the generated file's OWN selectors and media queries; an unknown form fails loudly.
function tokenVars(os, theme) {
  const matched = [];
  tokenRules.forEach((rule, order) => {
    const media = rule.context.media;
    if (media && media !== '@media (prefers-color-scheme: light)') throw new Error(`unknown token media ${media}`);
    if (media && os !== 'light') return;
    for (const selector of rule.selectors) {
      const m = /^:root(?::not\(\[data-theme="(dark|light)"\]\)|\[data-theme="(dark|light)"\])?$/.exec(selector);
      if (!m) throw new Error(`unknown token selector ${selector}`);
      if (m[1] && theme === m[1]) continue;
      if (m[2] && theme !== m[2]) continue;
      matched.push({ spec: m[1] || m[2] ? 2 : 1, order, rule });
    }
  });
  matched.sort((a, b) => a.spec - b.spec || a.order - b.order);
  return Object.assign({ ...componentRoot }, ...matched.map((m) => declsOf(m.rule)));
}
const contexts = [];
for (const os of ['dark', 'light']) for (const theme of [undefined, 'dark', 'light']) {
  contexts.push({ name: `${theme ? `explicit ${theme}` : 'System'} (OS ${os})`, mode: theme ?? os, vars: tokenVars(os, theme) });
}

// Substitute var() references (with fallbacks) through `vars`; names `keep` matches stay as written.
function resolve(value, vars, keep = () => false, seen = new Set()) {
  let out = '', i = 0;
  for (;;) {
    const at = value.indexOf('var(', i);
    if (at < 0) return out + value.slice(i);
    let depth = 0, close = at + 3;
    for (; close < value.length; close++) {
      if (value[close] === '(') depth++;
      else if (value[close] === ')' && --depth === 0) break;
    }
    const [name, ...fallback] = topSplit(value.slice(at + 4, close), ',');
    let sub;
    if (keep(name)) sub = value.slice(at, close + 1);
    else if (Object.hasOwn(vars, name) && !seen.has(name)) sub = resolve(vars[name], vars, keep, new Set([...seen, name]));
    else if (fallback.length) sub = resolve(fallback.join(','), vars, keep, seen);
    else throw new Error(`unresolved ${name}`);
    out += value.slice(i, at) + sub; i = close + 1;
  }
}
const norm = (s) => s.replace(/\s+/g, ' ').replace(/\s*([(),])\s*/g, '$1').trim();

// The LAST declaration of `prop` among the plain (no @media / @keyframes) rules naming exactly `selector`, in `file`.
function declared(file, selector, prop) {
  const hits = componentRules.filter((r) => r.file === file && !r.context.media && !r.context.keyframes && r.selectors.includes(selector))
    .flatMap((r) => r.decls.filter((d) => d.prop === prop).map((d) => ({ ...d, rule: r })));
  assert.ok(hits.length, `${file} ${selector} declares ${prop}`);
  return hits.at(-1);
}
const computed = (file, selector, prop, ctx) => {
  const hit = declared(file, selector, prop);
  return norm(resolve(hit.value, { ...ctx.vars, ...Object.fromEntries(hit.rule.decls.filter((d) => d.prop.startsWith('--')).map((d) => [d.prop, d.value])) }));
};

// ---- The ticket's values. ----
const expected = {
  dark: { accent: '#F2F4F1', 'accent-1': '#FFFFFF', 'accent-2': '#CDD3CF', 'on-accent': '#0F1315', 'on-accent-muted': '#4A5358',
    'accent-soft': '#262E32', 'accent-hover': '#FFFFFF' },
  light: { accent: '#141A16', 'accent-1': '#2E3539', 'accent-2': '#0B0F11', 'on-accent': '#FFFFFF', 'on-accent-muted': '#C9CFCB',
    'accent-soft': '#E2E6DF', 'accent-hover': '#000000' }
};
const fade = (mode) => `linear-gradient(135deg,${expected[mode]['accent-1']} 0%,${expected[mode]['accent-2']} 100%)`;
const greens = ['#C8F169', '#4A6A00', '#111A00', '#1F2A14', '#2E3D0A', '#E2FAA8', '#E8F5C8', '#DDE8C6', '#344B00'];
const RAW_HEX = /#(?:[0-9A-Fa-f]{8}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{3,4})\b/g;

test('MSGR-27.16 AC5: under System resolving to each theme and under explicit Light / Dark the accent tokens are the listed values', () => {
  assert.equal(contexts.length, 6);
  for (const ctx of contexts) {
    for (const [name, value] of Object.entries(expected[ctx.mode])) {
      assert.equal(norm(resolve(`var(--color-${name})`, ctx.vars)), value, `${ctx.name}: --color-${name}`);
    }
    assert.equal(norm(resolve('var(--color-accent-fade)', ctx.vars)), fade(ctx.mode), `${ctx.name}: --color-accent-fade`);
    // The mode-fixed copies (Settings > Appearance previews) carry both modes whatever the active one is.
    for (const mode of ['dark', 'light']) assert.equal(norm(resolve(`var(--${mode}-color-accent-fade)`, ctx.vars)), fade(mode), `${ctx.name}: --${mode}-color-accent-fade`);
  }
});

test('MSGR-27.16 AC1: the New message button, a sent bubble and an unread badge take the accent fade with on-accent text, both themes', () => {
  const surfaces = [['workspace.css', '.button-accent.button-icon'], ['workspace.css', '.button-accent'], ['workspace.css', '.msg-own'],
    ['workspace.css', '.chat-row-badge']];
  for (const ctx of contexts) {
    for (const [file, selector] of surfaces) {
      assert.equal(computed(file, selector, 'background', ctx), fade(ctx.mode), `${ctx.name}: ${selector} background`);
      assert.equal(computed(file, selector, 'color', ctx), expected[ctx.mode]['on-accent'], `${ctx.name}: ${selector} text`);
    }
  }
  const dark = contexts.find((c) => c.mode === 'dark'), light = contexts.find((c) => c.mode === 'light');
  assert.equal(computed('workspace.css', '.msg-own', 'background', dark), 'linear-gradient(135deg,#FFFFFF 0%,#CDD3CF 100%)');
  assert.equal(computed('workspace.css', '.msg-own', 'color', dark), '#0F1315');
  assert.equal(computed('workspace.css', '.msg-own', 'background', light), 'linear-gradient(135deg,#2E3539 0%,#0B0F11 100%)');
  assert.equal(computed('workspace.css', '.msg-own', 'color', light), '#FFFFFF');
  // The New message control is the icon accent button (index.html #new-message).
  assert.match(sheets['workspace.css'], /\.button-accent\.button-icon \{[^}]*background: var\(--color-accent-fade\)/);
});

test('MSGR-27.16 AC5: sent-bubble meta is on-accent-muted; links, icons, rings, the active rail item and focus outlines stay the flat accent', () => {
  for (const ctx of contexts) {
    const e = expected[ctx.mode];
    assert.equal(computed('workspace.css', '.msg-own .msg-meta', 'color', ctx), e['on-accent-muted'], `${ctx.name}: bubble meta`);
    assert.equal(computed('workspace.css', '.msg-own .msg-file-size', 'color', ctx), e['on-accent-muted'], `${ctx.name}: file meta`);
    assert.equal(computed('workspace.css', '.rail-item[aria-current="page"]', 'color', ctx), e.accent, `${ctx.name}: active rail item`);
    assert.equal(computed('workspace.css', '.msg-link:hover', 'color', ctx), e.accent, `${ctx.name}: link`);
    assert.equal(computed('link.css', '.link-note-icon', 'stroke', ctx), e.accent, `${ctx.name}: icon`);
    assert.equal(computed('workspace.css', '.verified', 'color', ctx), e.accent, `${ctx.name}: verified icon`);
    assert.equal(computed('workspace.css', '.story-ring-new', 'border', ctx), `2.5px solid ${e.accent}`, `${ctx.name}: Stories ring`);
    assert.equal(computed('workspace.css', '.chip:focus-visible', 'outline', ctx), `2px solid ${e.accent}`, `${ctx.name}: focus outline`);
    assert.equal(computed('workspace.css', '.list-search:focus-within', 'box-shadow', ctx), `0 0 0 2px ${e.accent}`, `${ctx.name}: search ring`);
    assert.equal(computed('workspace.css', '.workspace[data-multi] .column[data-active]', 'box-shadow', ctx), `inset 0 3px 0 ${e.accent}`, `${ctx.name}: active column line`);
    assert.equal(computed('workspace.css', '.row-typing', 'color', ctx), e.accent, `${ctx.name}: typing text`);
  }
});

test('MSGR-27.16 AC6: the on switch, checked checkbox, selected folder chip, multi-chat slot badges and every other accent fill take the fade', () => {
  const fills = [
    ['workspace.css', '.privacy-switch[aria-checked="true"] .privacy-track'], ['settings.css', '.settings-switch[aria-checked="true"] .settings-switch-track'],
    ['groups.css', '.group-person[aria-checked="true"] .group-check'], ['shell.css', '.toggle input:checked'],
    ['workspace.css', '.chip[aria-pressed="true"]'], ['workspace.css', '.chip[aria-selected="true"]'],
    ['workspace.css', '.chat-row-slot'], ['workspace.css', '.column-slot[data-filled]'],
    ['shell.css', '#update-install'], ['toasts.css', '.toast-send'], ['onboarding.css', '.onboarding-primary'],
    ['username.css', '.username-change'], ['username.css', '.username-card'], ['profile-edit.css', '.profile-edit-badge'], ['link.css', '.link-panel']
  ];
  for (const ctx of contexts) {
    for (const [file, selector] of fills) assert.equal(computed(file, selector, 'background', ctx), fade(ctx.mode), `${ctx.name}: ${file} ${selector}`);
    // The Appearance previews' sent bubbles show each card's OWN mode's fade, whatever the active mode is.
    for (const mode of ['light', 'dark']) {
      assert.equal(computed('settings.css', `.settings-preview-${mode} .settings-preview-bubble-out`, 'background', ctx), fade(mode), `${ctx.name}: ${mode} preview bubble`);
      assert.equal(computed('settings.css', `.settings-preview-half-${mode} .settings-preview-bubble`, 'background', ctx), fade(mode), `${ctx.name}: ${mode} half bubble`);
    }
  }
  // A sent bubble's entrance (MSGR-21.3 send-in) settles into the fade, never a flat accent frame.
  const frame = componentRules.find((r) => r.context.keyframes === 'send-in' && r.selectors.includes('55%'));
  for (const ctx of contexts) assert.equal(norm(resolve(declsOf(frame).background, ctx.vars)), fade(ctx.mode), `${ctx.name}: send-in 55%`);
});

test('MSGR-27.16 AC6: a progress bar or timer 4 px tall or less keeps the flat accent', () => {
  for (const ctx of contexts) {
    assert.equal(computed('onboarding.css', '.onboarding-tick[data-on="true"]', 'background', ctx), expected[ctx.mode].accent, `${ctx.name}: onboarding progress tick`);
    assert.equal(computed('onboarding.css', '.onboarding-tick', 'height', ctx), '4px');
    assert.equal(computed('workspace.css', '.row-typing .typing-dot', 'background', ctx), expected[ctx.mode].accent, `${ctx.name}: chat-row typing dots`);
    assert.equal(computed('workspace.css', '.typing-dot', 'height', ctx), '4px');
  }
});

test('MSGR-27.16 AC6 named gaps: the Stories viewer (MSGR-23.7) is not built, so it has no accent control yet; MSGR-23.20-DESKTOP\'s selected radio dot takes the fade', async () => {
  const html = await read('src/renderer/index.html');
  assert.match(html, /<div class="stories-stage"><\/div>/, 'the viewer area is still empty; its accent controls must take the fade once built');
  assert.doesNotMatch(html, /type="radio"/, 'no native radio');
  // MSGR-23.20-DESKTOP: New story's Send to row draws the first selected radio dot; its fill is the fade, never the flat accent.
  const radio = componentRules.filter((r) => r.selectors.some((s) => /radio/.test(s)) && FILL.some((p) => declsOf(r)[p] !== undefined && /accent/.test(declsOf(r)[p])));
  assert.deepEqual(radio.map((r) => [r.file, r.selectors.join(', ')]), [['story-compose.css', '.story-audience-row[aria-checked="true"] .story-radio-dot']]);
  for (const ctx of contexts) assert.equal(norm(resolve(declsOf(radio[0]).background, ctx.vars)), fade(ctx.mode), `${ctx.name}: the selected radio dot`);
});
// MSGR-23.20-DESKTOP named exception: the six story background colours are WIRE strings of the published content schema (the
// document carries the hex; messages-codec.ts storyBackgrounds), painted as given on New story's canvas and swatches, never an
// app colour: story-compose.css declares them once (--sc-bg-*) and only those fills may resolve to them.
// MSGR-11.240-DESKTOP nit 5: the exemption resolves FIRST: a --sc-bg-* fill is exempt only when its resolved value is one of the six wire
// hexes read from messages-codec.ts, so a variable re-pointed at the accent or a raw colour is no longer exempt by its name.
const wireHexes = ((await read('src/main/messages-codec.ts')).split('\n').find((line) => line.startsWith('export const storyBackgrounds = ')) ?? '').match(/#[0-9A-F]{6}\b/g) ?? [];
assert.equal(wireHexes.length, 6, 'the six story background wire hexes are read from messages-codec.ts');
const storyWire = (file, raw, value) => file === 'story-compose.css' && /^var\(--sc-bg-(?:moss|ocean|plum|clay|ink|rose)\)$/.test(raw.trim()) && wireHexes.includes(norm(value).toUpperCase());

// Fill properties of an accent SURFACE. Text, icons (stroke), rings, borders, outlines and box-shadows are not fills.
const FILL = ['background', 'background-color', 'background-image', 'fill', 'accent-color'];
const keepColour = (name) => /^--(?:(?:dark|light)-)?color-/.test(name);
const flatAccent = /var\(--(?:(?:dark|light)-)?color-accent\)/;
const exceptions = [
  // [file, selector, height-declaring selector]: each a progress bar or timer 4 px tall or less.
  ['onboarding.css', '.onboarding-tick[data-on="true"]', '.onboarding-tick'],
  ['workspace.css', '.row-typing .typing-dot', '.typing-dot']
];
/** Every fill of `rules` still a flat accent or a raw hex once resolved through `root` (MSGR-11.240 nit 5: resolved BEFORE the story-wire exemption). */
function remainingFills(rules, root) {
  const remaining = [];
  for (const rule of rules) {
    for (const d of rule.decls) {
      if (!FILL.includes(d.prop)) continue;
      const value = resolve(d.value, root, keepColour);
      if (storyWire(rule.file, d.value, value)) continue;
      RAW_HEX.lastIndex = 0;
      if (flatAccent.test(value) || RAW_HEX.test(value)) remaining.push([rule.file, rule.context.keyframes ? `@keyframes ${rule.context.keyframes} ${rule.selectors.join(', ')}` : rule.selectors.join(', '), d.prop, d.value]);
    }
  }
  return remaining;
}
test('MSGR-11.240 N5: the story-background exemption holds only for fills that resolve to a wire hex', () => {
  const moss = (value) => remainingFills(componentRules, { ...componentRoot, '--sc-bg-moss': value }).filter(([file]) => file === 'story-compose.css').map(([, selector]) => selector);
  // The two rules that paint Moss: the canvas's default fill and the Moss canvas / swatch pair.
  const mossRules = ['.story-canvas', '.story-canvas[data-background="moss"], .story-swatch[data-swatch="moss"]'];
  assert.deepEqual(moss(componentRoot['--sc-bg-moss']), [], 'control: the real wire hex is exempt');
  assert.deepEqual(moss('var(--color-accent)'), mossRules, 'a --sc-bg-moss re-pointed at the flat accent is reported');
  assert.deepEqual(moss('#00FF00'), mossRules, 'a --sc-bg-moss re-pointed at a raw colour is reported');
  assert.deepEqual(remainingFills(componentRules, componentRoot).map(([file, selector]) => [file, selector]), exceptions.map(([file, selector]) => [file, selector]), 'the real stylesheets list exactly the two exceptions');
});
test('MSGR-27.16 AC4: every remaining flat-accent or raw-hex fill in a component stylesheet is a listed 4 px-or-less progress bar / timer', () => {
  const remaining = remainingFills(componentRules, componentRoot);
  assert.deepEqual(remaining.map(([file, selector]) => [file, selector]), exceptions.map(([file, selector]) => [file, selector]), JSON.stringify(remaining));
  for (const [file, , tall] of exceptions) {
    for (const ctx of contexts) {
      const px = /^(\d+(?:\.\d+)?)px$/.exec(computed(file, tall, 'height', ctx));
      assert.ok(px && Number(px[1]) <= 4, `${file} ${tall} is 4 px tall or less`);
    }
  }
});

async function walk(dir) {
  const entries = await readdir(new URL(dir, root), { withFileTypes: true });
  return (await Promise.all(entries.map((e) => (e.isDirectory() ? walk(`${dir}${e.name}/`) : [`${dir}${e.name}`])))).flat();
}
const TEXT = /\.(?:ts|js|cjs|mjs|css|html|json|md)$/;
test('MSGR-27.16 AC3: no green accent value remains under src/ or design/tokens/, and src/ has no raw colour hex outside tokens.css', async () => {
  const files = [...await walk('src/'), ...await walk('design/tokens/')].filter((f) => TEXT.test(f));
  assert.ok(files.includes('src/renderer/tokens.css') && files.includes('design/tokens/msgr-tokens.json') && files.includes('src/renderer/workspace.css'));
  const green = [], raw = [];
  for (const file of files) {
    const text = await read(file);
    for (const value of greens) if (text.toUpperCase().includes(value)) green.push(`${file}: ${value}`);
    if (!file.startsWith('src/') || file === 'src/renderer/tokens.css') continue;
    text.split('\n').forEach((line, i) => {
      // Named exception: the story document's background colours are WIRE strings of the published content schema
      // (MSGR-23.2-ANDROID storyBackgrounds, a closed set the codec compares against), not a colour this app paints.
      if (file === 'src/main/messages-codec.ts' && line.startsWith('export const storyBackgrounds = ')) return;
      // MSGR-23.20-DESKTOP: the same six wire strings, declared once in New story's theme file to paint them as given.
      if (file === 'src/renderer/story-compose.css' && /^ {2}--sc-bg-(?:moss|ocean|plum|clay|ink|rose): #[0-9A-F]{6};/.test(line)) return;
      for (const m of line.matchAll(RAW_HEX)) raw.push(`${file}:${i + 1}: ${m[0]}`);
    });
  }
  assert.deepEqual(green, [], 'no green accent value');
  assert.deepEqual(raw, [], 'no raw colour hex in src/ outside src/renderer/tokens.css');
});

test('MSGR-27.16 AC2: from the committed token values, on-accent >= 12:1 and on-accent-muted >= 4.5:1 on both fade stops, accent >= 4.5:1 on the background', () => {
  const color = (name, mode) => { const v = artifact.color[name]?.[mode]; assert.match(v ?? '', /^#[0-9A-F]{6}$/, `${name}.${mode}`); return v; };
  const pairs = [];
  for (const mode of ['dark', 'light']) {
    for (const stop of ['accent-1', 'accent-2']) {
      pairs.push([mode, 'on-accent', stop, 12], [mode, 'on-accent-muted', stop, 4.5]);
    }
    pairs.push([mode, 'accent', 'bg', 4.5]);
  }
  assert.equal(pairs.length, 10, 'every pair, both themes');
  for (const [mode, fg, bg, min] of pairs) {
    const ratio = contrastRatio(color(fg, mode), color(bg, mode));
    assert.ok(ratio >= min, `${mode}: ${fg} on ${bg} = ${ratio.toFixed(2)} (needs ${min})`);
  }
  // The fade the stylesheets use is exactly the two stops these pairs check.
  assert.deepEqual(artifact.gradient?.['accent-fade']?.stops?.map((s) => s.ref), ['{color.accent-1}', '{color.accent-2}']);
  assert.equal(artifact.gradient['accent-fade'].angle, 135);
});

// ---- MSGR-11.226-DESKTOP: the three review nits deferred at MSGR-27.16's merge. Pre-fix red run retained as
// fixtures/tokens/retained/msgr-11-226-prefix-red.log (fixtures/tokens/prefix-red-msgr-11-226.mjs <base>). ----
test('MSGR-11.226 N1: the unchecked diagnostics checkbox frame has >= 3:1 non-text contrast on the page and on a surface, every context', () => {
  for (const ctx of contexts) {
    const border = computed('shell.css', '.toggle input', 'border', ctx);
    const m = /^2px solid (#[0-9A-F]{6})$/.exec(border);
    assert.ok(m, `${ctx.name}: .toggle input border is a 2 px solid token colour (${border})`);
    for (const ground of ['bg', 'surface']) {
      const back = norm(resolve(`var(--color-${ground})`, ctx.vars));
      const ratio = contrastRatio(m[1], back);
      assert.ok(ratio >= 3, `${ctx.name}: unchecked frame ${m[1]} on ${ground} ${back} = ${ratio.toFixed(2)} (needs 3)`);
    }
    // The checked state is unchanged: the accent fade with no frame.
    assert.equal(computed('shell.css', '.toggle input:checked', 'background', ctx), fade(ctx.mode), `${ctx.name}: checked fill`);
  }
});

test('MSGR-11.226 N1: the New group picker\'s unchecked check box frame has the same >= 3:1 non-text contrast, every context', () => {
  // --gr-check-border is scoped on the panel rule (.group-create, .group-info), not on .group-check itself.
  const panel = componentRules.find((r) => r.file === 'groups.css' && r.selectors.includes('.group-create') && r.decls.some((d) => d.prop === '--gr-check-border'));
  assert.ok(panel, 'groups.css scopes --gr-check-border on the panel');
  const { value } = declared('groups.css', '.group-check', 'border');
  for (const ctx of contexts) {
    const border = norm(resolve(value, { ...ctx.vars, ...declsOf(panel) }));
    const m = /^2px solid (#[0-9A-F]{6})$/.exec(border);
    assert.ok(m, `${ctx.name}: .group-check border is a 2 px solid token colour (${border})`);
    assert.equal(m[1], norm(resolve('var(--color-muted)', ctx.vars)), `${ctx.name}: the same empty frame as .toggle input`);
    for (const ground of ['bg', 'surface']) {
      const back = norm(resolve(`var(--color-${ground})`, ctx.vars));
      const ratio = contrastRatio(m[1], back);
      assert.ok(ratio >= 3, `${ctx.name}: unchecked check box ${m[1]} on ${ground} ${back} = ${ratio.toFixed(2)} (needs 3)`);
    }
  }
});

test('MSGR-11.226 N2: send-in starts from a same-shape gradient in the surface colour, so its fill cross-fades into the accent fade', () => {
  const frame = (sel) => componentRules.find((r) => r.context.keyframes === 'send-in' && r.selectors.includes(sel));
  const start = frame('0%'), settle = frame('55%');
  assert.ok(start && settle, 'send-in has its 0% and 55% frames');
  for (const ctx of contexts) {
    const surface = norm(resolve('var(--color-surface)', ctx.vars));
    // Both frames are linear-gradient(135deg, a 0%, b 100%): image to image, never none to image, so nothing flips mid-way.
    assert.equal(norm(resolve(declsOf(start).background, ctx.vars)), `linear-gradient(135deg,${surface} 0%,${surface} 100%)`, `${ctx.name}: send-in 0%`);
    assert.equal(norm(resolve(declsOf(settle).background, ctx.vars)), fade(ctx.mode), `${ctx.name}: send-in 55%`);
  }
});

test('MSGR-11.226 N3: the repo notes no longer say the warn fade is not imported, while tokens.css and link.css import and use it', async () => {
  const notes = await read('CLAUDE.md');
  assert.ok(!notes.includes('the warn / recv / neutral fades are not imported'), 'the stale named gap is corrected');
  assert.match(notes, /MSGR-11\.226-DESKTOP/, 'the correction is ticket-tagged');
  assert.match(tokensCss, /--color-warn-fade:/, 'tokens.css declares the warn fade');
  for (const ctx of contexts) assert.equal(computed('link.css', '.unlink-confirm', 'background', ctx), norm(resolve('var(--color-warn-fade)', ctx.vars)), `${ctx.name}: unlink confirm`);
  // The dark warn values the fade's text and border use come from the board export, with recorded provenance.
  for (const name of ['warn', 'on-warn', 'warn-1', 'warn-2']) assert.equal(artifact.color[name]?.source?.export, 'DesignSystemMonochrome', `${name} provenance`);
});
