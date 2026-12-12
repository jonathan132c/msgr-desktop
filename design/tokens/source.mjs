// Read authored design data without executing prototype JavaScript.
import { createHash } from 'node:crypto';
import { checkContrast, checkHitTargets, checkProvenance, parseArtifact, resolveRefs, TokenError } from './validate.mjs';

const fail = (message) => { throw new TokenError(message); };
export const requiredExports = ['DesignSystem', 'Desktop', 'DesktopLink', 'DesktopMultiChat', 'DesktopAddMembers', 'DesktopCall'];
const hash = (text) => createHash('sha256').update(text).digest('hex');
const lineOf = (text, needle) => {
  const index = text.split('\n').findIndex((line) => line.includes(needle));
  if (index < 0) fail(`source is missing ${needle}`);
  return index + 1;
};

// Component values sourced from the authored app pane, without executing its prototype controls. Keep the shared
// canvas palette/radius/spacing names intact: this artboard also uses component dimensions outside those scales.
export function toastTokens(text) {
  const entries = [
    ['inset', '16px', 'position: absolute; top: 16px; right: 16px; width: 360px'],
    ['width', '360px', 'position: absolute; top: 16px; right: 16px; width: 360px'],
    ['gap', '10px', 'class="toast-in" role="status"'], ['radius', '20px', 'class="toast-in" role="status"'],
    ['border', '1px', 'class="toast-in" role="status"'], ['padding', '14px', 'class="toast-in" role="status"'],
    ['shadow', '0 16px 40px rgba(0,0,0,0.45)', 'class="toast-in" role="status"'],
    ['avatar-size', '40px', '{{t.initials}}'], ['avatar-radius', '13px', '{{t.initials}}'],
    ['weight', '600', '{{t.initials}}'], ['body-size', '14px', '{{t.body}}'], ['now-size', '12px', '{{t.name}}</span><span'],
    ['open-gap', '12px', 'aria-label="Open {{t.name}}"'], ['copy-gap', '2px', '{{t.body}}'],
    ['line-height', '1.35', '{{t.body}}'], ['dismiss-size', '32px', 'aria-label="Dismiss"'],
    ['dismiss-inset', '8px', 'aria-label="Dismiss"'], ['dismiss-radius', '10px', 'aria-label="Dismiss"'],
    ['reply-gap', '8px', 'placeholder="Reply to {{t.first}}"'], ['reply-height', '38px', 'placeholder="Reply to {{t.first}}"'],
    ['reply-radius', '12px', 'placeholder="Reply to {{t.first}}"'], ['field-padding', '12px', 'placeholder="Reply to {{t.first}}"'],
    ['duration', '260ms', '.toast-in{animation:toast-in'], ['easing', 'cubic-bezier(.2,.9,.3,1.1)', '.toast-in{animation:toast-in'],
    ['entry-distance', '24px', '@keyframes toast-in']
  ];
  return Object.fromEntries(entries.map(([name, value, needle]) => {
    const line = lineOf(text, needle);
    if (!text.split('\n')[line - 1].includes(value)) fail(`toast.${name}: missing authored value ${value}`);
    return [name, { value, source: { export: 'DesktopInAppNotification', line } }];
  }));
}

// MSGR-27.16: the colours come from the CURRENT Design system artboard (export DesignSystemMonochrome); fonts, radii and
// spacing still come from the retained DesignSystem export, which shares them.
export const paletteExport = 'DesignSystemMonochrome';

// The custom properties one theme-root mode declares: every unscoped `.theme-root{...}` block in source order, then (light)
// the `[data-theme="light"]` block over them. Later declarations win, as in the artboard's own cascade.
function themeDeclarations(text, mode) {
  const blocks = [...text.matchAll(/\.theme-root\{([^}]+)\}/g)].map((m) => m[1]);
  if (mode === 'light') blocks.push(...[...text.matchAll(/\.theme-root\[data-theme="light"\]\{([^}]+)\}/g)].map((m) => m[1]));
  const declared = {};
  for (const block of blocks) for (const [, name, value] of block.matchAll(/--([a-z0-9-]+):([^;]+)/g)) declared[name] = value;
  return declared;
}

