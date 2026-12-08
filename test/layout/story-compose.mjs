// MSGR-23.20-DESKTOP: New story MEASURED in the production-sandboxed layout window (test/layout/probe.mjs, the Stories view open).
// Driven by REAL input only (sendInputEvent mouse clicks, webContents.insertText typing, a real Escape), since story-compose.js acts
// on trusted events alone: a click on the 44 px New story button opens the dialog, 701 characters typed into the text area, a click
// on Ocean. Then boxes and computed styles are read: the centred 390 px panel over the full-viewport rgba(0,0,0,.5) scrim, the
// 440 px / 24 px / 28 px canvas painted Ocean (rgb(31, 95, 139)), the 32 px swatches 12 px apart with the selected ring, the
// >= 48 px Send to row with its 1 px line, the 48 px / 16 px Post at 16 px weight 600, and the text area's value length (the
// 700-character cap). The text is then cleared and a real Escape closes the dialog with focus back on New story.
// No Electron import here: test/layout/evidence.mjs and the gate (plain node) import the check names and the verdict.
export const storyComposeChecks = Object.freeze([
  'MSGR-23.20: a real click on the 44 px New story button (beside Story settings) opens a centred 390 px dialog over a full-viewport rgba(0, 0, 0, 0.5) scrim with focus in the text area',
  'MSGR-23.20: the canvas is 440 px tall with a 24 px radius and 28 px padding; six 32 px, 12 px-radius swatches sit 12 px apart; a real click on Ocean rings it and paints the canvas rgb(31, 95, 139)',
  'MSGR-23.20: the Send to row is at least 48 px with a 1 px solid top line; Post is 48 px tall with a 16 px radius at 16 px weight 600; 701 typed characters leave 700 in the text area; a real Escape on an empty story closes it and returns focus to New story',
]);

/** The three checks' verdicts over the retained measurement (the probe and test/workspace-layout.test.mjs both use it). */
export function storyComposeVerdict(m) {
  const near = (a, b, tol = 1) => typeof a === 'number' && Math.abs(a - b) <= tol;
  const { viewport: vw, scrim, panel } = m;
  const opened = m.opened === true && m.focusInText === true && scrim.shown && scrim.x === 0 && scrim.y === 0 && scrim.w === vw.w && scrim.h === vw.h
    && m.scrimBg === 'rgba(0, 0, 0, 0.5)' && panel.shown && panel.w === 390 && near(panel.x, vw.w - panel.right) && near(panel.y, vw.h - panel.bottom)
    && m.compose.w === 44 && m.compose.h === 44 && m.compose.y === m.settings.y && m.compose.right <= m.settings.x;
  const s = m.swatches;
  const canvas = m.canvas.box.h === 440 && m.canvas.radius === '24px' && m.canvas.padding === '28px' && m.canvas.bg === 'rgb(31, 95, 139)'
    && s.length === 6 && s.every((w, i) => w.box.w === 32 && w.box.h === 32 && w.radius === '12px' && (i === 0 || w.box.x - s[i - 1].box.right === 12)
      && (i === 1 ? w.checked === 'true' && /3px.*5px/.test(w.shadow) : w.checked === 'false' && w.shadow === 'none'));
  const rest = m.rows.length === 1 && m.rows.every((r) => r.box.h >= 48 && r.line === '1px' && r.lineStyle === 'solid')
    && m.post.box.h === 48 && m.post.radius === '16px' && m.post.size === '16px' && m.post.weight === '600' && m.maxChars === 700 && m.closed === true;
  return [opened, canvas, rest];
}

export async function probeStoryCompose({ app, win, run, until, check, report }) {
  const wc = win.webContents;
  if (process.platform === 'darwin') app?.focus?.({ steal: true });
  win.show(); win.focus(); wc.focus();
  await until('document.hasFocus()', 'story compose: window focused');
  const clickAt = async (selector, name) => {
    const p = await run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`, `${name}: target`);
    wc.sendInputEvent({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 }); wc.sendInputEvent({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 });
  };
  await clickAt('#stories-compose', 'New story');
  await until("document.getElementById('story-compose').dataset.state === 'open'", 'story compose opened by a real click');
  const focusInText = await run("document.activeElement === document.getElementById('story-text')", 'story compose: focus in the text area');
  await wc.insertText('x'.repeat(701));
  await until("document.getElementById('story-text').value.length > 0", 'story compose: typed text arrived');
  await clickAt('#story-backgrounds [aria-label="Ocean"]', 'Ocean swatch');
  await until("document.getElementById('story-canvas').dataset.background === 'ocean'", 'Ocean selected by a real click');
  const m = await run(`(() => { const L = window.__layout, q = (s) => document.querySelector(s), cs = (el) => getComputedStyle(el);
    const scrim = q('#story-compose'), canvas = q('#story-canvas'), post = q('#story-post');
    return { opened: true, viewport: { w: innerWidth, h: innerHeight }, scrim: L.box(scrim), scrimBg: cs(scrim).backgroundColor, panel: L.box(q('.story-compose-panel')),
      compose: L.box(q('#stories-compose')), settings: L.box(q('#stories-settings')),
      canvas: { box: L.box(canvas), radius: cs(canvas).borderTopLeftRadius, padding: cs(canvas).paddingTop, bg: cs(canvas).backgroundColor },
      swatches: [...document.querySelectorAll('.story-swatch')].map((s) => ({ box: L.box(s), radius: cs(s).borderTopLeftRadius, checked: s.getAttribute('aria-checked'), shadow: cs(s).boxShadow })),
      rows: [...document.querySelectorAll('.story-audience-row')].map((r) => ({ box: L.box(r), line: cs(r).borderTopWidth, lineStyle: cs(r).borderTopStyle })),
      post: { box: L.box(post), radius: cs(post).borderTopLeftRadius, size: cs(post).fontSize, weight: cs(post).fontWeight },
      maxChars: q('#story-text').value.length }; })()`, 'story compose geometry');
  m.focusInText = focusInText;
  // An empty story closes on Escape without the discard confirm (story-compose.js reads the field itself).
  await run("document.getElementById('story-text').value = ''; true", 'story compose: clear the text');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await until("document.getElementById('story-compose').hidden && document.activeElement === document.getElementById('stories-compose')", 'story compose closed by a real Escape, focus on New story');
  m.closed = true;
  report.measurements.storyCompose = m;
  storyComposeVerdict(m).forEach((pass, i) => check(storyComposeChecks[i], pass, m));
}
