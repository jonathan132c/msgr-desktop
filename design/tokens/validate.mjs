// MSGR design-token validator (MSGR-12.3-DESKTOP). Pure, dependency-free functions over the platform-neutral
// artifact design/tokens/msgr-tokens.json, so the desktop gate (test/design-tokens.test.mjs) and any mobile
// consumer can run the same checks under plain node. Every check returns findings or throws a TokenError whose
// message names the offending token; nothing here reads the filesystem.

export class TokenError extends Error { name = 'TokenError'; }
const fail = (message) => { throw new TokenError(message); };

const SEMVER = /^\d+\.\d+\.\d+$/;
const HEX = /^#[0-9A-Fa-f]{6}$/;
const REF = /^\{color\.([a-z0-9-]+)\}$/;
export const FORMAT = 'msgr-design-tokens/1';
export const MIN_TEXT_CONTRAST = 4.5;

/** Parse (text or object) and check the artifact shape; returns the artifact. Throws a named TokenError. */
export function parseArtifact(input) {
  const a = typeof input === 'string' ? JSON.parse(input) : input;
  if (a === null || typeof a !== 'object') fail('artifact is not an object');
  if (a.format !== FORMAT) fail(`artifact format must be ${FORMAT}, got ${a.format}`);
  if (typeof a.version !== 'string' || !SEMVER.test(a.version)) fail(`artifact version must be semver, got ${a.version}`);
  if (!Array.isArray(a.modes) || a.modes.join() !== 'dark,light') fail('artifact modes must be exactly [dark, light]');
  if (a.color === null || typeof a.color !== 'object') fail('artifact has no color tokens');
  for (const [name, token] of Object.entries(a.color)) {
    if (token === null || typeof token !== 'object') fail(`color.${name}: not a token object`);
    if ('ref' in token) { if (!REF.test(token.ref)) fail(`color.${name}: malformed reference ${token.ref}`); continue; }
    for (const mode of a.modes) {
      const value = token[mode];
      if (value !== null && !(typeof value === 'string' && HEX.test(value))) fail(`color.${name}.${mode}: not a #RRGGBB hex or null`);
    }
  }
  for (const [name, g] of Object.entries(a.gradient ?? {})) {
    if (Object.hasOwn(a.color, name)) fail(`gradient.${name}: collides with color.${name}`);
    if (g === null || typeof g !== 'object' || !Number.isInteger(g.angle)) fail(`gradient.${name}: needs an integer angle`);
    if (!Array.isArray(g.stops) || g.stops.length < 2) fail(`gradient.${name}: needs at least two stops`);
    for (const stop of g.stops) {
      if (!REF.test(stop?.ref ?? '')) fail(`gradient.${name}: stop ${stop?.ref} is not a {color.*} reference`);
      if (!/^\d+(\.\d+)?%$/.test(stop.at ?? '')) fail(`gradient.${name}: stop position ${stop.at} is not a percentage`);
    }
  }
  const { desktop, touch } = a.hitTarget ?? {};
  if (!Number.isInteger(desktop) || !Number.isInteger(touch)) fail('artifact hitTarget must name integer desktop and touch minima');
  return a;
}

/** MSGR-27.16: a gradient token (artifact.gradient, e.g. accent-fade) as CSS over the colour custom properties named by
 *  `prefix` (--color- or a mode-fixed --dark-color- / --light-color-), so each theme scope re-resolves its own stops. */
const gradientCss = (g, prefix) =>
  `linear-gradient(${g.angle}deg, ${g.stops.map((s) => `var(${prefix}${REF.exec(s.ref)[1]}) ${s.at}`).join(', ')})`;
/** The gradient exactly as the artboard authors it, for its provenance citation. */
const authoredGradient = (name, g) =>
  `--${name}:linear-gradient(${g.angle}deg,${g.stops.map((s) => `var(--${REF.exec(s.ref)[1]}) ${s.at}`).join(',')})`;

/** Resolve a color token (or a {color.x} reference) to its token object, following aliases. Dangling = TokenError. */
export function resolveColor(artifact, nameOrRef) {
  let name = REF.exec(nameOrRef)?.[1] ?? nameOrRef;
  const seen = new Set();
  for (;;) {
    if (seen.has(name)) fail(`circular token reference through color.${name}`);
    seen.add(name);
    const token = Object.hasOwn(artifact.color, name) ? artifact.color[name] : undefined;
    if (token === undefined) fail(`dangling token reference {color.${name}}`);
    if (!('ref' in token)) return token;
    name = REF.exec(token.ref)?.[1] ?? fail(`color.${name}: malformed reference ${token.ref}`);
  }
}