/** The artboard's named palette table (MSGR-27.16: at least the 24 names it started with, now 33), each row's dark and
 *  light value checked against the theme CSS the artboard actually renders. */
export function canvasPalette(text, exportId = paletteExport) {
  const table = text?.match(/var T = \[([\s\S]*?)\n\];/)?.[1] ?? '';
  const rows = [...table.matchAll(/\['([a-z0-9-]+)', '([^']+)', '(#[A-Fa-f0-9]{6})', '(#[A-Fa-f0-9]{6})'\]/g)];
  if (rows.length < 24 || new Set(rows.map((r) => r[1])).size !== rows.length) fail('canvas must contain at least 24 distinct named colors');
  const css = { dark: themeDeclarations(text, 'dark'), light: themeDeclarations(text, 'light') };
  return Object.fromEntries(rows.map(([row, name, role, d, l]) => {
    for (const [mode, value] of [['dark', d], ['light', l]]) {
      if (css[mode][name] !== value) fail(`canvas ${name}.${mode}: table and CSS disagree`);
    }
    const source = { export: exportId, line: lineOf(text, row) };
    return [name, { dark: d, light: l, role, source, lightSource: { ...source } }];
  }));
}

/** MSGR-27.16: the artboard's two-tone fades this artifact carries, read from their authored theme-root declaration
 *  (`--accent-fade:linear-gradient(135deg,var(--accent-1) 0%,var(--accent-2) 100%)`); each stop names a palette colour.
 *  MSGR-27.6: the secondary controls' `--neutral-fade` (neutral-1 to neutral-2) joins them.
 *  MSGR-27.15: so does the received bubble's `--recv-fade` (recv-1 to recv-2); appended, never reordered. */
export const gradientNames = ['accent-fade', 'warn-fade', 'neutral-fade', 'recv-fade'];
export function canvasGradients(text, exportId = paletteExport) {
  return Object.fromEntries(gradientNames.map((name) => {
    const at = text.split('\n').findIndex((line) => line.includes(`--${name}:linear-gradient(`));
    if (at < 0) fail(`canvas is missing --${name}`);
    const m = new RegExp(`--${name}:linear-gradient\\((\\d+)deg,((?:var\\(--[a-z0-9-]+\\) \\d+%,?)+)\\)`).exec(text.split('\n')[at]);
    if (!m) fail(`canvas --${name}: not a linear-gradient of palette stops`);
    const stops = [...m[2].matchAll(/var\(--([a-z0-9-]+)\) (\d+%)/g)].map(([, ref, pos]) => ({ ref: `{color.${ref}}`, at: pos }));
    return [name, { angle: Number(m[1]), stops, source: { export: exportId, line: at + 1 } }];
  }));
}

// A role whose background is a fade this artifact carries is checked against BOTH of its stops, so the contrast evidence
// covers the whole gradient: the bare `fade` is the accent fade ('on-accent on fade'), `warn fade` the warn fade
// ('on-warn on warn fade', the destructive button's fill: on-warn is white, which only the fade, never the flat warn
// text colour, carries at 4.5:1). MSGR-27.15: 'recv-muted on recv fade' is the received bubble's timestamp.
const fadeStops = { fade: ['accent-1', 'accent-2'], 'warn fade': ['warn-1', 'warn-2'], 'recv fade': ['recv-1', 'recv-2'] };
function canvasPairs(text) {
  const table = text.match(/var C = (\[.*\]);/)?.[1] ?? '';
  const roles = [...table.matchAll(/\['([a-z0-9-]+) on ([a-z0-9-]+(?: fade)?)', '[0-9.]+ \/ [0-9.]+'\]/g)];
  if (!roles.length) fail('canvas has no contrast pairs');
  return roles.flatMap(([, fg, bg]) => (fadeStops[bg] ?? (bg.endsWith(' fade') ? [] : [bg]))
    .map((b) => ({ role: `${fg} on ${b}`, fg: `{color.${fg}}`, bg: `{color.${b}}` })));
}

export function artifactFromCanvas(exportsText, manifest) {
  const text = exportsText.DesignSystem, palette = exportsText[paletteExport];
  if (!palette) fail(`missing required export ${paletteExport}`);
  const radiusRow = text.match(/radii: (\[\[.*?\]\])\.map/)?.[1] ?? '';
  const spacingRow = text.match(/spaces: (\[[\d, ]+\])\.map/)?.[1] ?? '';
  const scale = [...radiusRow.matchAll(/\[(\d+),/g)].map((m) => Number(m[1]));
  const spacing = JSON.parse(spacingRow || '[]');
  // MSGR-21.3: the motion artboard's 15 px starting radius is also the shared 44 px control radius in this
  // already-retained export. Keep its named token separate from the unchanged DesignSystem radius scale.
  const controlLine = exportsText.DesktopMultiChat?.split('\n').find((line) => line.includes('aria-label="New message"'));
  const controlRadius = controlLine?.match(/border-radius: (\d+)px;/)?.[1];
  if (!controlRadius) fail('DesktopMultiChat is missing the New message control radius');
  const fonts = { display: 'Bricolage Grotesque', body: 'Hanken Grotesk', mono: 'JetBrains Mono' };
  const a = { format: 'msgr-design-tokens/1', version: '1.0.0', ticket: 'MSGR-12.3-DESKTOP',
    modes: ['dark', 'light'], exports: manifest, color: canvasPalette(palette), gradient: canvasGradients(palette),
    font: Object.fromEntries(Object.entries(fonts).map(([name, family]) => [name, { family,
      source: { export: 'DesignSystem', line: lineOf(text, `font-family: '${family}'`) } }])),
    radius: { scale, source: { export: 'DesignSystem', line: lineOf(text, 'radii: ') },
      named: { control: { value: Number(controlRadius),
        source: { export: 'DesktopMultiChat', line: lineOf(exportsText.DesktopMultiChat, controlLine) } } } },
    spacing: { scale: spacing, source: { export: 'DesignSystem', line: lineOf(text, 'spaces: ') } },
    hitTarget: { desktop: 32, touch: 44 },
    size: Object.fromEntries([['control-sm', 36, ['desktop']], ['control', 44, ['desktop', 'touch']], ['control-lg', 48, ['desktop', 'touch']]]
      .map(([name, value, platforms]) => [name, { value, interactive: true, platforms,
        source: { export: 'Desktop', line: lineOf(exportsText.Desktop, `height: ${value}px`) } }])),
    toast: toastTokens(exportsText.DesktopInAppNotification),
    contrastPairs: canvasPairs(palette), prerequisites: [] };
  return parseArtifact(a);
}

// Release/generation gate: missing evidence is an error, never a successful empty report.
export function assertReleaseReady(artifact, exportsText) {
  const a = parseArtifact(artifact);
  for (const id of requiredExports) if (!a.exports?.[id] || !exportsText[id]) fail(`missing required export ${id}`);
  for (const id of ['DesktopInAppNotification', paletteExport]) if (!a.exports?.[id] || !exportsText[id]) fail(`missing required export ${id}`);
  for (const [id, entry] of Object.entries(a.exports)) {
    if (!exportsText[id] || hash(exportsText[id]) !== entry.sha256) fail(`export digest mismatch: ${id}`);
  }
  const expected = artifactFromCanvas(exportsText, a.exports);
  for (const field of ['color', 'gradient', 'font', 'radius', 'spacing', 'hitTarget', 'size', 'toast', 'contrastPairs']) {
    if (JSON.stringify(a[field]) !== JSON.stringify(expected[field])) fail(`${field} differs from canonical canvas data`);
  }
  if (a.prerequisites?.some((p) => p.status === 'missing')) fail('missing design prerequisites');
  resolveRefs(a);
  const issues = [...checkProvenance(a, exportsText), ...checkHitTargets(a)];
  for (const mode of a.modes) {
    const result = checkContrast(a, mode);
    if (!result.evaluated.length || result.unevaluated.length) issues.push(`${mode}: incomplete contrast coverage`);
    issues.push(...result.failures.map((p) => `${mode}: ${p.role} contrast ${p.ratio} < 4.5`));
  }
  if (issues.length) fail(issues.join('; '));
  return a;
}
