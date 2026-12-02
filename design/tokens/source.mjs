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

export function canvasPalette(text) {
  const table = text?.match(/var T = \[([\s\S]*?)\n\];/)?.[1] ?? '';
  const rows = [...table.matchAll(/\['([a-z0-9-]+)', '([^']+)', '(#[A-Fa-f0-9]{6})', '(#[A-Fa-f0-9]{6})'\]/g)];
  if (rows.length !== 24 || new Set(rows.map((r) => r[1])).size !== 24) fail('canvas must contain 24 distinct named colors');
  const dark = text.match(/\.theme-root\{([^}]+)\}/)?.[1];
  const light = text.match(/\.theme-root\[data-theme="light"\]\{([^}]+)\}/)?.[1];
  return Object.fromEntries(rows.map(([row, name, role, d, l]) => {
    for (const [mode, css, value] of [['dark', dark, d], ['light', light, l]]) {
      if (!css?.includes(`--${name}:${value};`)) fail(`canvas ${name}.${mode}: table and CSS disagree`);
    }
    const source = { export: 'DesignSystem', line: lineOf(text, row) };
    return [name, { dark: d, light: l, role, source, lightSource: { ...source } }];
  }));
}

function canvasPairs(text) {
  const table = text.match(/var C = (\[.*\]);/)?.[1] ?? '';
  const roles = [...table.matchAll(/\['([a-z0-9-]+) on ([a-z0-9-]+)', '[0-9.]+ \/ [0-9.]+'\]/g)];
  if (!roles.length) fail('canvas has no contrast pairs');
  return roles.map(([, fg, bg]) => ({ role: `${fg} on ${bg}`, fg: `{color.${fg}}`, bg: `{color.${bg}}` }));
}

export function artifactFromCanvas(exportsText, manifest) {
  const text = exportsText.DesignSystem;
  const radiusRow = text.match(/radii: (\[\[.*?\]\])\.map/)?.[1] ?? '';
  const spacingRow = text.match(/spaces: (\[[\d, ]+\])\.map/)?.[1] ?? '';
  const scale = [...radiusRow.matchAll(/\[(\d+),/g)].map((m) => Number(m[1]));
  const spacing = JSON.parse(spacingRow || '[]');
  // MSGR-21.3: the motion artboard's 15 px starting radius is also the shared 44 px control radius in this
  // already-retained export. Keep its named token separate from the unchanged DesignSystem radius scale.
  const controlLine = exportsText.DesktopMultiChat?.split('\n').find((line) => line.includes('aria-label="New message"'));
  const controlRadius = controlLine?.match(/border-radius: (\d+)px;/)?.[1];
  if (!controlRadius) fail('DesktopMultiChat is missing the New message control radius');
  const stageLine = lineOf(exportsText.DesktopStories, 'class="ds-stage"');
  const stageShadow = exportsText.DesktopStories.split('\n')[stageLine - 1].match(/box-shadow: ([^;"]+)/)?.[1];
  if (!stageShadow) fail('DesktopStories is missing the stage shadow');
  const fonts = { display: 'Bricolage Grotesque', body: 'Hanken Grotesk', mono: 'JetBrains Mono' };
  const a = { format: 'msgr-design-tokens/1', version: '1.0.0', ticket: 'MSGR-12.3-DESKTOP',
    modes: ['dark', 'light'], exports: manifest, color: canvasPalette(text),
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
    storyStageShadow: { value: stageShadow, source: { export: 'DesktopStories', line: stageLine } },
    contrastPairs: canvasPairs(text), prerequisites: [] };
  return parseArtifact(a);
}

// Release/generation gate: missing evidence is an error, never a successful empty report.
export function assertReleaseReady(artifact, exportsText) {
  const a = parseArtifact(artifact);
  for (const id of requiredExports) if (!a.exports?.[id] || !exportsText[id]) fail(`missing required export ${id}`);
  if (!a.exports?.DesktopInAppNotification || !exportsText.DesktopInAppNotification) fail('missing required export DesktopInAppNotification');
  if (!a.exports?.DesktopStories || !exportsText.DesktopStories) fail('missing required export DesktopStories');
  for (const [id, entry] of Object.entries(a.exports)) {
    if (!exportsText[id] || hash(exportsText[id]) !== entry.sha256) fail(`export digest mismatch: ${id}`);
  }
  const expected = artifactFromCanvas(exportsText, a.exports);
  for (const field of ['color', 'font', 'radius', 'spacing', 'hitTarget', 'size', 'toast', 'storyStageShadow', 'contrastPairs']) {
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
