// MSGR-27.6-DESKTOP: the stylesheet reader of test/accent-fade.test.mjs (MSGR-27.16), as a fixture module so the neutral-fade test and
// its pre-fix red run (prefix-red-msgr-27-6.mjs overlays this file next to the test) share it. It reads the PRODUCTION src/renderer
// stylesheets: the generated tokens.css (dark :root, the prefers-color-scheme light block, the [data-theme] overrides, the mode-fixed
// copies) and every component sheet, and resolves a declaration through the custom properties to a concrete value in each System /
// Light / Dark context. No computed-style harness: the measured renderings are test/layout's (npm run layout). The ONE copy of the
// CSS reader: test/accent-fade.test.mjs and test/press.test.mjs (nestedRules, nested rules expanded) import it too.
import { readFile, readdir } from 'node:fs/promises';

export const topSplit = (text, sep) => {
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

/** Rules with their @media / @keyframes context; comments blanked so line numbers hold. Nested (&) rules are not expanded. */
export function rules(css, file) {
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
      else if (body.includes('{')) { /* a nested rule block (press.css): its own reader is test/press.test.mjs */ }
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

export const declsOf = (rule) => Object.fromEntries(rule.decls.map((d) => [d.prop, d.value]));
export const norm = (s) => s.replace(/\s+/g, ' ').replace(/\s*([(),])\s*/g, '$1').trim();

/** press.css's reader (test/press.test.mjs): rules with nested ones EXPANDED (& = the parent's selector list), each with its
 * @media context, the nested prelude it came from and its line; comments blanked. */
export function nestedRules(css, file) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')), out = [];
  const walk = (start, end, ctx) => {
    const decls = []; let buf = '', paren = 0, quote = '';
    const decl = (d) => { const colon = d.indexOf(':'); if (colon > 0) decls.push({ prop: d.slice(0, colon).trim(), value: d.slice(colon + 1).trim() }); };
    for (let i = start; i < end; i++) {
      const c = text[i];
      if (quote) { buf += c; if (c === quote && text[i - 1] !== '\\') quote = ''; continue; }
      if (c === '"' || c === "'") { quote = c; buf += c; continue; }
      if (c === '(' || c === '[') paren++; else if (c === ')' || c === ']') paren--;
      if (c === ';' && paren === 0) { decl(buf); buf = ''; continue; }
      if (c === '{' && paren === 0) {
        const prelude = buf.trim(); buf = '';
        let depth = 1, j = i + 1, q = '';
        for (; depth && j < end; j++) { const d = text[j]; if (q) { if (d === q) q = ''; } else if (d === '"' || d === "'") q = d; else if (d === '{') depth++; else if (d === '}') depth--; }
        if (/^@(media|supports)\b/.test(prelude)) walk(i + 1, j - 1, { ...ctx, media: prelude });
        else if (prelude.startsWith('@keyframes')) walk(i + 1, j - 1, { ...ctx, keyframes: prelude.slice(10).trim(), selectors: null });
        else {
          const own = topSplit(prelude, ',');
          const selectors = ctx.selectors ? own.flatMap((s) => ctx.selectors.map((p) => (s.includes('&') ? s.split('&').join(p) : `${p} ${s}`))) : own;
          walk(i + 1, j - 1, { ...ctx, selectors, prelude: ctx.selectors ? prelude : null, line: text.slice(0, i).split('\n').length });
        }
        i = j - 1; continue;
      }
      buf += c;
    }
    decl(buf);
    if (ctx.selectors && decls.length) out.push({ file, line: ctx.line, media: ctx.media ?? null, nested: ctx.prelude, selectors: ctx.selectors, decls });
  };
  walk(0, text.length, {});
  return out;
}

/** Substitute var() references (with fallbacks) through `vars`; names `keep` matches stay as written; an unresolvable one throws. */
export function resolve(value, vars, keep = () => false, seen = new Set()) {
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

/** Load the production sheets under `root` (a URL ending in the repo root); `sheetOverride` replaces one sheet's text (a mutated candidate). */
export async function loadCascade(root, sheetOverride = {}) {
  const read = (path) => readFile(new URL(path, root), 'utf8');
  const tokensCss = await read('src/renderer/tokens.css');
  const sheetNames = (await readdir(new URL('src/renderer/', root))).filter((f) => f.endsWith('.css') && f !== 'tokens.css').sort();
  const sheets = Object.fromEntries(await Promise.all(sheetNames.map(async (f) => [f, sheetOverride[f] ?? await read(`src/renderer/${f}`)])));
  const tokenRules = rules(tokensCss, 'tokens.css');
  const componentRules = Object.entries(sheets).flatMap(([file, css]) => rules(css, file));
  const componentRoot = Object.assign({}, ...componentRules.filter((r) => !r.context.media && !r.context.keyframes && r.selectors.join() === ':root').map(declsOf));

  // The token blocks a document matches for an OS scheme and an explicit html[data-theme] (absent = System), in cascade order.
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

  /** Every plain (no @media / @keyframes) declaration of `prop` for rules naming exactly `selector`, in `file` (in source order). */
  const hits = (file, selector, prop) => componentRules.filter((r) => r.file === file && !r.context.media && !r.context.keyframes && r.selectors.includes(selector))
    .flatMap((r) => r.decls.filter((d) => d.prop === prop).map((d) => ({ ...d, rule: r })));
  /** The LAST such declaration, or null. */
  const declared = (file, selector, prop) => hits(file, selector, prop).at(-1) ?? null;
  /** `prop` of `selector` resolved to concrete values in a context; null when nothing declares it. */
  const computed = (file, selector, prop, ctx) => {
    const hit = declared(file, selector, prop);
    return hit && norm(resolve(hit.value, { ...ctx.vars, ...Object.fromEntries(hit.rule.decls.filter((d) => d.prop.startsWith('--')).map((d) => [d.prop, d.value])) }));
  };
  return { tokensCss, sheets, tokenRules, componentRules, contexts, hits, declared, computed, read };
}
