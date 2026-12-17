// Geometry/accessibility only. Uses production card rendering with controlled renderer input; it is deliberately NOT
// receive/send proof. test/toasts-ui.test.mjs drives those paths with encrypted envelopes and the production dispatcher.
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { writeEvidence } from '../evidence-dir.mjs';

export const toastChecks = Object.freeze([
  'toasts: both themes measure the authored region, cards, avatar, typography and controls at 1120 px',
  'toasts: real Tab input reaches Open, Dismiss, Reply and Send in order with visible focus',
  'toasts: right-entry animation measures 260 ms and reduced motion disables it',
  'toasts: a lone long toast shows its whole message; three long toasts stay inside the window'
]);
export const toastShots = (platform, arch) => ['dark', 'light'].map((theme) => `${platform}-${arch}-toasts-${theme}.png`);

export async function probeToasts({ win, run, until, resize, check, report, reportsDir }) {
  await resize(1120); win.show(); win.focus();
  await until('document.hasFocus()', 'native window focus for toast geometry');
  const source = await readFile(new URL('../../src/renderer/toasts.js', import.meta.url), 'utf8');
  await run(`(() => {
    document.body.dataset.view = 'workspace';
    const rows = document.getElementById('chat-rows');
    for (const [ref, name, initials, tint] of [['eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', 'Mara Okafor', 'MO', 'green'], ['ffffffffffffffffffffffffffffffff', 'Dad', 'D', 'blue'], ['dddddddddddddddddddddddddddddddd', 'Jonas', 'J', 'purple']]) {
      const row = document.createElement('button'); row.type = 'button'; row.dataset.ref = ref; row.dataset.title = name;
      row.dataset.initials = initials; row.dataset.tint = tint; row.dataset.kind = 'direct'; row.setAttribute('role', 'option'); row.setAttribute('aria-selected', 'false'); rows.append(row);
    }
    window.msgr = Object.freeze({ invoke: async () => ({ sent: false, state: 'unavailable' }) });
    return true;
  })()`, 'controlled layout-only toast input');
  // The entrypoint's script returned without a bridge in this no-preload measurement window. Run the same source once
  // with the controlled bridge; no production source is replaced and no extra global is introduced by the script.
  await run(source, 'production toast script for measurements');
  const create = `(async () => {
    const region = document.getElementById('toasts');
    for (const ref of ['ffffffffffffffffffffffffffffffff', 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee']) {
      region.dispatchEvent(new CustomEvent('msgr:incoming', { detail: { ref, messages: [{ text: 'Are you still up for coffee at 4?' }] } }));
    }
    for (const card of region.children) { const field = card.querySelector('input'); field.value = 'layout reply'; field.dispatchEvent(new Event('input')); }
    const card = region.children[0], animations = card.getAnimations(), timings = animations.map((a) => a.effect.getTiming());
    // A CSS animation's timing function applies per keyframe (its effect timing reads linear): read it from the computed style.
    const cs = getComputedStyle(card), style = { name: cs.animationName, duration: cs.animationDuration, easing: cs.animationTimingFunction };
    await Promise.all(animations.map((a) => a.finished)); return { timings, ...style };
  })()`;
  const measure = `(() => {
    const region = document.getElementById('toasts'), card = region.children[0], second = region.children[1], cs = getComputedStyle(card);
    const box = (n) => { const b = n.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, right: b.right, bottom: b.bottom }; };
    const style = (s) => { const n = card.querySelector(s), c = getComputedStyle(n); return { box: box(n), radius: c.borderRadius, size: c.fontSize, weight: c.fontWeight,
      color: c.color, bg: c.backgroundColor, name: n.getAttribute('aria-label'), placeholder: n.getAttribute('placeholder') }; };
    const root = getComputedStyle(document.documentElement), color = (n) => { const e = document.createElement('span'); e.style.color = root.getPropertyValue('--color-' + n);
      document.body.append(e); const v = getComputedStyle(e).color; e.remove(); return v; };
    return { region: box(region), card: box(card), second: box(second), radius: cs.borderRadius, border: cs.borderWidth, padding: cs.padding, shadow: cs.boxShadow,
      surface: color('surface'), text: color('text'), muted: color('muted'), accent: color('accent'), green: color('tint-green'), bg: cs.backgroundColor,
      avatar: style('.toast-avatar'), title: style('.toast-name'), now: style('.toast-now'), body: style('.toast-body'), dismiss: style('.toast-dismiss'),
      field: style('.toast-field'), send: style('.toast-send'), controls: [...card.querySelectorAll('button,input')].map((n) => ({ box: box(n), name: n.getAttribute('aria-label') })),
      gap: getComputedStyle(region).gap, role: region.getAttribute('role'), label: region.getAttribute('aria-label'), cardRole: card.getAttribute('role'), live: card.getAttribute('aria-live') };
  })()`;
  const before = await run(`document.documentElement.getAttribute('data-theme')`, 'theme before the toast probe');
  win.webContents.debugger.attach('1.3');
  const media = async (value) => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
  try {
    await media('no-preference');
    const motion = await run(create, 'production toast entry animation completion');
    report.measurements.toasts = {};
    const files = toastShots(report.platform, report.arch);
    let previous = null;
    for (const [i, theme] of ['dark', 'light'].entries()) {
      // The capture waits for two frames painted after the theme switch, or it can repeat the previous theme's frame.
      await run(`(() => { document.documentElement.dataset.theme = '${theme}';
        return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))); })()`, `toast ${theme} theme painted`);
      const m = await run(measure, `toast ${theme} computed geometry`); report.measurements.toasts[theme] = m;
      previous = await themeFrame(win.webContents, previous, theme); await writeEvidence(new URL(files[i], reportsDir), previous);
    }
    report.toastScreenshots = files;
    const valid = (m) => Math.abs(m.region.x - (1120 - 16 - 360)) < 1 && m.region.y === 16 && m.region.w === 360 && m.gap === '10px'
      && Math.abs(m.second.y - m.card.bottom - 10) < 1 && m.radius === '20px' && m.border === '1px' && m.padding === '14px'
      && m.shadow === 'rgba(0, 0, 0, 0.45) 0px 16px 40px 0px' && m.bg === m.surface
      && m.avatar.box.w === 40 && m.avatar.box.h === 40 && m.avatar.radius === '13px' && m.avatar.bg === m.green && m.avatar.color === m.accent
      && m.title.weight === '600' && m.now.size === '12px' && m.now.color === m.muted && m.body.size === '14px' && m.body.color === m.muted
      && m.dismiss.box.w === 32 && m.dismiss.box.h === 32 && m.field.box.h === 38 && m.send.box.h === 38 && m.field.radius === '12px' && m.send.radius === '12px'
      && m.field.placeholder === 'Reply to Mara' && m.controls.every((c) => c.box.w >= 32 && c.box.h >= 32 && c.name)
      && m.role === 'region' && m.label === 'Notifications' && m.cardRole === 'status' && m.live === 'polite';
    check(toastChecks[0], Object.values(report.measurements.toasts).every(valid), report.measurements.toasts);
    await run(`document.body.tabIndex = -1; document.body.focus(); window.__toastTabs = 0; true`, 'start toast keyboard order');
    const keyboard = [];
    for (let i = 0; i < 4; i++) {
      // Each real Tab is awaited on its own focus change (a focusin it causes), then the focused control is recorded as is.
      await run(`(() => { const n = ++window.__toastTabs; document.addEventListener('focusin', () => { window.__toastFocused = n; }, { once: true }); return true; })()`, 'arm focus signal');
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
      await until(`window.__toastFocused === ${i + 1}`, `real Tab ${i + 1} moved focus`);
      keyboard.push(await run(`(() => { const n = document.activeElement, c = getComputedStyle(n); return { className: n.className, disabled: n.disabled === true, name: n.getAttribute('aria-label'), focus: n.matches(':focus-visible'), outline: c.outlineStyle, width: c.outlineWidth }; })()`, 'toast visible keyboard focus'));
    }
    report.measurements.toasts.keyboard = keyboard;
    check(toastChecks[1], JSON.stringify(keyboard.map((k) => k.name)) === JSON.stringify(['Open Mara Okafor', 'Dismiss', 'Reply to Mara Okafor', 'Send'])
      && keyboard.every((k) => k.focus && k.outline !== 'none' && parseFloat(k.width) > 0), keyboard);
    await media('reduce');
    // Remove via the production Dismiss controls, then create fresh cards under the emulated media query.
    await run(`document.querySelectorAll('#toasts .toast-dismiss').forEach((n) => n.click()); true`, 'clear measured cards');
    const reduced = await run(create, 'create under reduced motion');
    report.measurements.toasts.motion = { normal: motion, reduced };
    check(toastChecks[2], motion.timings.length === 1 && motion.timings[0].duration === 260 && motion.name === 'toast-in' && motion.easing === 'cubic-bezier(0.2, 0.9, 0.3, 1.1)'
      && reduced.timings.length === 0 && reduced.name === 'none', report.measurements.toasts.motion);
    // MSGR-11.163-DESKTOP: a long message (about 380 px of card at 360 px wide, over a third of the 800 px window) is shown
    // whole while it is the only card, and three such cards never reach past the window's bottom inset.
    const long = (ref) => `(() => { document.querySelectorAll('#toasts .toast-dismiss').forEach((n) => n.click());
      ${JSON.stringify(ref)}.forEach((r) => document.getElementById('toasts').dispatchEvent(new CustomEvent('msgr:incoming', { detail: { ref: r, messages: [{ text: 'Long message for the stack. '.repeat(18) }] } })));
      const region = document.getElementById('toasts'), cards = [...region.children], inset = parseFloat(getComputedStyle(region).top);
      return { inner: innerHeight, inset, cards: cards.map((c) => { const b = c.getBoundingClientRect(), o = c.querySelector('.toast-open');
        return { y: b.y, h: b.height, bottom: b.bottom, openScroll: o.scrollHeight, openClient: o.clientHeight }; }) };
    })()`;
    const one = await run(long(['eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee']), 'one long toast');
    const three = await run(long(['ffffffffffffffffffffffffffffffff', 'dddddddddddddddddddddddddddddddd', 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee']), 'three long toasts');
    report.measurements.toasts.long = { one, three };
    const lone = one.cards[0];
    check(toastChecks[3], one.cards.length === 1 && lone.h > (one.inner - 2 * one.inset) / 3 && lone.openScroll <= lone.openClient + 1
      && three.cards.length === 3 && three.cards.every((c) => c.bottom <= three.inner - three.inset + 1 && c.openClient > 0), report.measurements.toasts.long);
    await run(`document.querySelectorAll('#toasts .toast-dismiss').forEach((n) => n.click()); true`, 'clear long cards');
  } finally {
    await media('no-preference'); win.webContents.debugger.detach();
    await run(`(() => { const html = document.documentElement; ${before === null ? "html.removeAttribute('data-theme');" : `html.dataset.theme = ${JSON.stringify(before)};`}
      return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))); })()`, 'theme restored after the toast probe');
  }
}

// capturePage can answer the frame the compositor presented BEFORE the theme switch even after two rAFs (a macOS run
// retained identical dark and light toast PNGs). Each try forces a repaint and re-captures until the frame differs from
// the previous theme's; a frame that never changes is refused here, never written as evidence.
const captureTries = 10, captureRetryMs = 100;
async function themeFrame(wc, previous, theme) {
  for (let i = 0; i < captureTries; i++) {
    wc.invalidate();
    const png = (await wc.capturePage()).toPNG();
    if (previous === null || !png.equals(previous)) return png;
    await delay(captureRetryMs);
  }
  throw new Error(`toast ${theme} capture repeated the previous theme's frame after ${captureTries} tries`);
}
