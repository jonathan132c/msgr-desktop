// MSGR-15.9-DESKTOP: the conversation header's Call control (#call-place) MEASURED at the media-leg launcher's window size
// (test/call-media/evidence.mjs windowSize, the workspace's default 1120 x 760) in the production-sandboxed layout window,
// so its visibility is asserted by a driven UI run the gate re-reads (test/workspace-layout.test.mjs), not only by the
// attended `npm run call:media`. The production call.js shows the control for the selected DIRECT chat; the probe selects
// one through ui.js with element.click(), waits on the control's own `hidden` flag, then measures it with the launcher's
// rule (callPlaceVisible: rendered, a non-zero box inside the viewport, the control itself hit at its centre). Geometry only:
// no bridge, so nothing is placed.
import { callPlaceVisible, windowSize } from '../call-media/evidence.mjs';

export const callPlaceCheck = `MSGR-15.9: at the launcher's ${windowSize.width} x ${windowSize.height} window the selected direct chat's Call control (#call-place) is visible: rendered, inside the viewport and hit at its centre`;

export const callCardCheck = 'MSGR-11.272: in the production window a pressed Mute draws a check glyph (wider than at rest) while its accessible name stays "Mute microphone" in both states, and the ended card\'s Close rests on the same neutral fade as a resting button while End and Decline keep the warn fade';
const muteName = 'Mute microphone';

/** Pure: the verdict parts over report.measurements.callCard (what the gate re-derives; no pass flag is trusted). */
export function callCardVerdict(m) {
  const mute = m?.mute, end = m?.end;
  if (!mute?.rest || !mute.pressed || !end?.inCall || !end.ringing || !end.ended || !mute.ax) return { glyph: false, widens: false, name: false, warn: false, neutral: false, ok: false };
  const generated = (content) => typeof content === 'string' && content !== 'none' && content !== 'normal';
  const glyph = !generated(mute.rest.content) && typeof mute.pressed.content === 'string' && mute.pressed.content.includes('✓');
  const widens = mute.pressed.width > mute.rest.width;
  const name = mute.ax.rest === muteName && mute.ax.pressed === muteName && mute.text === muteName;
  const gradient = (bg) => typeof bg === 'string' && bg.startsWith('linear-gradient(');
  const warn = gradient(end.inCall.bg) && end.ringing.bg === end.inCall.bg && end.ringing.color === end.inCall.color && end.inCall.bg !== mute.rest.bg;
  const neutral = gradient(end.ended.bg) && end.ended.bg === mute.rest.bg && end.ended.color === mute.rest.color && end.ended.bg !== end.inCall.bg;
  return { glyph, widens, name, warn, neutral, ok: glyph && widens && name && warn && neutral };
}

/**
 * MSGR-11.272-DESKTOP nits 2 and 3, MEASURED in the production window: the call card's controls are shown by hand (the layout window
 * has no preload, so call.js's poll returns early and never touches them): the Mute button's ::before content, width and accessible name
 * (CDP Accessibility.getPartialAXTree) unpressed vs pressed, and #call-end's fill and ink at data-state in-call / ringing / ended.
 */
export async function probeCallCard({ win, run, check, report }) {
  const measure = `(() => {
    const by = (id) => document.getElementById(id), panel = by('call-panel'), mute = by('call-mute'), end = by('call-end');
    const was = { panel: panel.hidden, mute: mute.hidden, state: panel.dataset.state ?? null, pressed: mute.getAttribute('aria-pressed'), text: mute.textContent };
    panel.hidden = false; mute.hidden = false; mute.textContent = ${JSON.stringify(muteName)}; panel.dataset.state = 'in-call';
    const press = (value) => { mute.setAttribute('aria-pressed', value); const r = mute.getBoundingClientRect(), s = getComputedStyle(mute);
      return { width: r.width, content: getComputedStyle(mute, '::before').content, bg: s.backgroundImage, color: s.color }; };
    const rest = press('false'), pressed = press('true');
    mute.setAttribute('aria-pressed', 'false');
    const closing = (state) => { panel.dataset.state = state; const s = getComputedStyle(end); return { bg: s.backgroundImage, color: s.color, text: end.textContent }; };
    const endStates = { inCall: closing('in-call'), ringing: closing('ringing'), ended: closing('ended') };
    panel.dataset.state = 'in-call';
    window.__callCardWas = was;
    return { mute: { rest, pressed, text: mute.textContent }, end: endStates };
  })()`;
  const m = await run(measure, 'call card controls measured');
  const wc = win.webContents, dbg = wc.debugger, ax = {};
  try {
    dbg.attach('1.3');
    await dbg.sendCommand('DOM.enable'); await dbg.sendCommand('Accessibility.enable');
    const { root } = await dbg.sendCommand('DOM.getDocument', { depth: 0 });
    for (const pressed of ['false', 'true']) {
      await run(`document.getElementById('call-mute').setAttribute('aria-pressed', '${pressed}'); true`, `call-mute pressed ${pressed}`);
      const { nodeId } = await dbg.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#call-mute' });
      const { nodes } = await dbg.sendCommand('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
      ax[pressed === 'true' ? 'pressed' : 'rest'] = nodes[0]?.name?.value ?? '';
    }
  } finally { if (dbg.isAttached()) dbg.detach(); }
  await run(`(() => { const was = window.__callCardWas, by = (id) => document.getElementById(id);
    by('call-panel').hidden = was.panel; by('call-mute').hidden = was.mute; by('call-mute').textContent = was.text; by('call-mute').setAttribute('aria-pressed', was.pressed);
    if (was.state === null) delete by('call-panel').dataset.state; else by('call-panel').dataset.state = was.state;
    delete window.__callCardWas; return true; })()`, 'call card controls restored');
  m.mute.ax = ax;
  report.measurements.callCard = m;
  check(callCardCheck, callCardVerdict(m).ok, m);
}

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
