// MSGR-15.9-DESKTOP: the conversation header's Call control (#call-place) MEASURED at the media-leg launcher's window size
// (test/call-media/evidence.mjs windowSize, the workspace's default 1120 x 760) in the production-sandboxed layout window,
// so its visibility is asserted by a driven UI run the gate re-reads (test/workspace-layout.test.mjs), not only by the
// attended `npm run call:media`. The production call.js shows the control for the selected DIRECT chat; the probe selects
// one through ui.js with element.click(), waits on the control's own `hidden` flag, then measures it with the launcher's
// rule (callPlaceVisible: rendered, a non-zero box inside the viewport, the control itself hit at its centre). Geometry only:
// no bridge, so nothing is placed.
import { callPlaceVisible, windowSize } from '../call-media/evidence.mjs';

export const callPlaceCheck = `MSGR-15.9: at the launcher's ${windowSize.width} x ${windowSize.height} window the selected direct chat's Call control (#call-place) is visible: rendered, inside the viewport and hit at its centre`;

export async function probeCallPlace({ win, run, until, check, report }) {
  win.setContentSize(windowSize.width, windowSize.height);
  await until(`innerWidth === ${windowSize.width} && innerHeight === ${windowSize.height}`, `launcher content size ${windowSize.width}x${windowSize.height}`);
  await run(`(() => { const row = [...document.querySelectorAll('#chat-rows [role="option"]')].find((r) => r.dataset.kind === 'direct' && /^[0-9a-f]{32}$/.test(r.dataset.ref || ''));
    row.click(); return true; })()`, 'select a direct chat');
  await until(`document.getElementById('call-place').hidden === false`, 'call.js shows #call-place for the selected direct chat');
  const m = await run(`(() => { const el = document.getElementById('call-place'), r = el.getBoundingClientRect(), s = getComputedStyle(el);
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { present: true, hidden: el.hidden, display: s.display, visibility: s.visibility, opacity: s.opacity, text: el.textContent,
      rect: { x: r.x, y: r.y, width: r.width, height: r.height }, viewport: { width: innerWidth, height: innerHeight }, hit: hit === el || el.contains(hit) }; })()`,
  '#call-place measured at the launcher size');
  report.measurements.callPlace = m;
  check(callPlaceCheck, callPlaceVisible(m) && m.viewport.width === windowSize.width && m.viewport.height === windowSize.height, m);
}