/** Every reference in the artifact (color aliases and contrast pairs) must resolve. Returns the refs checked. */
export function resolveRefs(artifact) {
  const refs = [...Object.values(artifact.color).filter((t) => 'ref' in t).map((t) => t.ref),
    ...(artifact.contrastPairs ?? []).flatMap((p) => [p.fg, p.bg]),
    ...Object.values(artifact.gradient ?? {}).flatMap((g) => g.stops.map((s) => s.ref))];
  for (const ref of refs) resolveColor(artifact, ref);
  return refs;
}

/** WCAG 2.x relative luminance of a #RRGGBB color. */
export function relativeLuminance(hex) {
  if (!HEX.test(hex)) fail(`not a #RRGGBB hex: ${hex}`);
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio (1..21), unrounded: WCAG forbids rounding up to meet a threshold. */
export function contrastRatio(fg, bg) {
  const [hi, lo] = [relativeLuminance(fg), relativeLuminance(bg)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Text contrast for one mode. A pair whose colors have no value in that mode is UNEVALUATED (incomplete
 * evidence), never counted as passing. Returns { mode, evaluated, failures, unevaluated }.
 */
export function checkContrast(artifact, mode, min = MIN_TEXT_CONTRAST) {
  const evaluated = []; const unevaluated = [];
  for (const pair of artifact.contrastPairs ?? []) {
    const fg = resolveColor(artifact, pair.fg)[mode]; const bg = resolveColor(artifact, pair.bg)[mode];
    if (fg == null || bg == null) { unevaluated.push(pair.role); continue; }
    evaluated.push({ role: pair.role, fg, bg, ratio: contrastRatio(fg, bg) });
  }
  return { mode, evaluated, failures: evaluated.filter((p) => !(p.ratio >= min)), unevaluated };
}

/** Every interactive size token must meet the minimum of every platform it is declared for. Returns failures. */
export function checkHitTargets(artifact) {
  const failures = [];
  for (const [name, token] of Object.entries(artifact.size ?? {})) {
    if (token.interactive !== true) continue;
    for (const platform of token.platforms ?? []) {
      const minimum = artifact.hitTarget[platform];
      if (!Number.isInteger(minimum)) failures.push(`size.${name}: unknown platform ${platform}`);
      else if (!(token.value >= minimum)) failures.push(`size.${name}: ${token.value}px is below the ${platform} hit-target minimum of ${minimum}px`);
    }
  }
  return failures;
}

/**
 * No guessed values: every literal color/font/size value must cite an export line that contains it, and a light
 * value may exist only with its own lightSource. `exportsText` maps an export id to that export's committed text.
 */
export function checkProvenance(artifact, exportsText) {
  const failures = [];
  const cites = (label, value, source) => {
    const text = exportsText[source?.export];
    const line = text?.split('\n')[(source?.line ?? 0) - 1];
    if (line === undefined) failures.push(`${label}: no source export line for ${value}`);
    else if (!line.toLowerCase().includes(String(value).toLowerCase())) failures.push(`${label}: ${value} is not on ${source.export} line ${source.line}`);
  };
  for (const [name, token] of Object.entries(artifact.color)) {
    if ('ref' in token) continue;
    if (token.dark != null) cites(`color.${name}.dark`, token.dark, token.source);
    if (token.light != null) {
      if (token.lightSource === undefined) failures.push(`color.${name}.light: ${token.light} has no light-mode provenance`);
      else cites(`color.${name}.light`, token.light, token.lightSource);
    }
  }
  for (const [name, g] of Object.entries(artifact.gradient ?? {})) cites(`gradient.${name}`, authoredGradient(name, g), g.source);
  for (const [name, font] of Object.entries(artifact.font ?? {})) cites(`font.${name}`, font.family, font.source);
  for (const [name, radius] of Object.entries(artifact.radius?.named ?? {})) cites(`radius.${name}`, `${radius.value}px`, radius.source);
  for (const [name, size] of Object.entries(artifact.size ?? {})) cites(`size.${name}`, `${size.value}px`, size.source);
  for (const [name, token] of Object.entries(artifact.toast ?? {})) cites(`toast.${name}`, token.value, token.source);
  return failures;
}

/** The named missing inputs (artboards and the canonical token export) this artifact is still waiting on. */
export const missingPrerequisites = (artifact) => (artifact.prerequisites ?? []).filter((p) => p.status === 'missing').map((p) => p.name);

// MSGR-16.5-DESKTOP AC2: the OS text size reaches the renderer only as the rem base, so the toast TYPE sizes render as rem
// of the authored px (the artifact keeps the cited px). An explicit list: the dimension tokens also end in -size.
const TOAST_FONT_SIZES = ['body-size', 'now-size'];
const toastCss = (name, value) => {
  const px = /^(\d+(?:\.\d+)?)px$/.exec(value);
  return TOAST_FONT_SIZES.includes(name) && px ? `${Number(px[1]) / 16}rem` : value;
};

const FONT_FALLBACK ={ display: 'system-ui, sans-serif', body: 'system-ui, sans-serif', mono: 'ui-monospace, monospace' };

/** Deterministic CSS custom-property rendering of one mode: the desktop renderer's only theme file. */
export function renderCss(artifact, mode = 'dark') {
  if (!artifact.modes.includes(mode)) fail(`unknown mode ${mode}`);
  for (const name of Object.keys(artifact.color)) {
    if (resolveColor(artifact, name)[mode] == null) fail(`color.${name}.${mode}: missing value`);
  }
  const lines = [`/* Generated from design/tokens/msgr-tokens.json v${artifact.version} by scripts/render-tokens.mjs; do not hand-edit. */`,
    `/* Mode: ${mode}. Names and values come from the Design system canvas. */`, ':root {'];
  for (const [name, token] of Object.entries(artifact.color)) {
    if ('ref' in token) { resolveColor(artifact, token.ref); lines.push(`  --color-${name}: var(--color-${REF.exec(token.ref)[1]});`); }
    else if (token[mode] != null) lines.push(`  --color-${name}: ${token[mode]};`);
  }
  for (const [name, g] of Object.entries(artifact.gradient ?? {})) lines.push(`  --color-${name}: ${gradientCss(g, '--color-')};`);
  for (const [name, font] of Object.entries(artifact.font ?? {})) lines.push(`  --font-${name}: '${font.family}', ${FONT_FALLBACK[name] ?? 'sans-serif'};`);
  (artifact.radius?.scale ?? []).forEach((v, i) => lines.push(`  --radius-${i + 1}: ${v}px;`));
  for (const [name, radius] of Object.entries(artifact.radius?.named ?? {})) lines.push(`  --radius-${name}: ${radius.value}px;`);
  (artifact.spacing?.scale ?? []).forEach((v, i) => lines.push(`  --space-${i + 1}: ${v}px;`));
  for (const [name, size] of Object.entries(artifact.size ?? {})) lines.push(`  --size-${name}: ${size.value}px;`);
  for (const [name, token] of Object.entries(artifact.toast ?? {})) lines.push(`  --toast-${name}: ${toastCss(name, token.value)};`);
  lines.push(`  --hit-target-desktop: ${artifact.hitTarget.desktop}px;`, `  --hit-target-touch: ${artifact.hitTarget.touch}px;`, '}');
  return lines.join('\n') + '\n';
}

/** Dark default, with the same canonical light values when the OS requests light mode. Like the design of record's
 *  theme root (system / light / dark), an explicit html[data-theme] wins over the OS: "light" applies the light values
 *  in any OS mode and "dark" keeps the dark default even when the OS requests light (MSGR-13.1-DESKTOP rail toggle). */
export function renderThemeCss(artifact) {
  const light = renderCss(artifact, 'light').split('\n').filter(Boolean);
  const scoped = (selector, indent) => light.map((line) => indent + (line === ':root {' ? `${selector} {` : line)).join('\n');
  return renderCss(artifact, 'dark') + '\n@media (prefers-color-scheme: light) {\n' + scoped(':root:not([data-theme="dark"])', '  ') +
    '\n}\n\n' + scoped(':root[data-theme="light"]', '') + '\n\n' + renderFixedModeCss(artifact);
}

/** MSGR-16.5-DESKTOP: every mode's colours again under a mode-fixed name (--<mode>-color-<name>) that no theme switch
 *  changes, for a preview that must show a mode other than the active one (Settings > Appearance), so it reads the shared
 *  token values instead of a hand copy. Same artifact, same values, same refs. */
export function renderFixedModeCss(artifact) {
  const lines = [`/* Generated from design/tokens/msgr-tokens.json v${artifact.version} by scripts/render-tokens.mjs; do not hand-edit. */`,
    '/* Every mode\'s colours under a mode-fixed name, for previews of a mode other than the active one. */', ':root {'];
  for (const mode of ['dark', 'light']) {
    if (!artifact.modes.includes(mode)) fail(`unknown mode ${mode}`);
    for (const [name, token] of Object.entries(artifact.color)) {
      if ('ref' in token) lines.push(`  --${mode}-color-${name}: var(--${mode}-color-${REF.exec(token.ref)[1]});`);
      else if (token[mode] != null) lines.push(`  --${mode}-color-${name}: ${token[mode]};`);
      else fail(`color.${name}.${mode}: missing value`);
    }
    for (const [name, g] of Object.entries(artifact.gradient ?? {})) lines.push(`  --${mode}-color-${name}: ${gradientCss(g, `--${mode}-color-`)};`);
  }
  lines.push('}');
  return lines.join('\n') + '\n';
}
