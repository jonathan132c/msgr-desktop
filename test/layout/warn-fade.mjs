// MSGR-27.10-DESKTOP: the destructive warn fade and the flat warn text MEASURED in the production window at 1280 px, in both themes:
// the folder delete confirmation's Delete button (the shared filled destructive button, .unlink-confirm) at rest, its computed
// background-image against --color-warn-fade resolved in the same document and pinned to the ticket's two stops, its text against
// on-warn; and the folder menu's Delete item, whose text computes the theme's flat --color-warn with no fill. Retains one screenshot per
// theme of the open delete confirmation. Controlled state only: folders.js opens the menu on a user tab's contextmenu and the confirm
// from the menu, so the same hidden attributes are cleared here and restored after, as accent-fade.mjs writes the linked-state enable.
// Named gap: the call bar's Leave, the muted-mic toggle and the Hand raised tag are not built (MSGR-15.9 / 15.11-DESKTOP), so there is
// no call-bar control to measure. No Electron import here: the gate reads the verdict too.
import { writeEvidence } from '../evidence-dir.mjs';

export const warnFadeCheck = 'MSGR-27.10: at rest in both themes the folder delete confirmation\'s Delete button paints the 135-degree warn fade (warn-1 to warn-2) with on-warn text, and the folder menu\'s Delete item computes the flat warn text with no fill';
export const warnFadeShots = (platform, arch) => ['dark', 'light'].map((theme) => `${platform}-${arch}-warn-fade-${theme}.png`);
/** The ticket's values as Chromium computes them: both modes #DE2D35 -> #B01820 with #FFFFFF text; the flat warn is #FF6B6B dark, #C81E28 light. */
export const warnFadeExpected = Object.freeze({
  dark: { image: 'linear-gradient(135deg, rgb(222, 45, 53) 0%, rgb(176, 24, 32) 100%)', ink: 'rgb(255, 255, 255)', warn: 'rgb(255, 107, 107)' },
  light: { image: 'linear-gradient(135deg, rgb(222, 45, 53) 0%, rgb(176, 24, 32) 100%)', ink: 'rgb(255, 255, 255)', warn: 'rgb(200, 30, 40)' } });

/** One theme's measurement judged from its numbers; the probe's check and the gate (test/workspace-layout.test.mjs) both use it. */
export function warnFadeVerdict(theme, m) {
  const want = warnFadeExpected[theme];
  return Boolean(want && m && m.theme === theme && m.fade === want.image && m.onWarn === want.ink && m.warn === want.warn
    && m.confirm && m.confirm.shown && !m.confirm.disabled && m.confirm.image === want.image && m.confirm.ink === want.ink
    && m.menuDelete && m.menuDelete.shown && m.menuDelete.ink === want.warn && m.menuDelete.image === 'none' && m.menuDelete.bg === 'rgba(0, 0, 0, 0)');
}

const measure = `(() => { const cs = (el) => getComputedStyle(el), probe = document.createElement('span'); document.body.append(probe);
  probe.style.backgroundImage = 'var(--color-warn-fade)'; probe.style.color = 'var(--color-on-warn)';
  const fade = cs(probe).backgroundImage, onWarn = cs(probe).color;
  probe.style.color = 'var(--color-warn)'; const warn = cs(probe).color; probe.remove();
  const surface = (el) => { const r = el.getBoundingClientRect(), s = cs(el);
    return { shown: s.display !== 'none' && r.width > 0 && r.height > 0, disabled: el.disabled === true, image: s.backgroundImage, bg: s.backgroundColor, ink: s.color,
      w: Math.round(r.width), h: Math.round(r.height) }; };
  return { theme: document.documentElement.dataset.theme, fade, onWarn, warn, confirm: surface(document.getElementById('folder-delete-ok')),
    menuDelete: surface(document.getElementById('folder-menu-delete')) }; })()`;
const frames = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))';
const maxRecaptures = 20;

export async function probeWarnFade({ win, run, check, report, reportsDir }) {
  const ids = ['folder-menu', 'folder-delete-confirm'];
  const before = await run(`(() => ({ theme: document.documentElement.getAttribute('data-theme'), hidden: ${JSON.stringify(ids)}.map((id) => document.getElementById(id).hidden),
    name: document.getElementById('folder-delete-name').textContent }))()`, 'state before the warn-fade shots');
  const files = warnFadeShots(report.platform, report.arch), measured = {};
  let previous = null;
  try {
    for (const [i, theme] of ['dark', 'light'].entries()) {
      // Style is computed synchronously after the writes, so the measurement cannot be re-hidden by a poll; the capture then waits for
      // two frames painted after the theme switch, or it can repeat the previous theme's frame.
      measured[theme] = await run(`(() => { document.documentElement.dataset.theme = '${theme}';
        for (const id of ${JSON.stringify(ids)}) document.getElementById(id).hidden = false;
        document.getElementById('folder-delete-name').textContent = 'Work';
        const m = ${measure}; return ${frames}.then(() => m); })()`, `warn-fade ${theme} computed paint`);
      // Two frames are not always enough: capturePage can still hand back the previous theme's composited frame (a CI run retained
      // the dark frame as the light shot). Wait on the signal itself: re-capture after more frames until the shot differs from the
      // previous theme's, bounded; a frame still identical after the bound is kept, so the gate fails loudly instead of passing.
      let png = (await win.webContents.capturePage()).toPNG();
      for (let tries = 0; previous && png.equals(previous) && tries < maxRecaptures; tries++) {
        await run(frames, `warn-fade ${theme} repainted (re-capture ${tries + 1} of ${maxRecaptures})`);
        png = (await win.webContents.capturePage()).toPNG();
      }
      await writeEvidence(new URL(files[i], reportsDir), png); previous = png;
    }
  } finally {
    await run(`(() => { const html = document.documentElement; ${JSON.stringify(ids)}.forEach((id, i) => { document.getElementById(id).hidden = ${JSON.stringify(before.hidden)}[i]; });
      document.getElementById('folder-delete-name').textContent = ${JSON.stringify(before.name)};
      ${before.theme === null ? "html.removeAttribute('data-theme');" : `html.dataset.theme = ${JSON.stringify(before.theme)};`}
      return ${frames}; })()`, 'state restored after the warn-fade shots');
  }
  report.measurements.warnFade = measured; report.warnFadeScreenshots = files;
  check(warnFadeCheck, ['dark', 'light'].every((theme) => warnFadeVerdict(theme, measured[theme])), measured);
}
