// TEST BUILD ONLY (MSGR-30.3-DESKTOP): the badge's colours as the SHIPPED stylesheets resolve them, per theme context, with no
// browser. tokens.css is read as the generated file it is (its dark :root block, the prefers-color-scheme light block and the
// html[data-theme] override, in that cascade order) and verified-badge.css is read rule by rule; each var() is substituted from the
// context's token map. The four contexts the ticket names: System with the OS dark, System with the OS light, explicit Light and
// explicit Dark. An unknown token selector or media query fails loudly, so a new token block cannot be silently skipped.
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(`../../../${path}`, import.meta.url), 'utf8');

/** Rules of one stylesheet with their @media prelude; comments blanked. */
function rulesOf(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const walk = (start, end, media) => {
    let i = start;
    for (;;) {
      const open = text.indexOf('{', i);
      if (open < 0 || open >= end) return;
      let depth = 1, j = open + 1;
      while (depth && j < end) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++; }
      const prelude = text.slice(i, open).trim(), body = text.slice(open + 1, j - 1);
      if (/^@media\b/.test(prelude)) walk(open + 1, j - 1, prelude);
      else out.push({ media, selectors: prelude.split(',').map((s) => s.trim()), decls: Object.fromEntries(body.split(';').map((d) => d.trim()).filter(Boolean)
        .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()])) });
      i = j;
    }
  };
  walk(0, text.length, null);
  return out;
}

/** The token map a document sees: `os` is the OS scheme, `theme` the html[data-theme] value (undefined = System). */
function tokenVars(tokensRules, os, theme) {
  const matched = [];
  tokensRules.forEach((rule, order) => {
    if (rule.media && rule.media !== '@media (prefers-color-scheme: light)') throw new Error(`unknown token media ${rule.media}`);
    if (rule.media && os !== 'light') return;
    for (const selector of rule.selectors) {
      const m = /^:root(?::not\(\[data-theme="(dark|light)"\]\)|\[data-theme="(dark|light)"\])?$/.exec(selector);
      if (!m) throw new Error(`unknown token selector ${selector}`);
      if (m[1] && theme === m[1]) continue;
      if (m[2] && theme !== m[2]) continue;
      matched.push({ spec: m[1] || m[2] ? 2 : 1, order, rule });
    }
  });
  matched.sort((a, b) => a.spec - b.spec || a.order - b.order);
  return Object.assign({}, ...matched.map((m) => m.rule.decls));
}

/** Substitutes var(--name) (and its fallbacks) through `vars`; an unresolved name throws. */
function resolve(value, vars, seen = new Set()) {
  return value.replace(/var\(\s*(--[a-z0-9-]+)\s*(?:,\s*([^)]*))?\)/gi, (_all, name, fallback) => {
    if (Object.hasOwn(vars, name) && !seen.has(name)) return resolve(vars[name], vars, new Set([...seen, name]));
    if (fallback !== undefined) return resolve(fallback, vars, seen);
    throw new Error(`unresolved ${name}`);
  });
}

export const contexts = Object.freeze([
  { name: 'System (OS dark)', os: 'dark', theme: undefined, mode: 'dark' }, { name: 'System (OS light)', os: 'light', theme: undefined, mode: 'light' },
  { name: 'explicit Light', os: 'dark', theme: 'light', mode: 'light' }, { name: 'explicit Dark', os: 'light', theme: 'dark', mode: 'dark' }]);

/** MSGR-33.8-DESKTOP: what shots-dot.css paints for `[data-shots-dot]` in `context`, every var() resolved through the shipped tokens. */
export async function shotsDotStyle(context) {
  const [tokens, dot] = await Promise.all([read('src/renderer/tokens.css'), read('src/renderer/shots-dot.css')]);
  const rules = rulesOf(dot), vars = { ...tokenVars(rulesOf(tokens), context.os, context.theme) };
  for (const rule of rules) if (rule.selectors.includes(':root')) Object.assign(vars, rule.decls);
  const decl = (selector, prop) => {
    const hits = rules.filter((r) => !r.media && r.selectors.includes(selector) && r.decls[prop] !== undefined);
    if (hits.length === 0) throw new Error(`shots-dot.css: ${selector} declares no ${prop}`);
    return resolve(hits.at(-1).decls[prop], vars);
  };
  const dotRule = '[data-shots-dot]';
  return { position: decl(dotRule, 'position'), top: decl(dotRule, 'top'), left: decl(dotRule, 'left'), width: decl(dotRule, 'width'), height: decl(dotRule, 'height'),
    radius: decl(dotRule, 'border-radius'), background: decl(dotRule, 'background'), ring: decl(dotRule, 'box-shadow'), layer: decl(dotRule, 'z-index'),
    host: { position: decl('.avatar[data-shots="true"]', 'position'), overflow: decl('.avatar[data-shots="true"]', 'overflow') },
    min: vars['--sd-min'], share: vars['--sd-share'], page: vars['--color-bg'], warn: vars['--color-warn'],
    warnFade: resolve('var(--color-warn-fade)', vars) };
}

/** One compound selector (`#id.class[attr="v"]`, an optional tag) parsed; null when it holds anything else (a pseudo-class, `*`). */
function compoundOf(text) {
  const parts = { tag: null, ids: [], classes: [], attrs: [] };
  const re = /^([a-z][a-z0-9-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/gy;
  let i = 0;
  for (let m; i < text.length && (re.lastIndex = i, m = re.exec(text)); i = re.lastIndex) {
    if (m[1]) parts.tag = m[1]; else if (m[2]) parts.ids.push(m[2]); else if (m[3]) parts.classes.push(m[3]); else parts.attrs.push([m[4], m[5]]);
  }
  return i === text.length && text.length > 0 ? parts : null;
}
const matches = (c, el) => (c.tag === null || c.tag === el.tag) && c.ids.every((id) => el.id === id) && c.classes.every((k) => el.classes.includes(k))
  && c.attrs.every(([name, value]) => Object.hasOwn(el.attrs, name) && (value === undefined || el.attrs[name] === value));

/**
 * MSGR-33.8-DESKTOP: the cascaded value of `prop` on `host` ({tag, id, classes, attrs, ancestors: [same shape]}) over the shipped
 * stylesheets in index.html's load order (workspace.css, verified-badge.css, shots-dot.css): the matching non-media rules ranked by
 * (id, class/attr, tag) specificity, then by source order. Descendant / child selectors match their last compound on the host and
 * every earlier compound on some ancestor; a selector with a pseudo-class or another combinator is skipped (no static state).
 */
export async function cascadedOn(host, prop) {
  const sheets = await Promise.all(['workspace.css', 'verified-badge.css', 'shots-dot.css'].map((name) => read(`src/renderer/${name}`)));
  let order = 0, best = null;
  for (const rule of sheets.flatMap(rulesOf)) {
    order++;
    if (rule.media || rule.decls[prop] === undefined) continue;
    for (const selector of rule.selectors) {
      if (selector.startsWith('@') || /[:+~*]/.test(selector)) continue;
      const compounds = selector.replace(/\s*>\s*/g, ' ').split(/\s+/).map(compoundOf);
      if (compounds.some((c) => c === null)) continue;
      const last = compounds.at(-1);
      if (!matches(last, host) || !compounds.slice(0, -1).every((c) => host.ancestors.some((a) => matches(c, a)))) continue;
      const spec = compounds.reduce((s, c) => [s[0] + c.ids.length, s[1] + c.classes.length + c.attrs.length, s[2] + (c.tag ? 1 : 0)], [0, 0, 0]);
      const rank = [...spec, order];
      const k = best === null ? -1 : rank.findIndex((v, n) => v !== best.rank[n]);
      if (best === null || (k >= 0 && rank[k] > best.rank[k])) best = { rank, value: rule.decls[prop], selector };
    }
  }
  return best;
}

/** What verified-badge.css paints in `context`: the gradient stops, the ring, the check and the named sizes, all resolved. */
export async function badgeColours(context) {
  const [tokens, badge] = await Promise.all([read('src/renderer/tokens.css'), read('src/renderer/verified-badge.css')]);
  const rules = rulesOf(badge), vars = { ...tokenVars(rulesOf(tokens), context.os, context.theme) };
  for (const rule of rules) if (rule.selectors.includes(':root')) Object.assign(vars, rule.decls);
  const decl = (selector, prop) => {
    const hits = rules.filter((r) => !r.media && r.selectors.includes(selector) && r.decls[prop] !== undefined);
    if (hits.length === 0) throw new Error(`verified-badge.css: ${selector} declares no ${prop}`);
    return resolve(hits.at(-1).decls[prop], vars);
  };
  return { stopFrom: decl('.verified-fade-from', 'stop-color'), stopTo: decl('.verified-fade-to', 'stop-color'),
    sealFill: decl('.verified-seal', 'fill'), sealStroke: decl('.verified-seal', 'stroke'), sealWidth: decl('.verified-seal', 'stroke-width'), sealOrder: decl('.verified-seal', 'paint-order'),
    checkFill: decl('.verified-check', 'fill'), checkStroke: decl('.verified-check', 'stroke'), checkWidth: decl('.verified-check', 'stroke-width'),
    checkCap: decl('.verified-check', 'stroke-linecap'), checkJoin: decl('.verified-check', 'stroke-linejoin'),
    avatarSize: vars['--vb-avatar-size'], avatarOffset: vars['--vb-avatar-offset'], nameGap: vars['--vb-name-gap'], nameSize: vars['--vb-name-size'] };
}
