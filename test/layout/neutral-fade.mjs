// MSGR-27.6-DESKTOP: the neutral two-tone fade on secondary controls and the press growth on rows and cards, MEASURED in the
// production window at 1280 px, in both themes. (1) At rest the Multi button, an unselected folder chip (the built-in Unread tab
// and a user folder's) compute `background-image: --neutral-fade` (neutral-1 to neutral-2 at 135deg; MSGR-27.15: a received bubble is the recv fade now,
// and MSGR-11.256-DESKTOP's recvBubbleCheck measures its rest, System mode included, again),
// in explicit Dark and Light and in System under an emulated OS scheme, with no animation running; the selected tab keeps the accent
// fade. (2) A middle unselected chat row, a non-current Settings navigation row and the pinned-message bar are each held down by REAL
// input (webContents.sendInputEvent: the mouse, a held Space and a held Enter), reusing test/layout/press.mjs's machinery: the layer
// shows --raised grown 1px on every side (the 4-edge pixel test for the mouse), the rows above and below and the card's neighbours
// do not move, and the release restores. (3) A disabled button (New message as production leaves it, and Multi disabled by the
// probe) renders flat (no fade) and does not react to a press. Clicks, context menus and the Enter / Space keydown that pins.js,
// chats.js or settings-nav.js would act on are swallowed after press.js has seen them, so nothing opens, selects or navigates. No
// Electron import here: the gate (test/workspace-layout.test.mjs) reads the verdicts too, from the retained measurements.
import { writeFile } from 'node:fs/promises';
import { accentFadeExpected } from './accent-fade.mjs';
import { makePresser, neutralFadeImages, pressCaseVerdict, pressExpected, pressInputs } from './press.mjs';

/** --neutral-fade as Chromium computes it (tokens.css: dark #283036 / #191F22, light #FBFCF9 / #E3E7DF; 135deg, 0% / 100%). */
export const neutralFadeExpected = neutralFadeImages;
export const neutralFadeCheck = 'MSGR-27.6: in dark and light (explicit, and System under either OS scheme) the Multi button and an unselected folder chip compute the neutral fade (neutral-1 to neutral-2, matching DesignSystem.dc.html) with their border kept, while the selected tab keeps the accent fade (MSGR-27.15: the received bubble left this list for the recv fade, measured by evidence.mjs emojiOnlyVerdict)';
export const rowPressCheck = 'MSGR-27.6: in both themes a held mouse button, Space or Enter on a chat list row, a settings navigation row and the pinned-message bar shows --raised grown exactly 1px on every side (1px band painted) while the rows above and below and the bar\'s neighbours keep their boxes; release restores';
export const disabledPressCheck = 'MSGR-27.6: in both themes a disabled button renders flat (no fade, the --raised fill) and a held mouse button, Space or Enter changes neither its paint nor any box and shows no press layer';
export const ariaDisabledPressCheck = 'MSGR-11.237-DESKTOP: in both themes an aria-disabled="true" button (not `disabled`, so it keeps focus) shows no press layer and no data-pressed under a held mouse button, Space or Enter, and no box or paint changes (no 1px band)';
export const recvBubbleCheck = 'MSGR-11.256-DESKTOP: in dark and light (explicit, and System under either OS scheme) a received bubble computes the recv fade (recv-1 to recv-2) with no animation running, and an aria-disabled voice action inside it the recv-muted ink with its border following, while one in a sent bubble keeps --color-muted';
export const neutralFadeShots =(platform, arch) => ['dark', 'light'].map((theme) => `${platform}-${arch}-neutral-fade-${theme}.png`);
export const rowPressShots = (platform, arch) => ['dark', 'light'].map((theme) => `${platform}-${arch}-row-press-${theme}.png`);
export const settingsRowPressShots = (platform, arch) => ['dark', 'light'].map((theme) => `${platform}-${arch}-settings-row-press-${theme}.png`);

export const neutralFadeTargets = Object.freeze([
  { name: 'multi', selector: '#multi-toggle', border: '1px' },
  { name: 'chip-unread', selector: '#folder-tabs .chip[data-ref="unread"]', border: '1px' },
  { name: 'chip-user', selector: '#folder-tabs .chip[data-nf-fixture]', border: '1px' }]);
export const rowPressCases = Object.freeze([
  { name: 'chat-row', selector: '#chat-rows .chat-row:nth-child(4)', fill: 'raised', up: 0 },
  { name: 'settings-row', selector: '#settings-nav .settings-nav-item[data-target="timers"]', fill: 'raised', up: 0 },
  { name: 'pinned', selector: '#conversation-pinned-open', fill: 'raised', up: 1 }]);
export const disabledTargets = Object.freeze([
  { name: 'new-message', selector: '#new-message', forced: false }, { name: 'multi', selector: '#multi-toggle', forced: true }]);

export const ariaDisabledTargets = Object.freeze([{ name: 'multi', selector: '#multi-toggle', forced: true }]);

/** The received bubble (MSGR-27.15 moved it off neutralFadeTargets; MSGR-11.256-DESKTOP measures it again). The first received row of the transcript. */
export const recvBubbleTarget = Object.freeze({ name: 'bubble', selector: '#transcript .msg:not(.msg-own) .msg-bubble', border: '0px' });
/** --recv-fade as Chromium computes it (artifact recv-1 / recv-2 at 135deg), --recv-muted and --muted, per theme. Pinned to the artifact in test/neutral-fade.test.mjs. */
export const recvFadeExpected = Object.freeze({ dark: 'linear-gradient(135deg, rgb(74, 83, 88) 0%, rgb(62, 70, 75) 100%)', light: 'linear-gradient(135deg, rgb(228, 232, 225) 0%, rgb(213, 218, 211) 100%)' });
export const recvMutedExpected = Object.freeze({ dark: 'rgb(195, 204, 203)', light: 'rgb(74, 84, 81)' });
export const mutedExpected = Object.freeze({ dark: 'rgb(155, 167, 166)', light: 'rgb(91, 102, 99)' });

const sameJson =(a, b) => JSON.stringify(a) === JSON.stringify(b);

/** One theme's received-bubble measurement (MSGR-11.256-DESKTOP): the real bubble on the recv fade at rest in the explicit theme and in System under
 * each OS scheme, an aria-disabled voice action inside a received bubble on the recv-muted ink (its border following), and the sent-bubble one unchanged. */
export function recvBubbleVerdict(theme, m) {
  const fade = recvFadeExpected[theme], ink = recvMutedExpected[theme];
  return Boolean(fade && m && m.theme === theme && m.probe === fade
    && m.bubble?.image === fade && m.bubble.running === 0 && m.bubble.border === recvBubbleTarget.border
    && m.voice?.ink === ink && m.voice.border === ink && m.ownVoice?.ink === mutedExpected[theme]
    && m.system?.length === 2 && ['dark', 'light'].every((os, i) => { const s = m.system[i];
      return s && s.os === os && s.probe === recvFadeExpected[os] && s.image === recvFadeExpected[os] && s.voiceInk === recvMutedExpected[os]; }));
}

/** One theme's rest measurement judged against the ticket's values (re-derived from the retained numbers, never a stored flag). */
export function neutralFadeVerdict(theme, m) {
  const want = neutralFadeExpected[theme];
  return Boolean(want && m && m.theme === theme && m.probe === want && m.rows?.length === neutralFadeTargets.length
    && neutralFadeTargets.every((t, i) => { const r = m.rows[i]; return r && r.name === t.name && r.image === want && r.running === 0 && r.border === t.border; })
    && m.selectedChip === accentFadeExpected[theme].image && m.selectedChip !== want
    && m.system?.length === 2 && m.system.every((s) => neutralFadeExpected[s.os] && s.images?.length === neutralFadeTargets.length && s.images.every((img) => img === neutralFadeExpected[s.os])));
}

/** One row/card press judged: the shared press verdict (held layer = --raised, 1px growth, neighbours, restore, 4-edge pixels) plus
 * that the pressed row was not the selected / current one, and a chat row has rows both above and below it. */
export function rowPressCaseVerdict(theme, c) {
  const clean = (s) => typeof s === 'string' && !s.split('|').includes('true');
  return Boolean(c && pressCaseVerdict(theme, c) && c.fill === 'raised' && c.state && clean(c.state.before) && c.state.before === c.state.after
    && (c.name !== 'chat-row' || c.before.siblings.length >= 2));
}
export function rowPressVerdict(theme, m) {
  return Boolean(m && m.theme === theme && m.cases?.length === rowPressCases.length * pressInputs.length
    && rowPressCases.every((k) => pressInputs.every((input) => m.cases.some((c) => c.name === k.name && c.input === input)))
    && m.cases.every((c) => rowPressCaseVerdict(theme, c)));
}

/** One disabled-button attempt judged: flat before, and during the attempted press nothing about the paint or any box changed. */
export function disabledCaseVerdict(theme, c) {
  const want = pressExpected[theme];
  if (!want || !c || !c.before || !c.during) return false;
  const host = (m) => [m.rect, m.padding, m.outline, m.border, m.radii, m.image, m.color, m.ink];
  return c.before.disabled === true && c.before.image === 'none' && c.before.color === want.raised
    // Chromium still matches :active on a disabled button under a held mouse; what must not happen is a drawn layer (press.css needs
    // :not(:disabled)), a held state (press.js skips it), focus, or any pixel / box change.
    && c.during.layer.opacity === '0' && c.during.dataPressed === null && c.during.focused === false
    && sameJson(host(c.during), host(c.before)) && sameJson(c.during.siblings, c.before.siblings) && sameJson(c.during.parent, c.before.parent)
    && c.signal === true && (c.input !== 'mouse' || (c.pixels?.length === 4 && c.pixels.every((p) => p.band <= 3 && p.beyond <= 3)));
}
export function disabledVerdict(theme, m) {
  return Boolean(m && m.theme === theme && m.cases?.length === disabledTargets.length * pressInputs.length
    && disabledTargets.every((t) => pressInputs.every((input) => m.cases.some((c) => c.name === t.name && c.input === input)))
    && m.cases.every((c) => disabledCaseVerdict(theme, c)));
}

/** One aria-disabled="true" attempt (MSGR-11.237-DESKTOP): the button is enabled but aria-disabled, so it keeps focus (a key case
 * focuses it first); during the held input no layer is drawn, no data-pressed is set, and no paint or box moves. The outline is
 * compared for the mouse only: a script focus() before the first key does not match :focus-visible, and the first real key event
 * switches Chromium to keyboard modality, so the UA focus ring appears with the keydown itself, which is not a press effect. */
export function ariaDisabledCaseVerdict(theme, c) {
  if (!pressExpected[theme] || !c || !c.before || !c.during) return false;
  const host = (m) => [m.rect, m.padding, ...(c.input === 'mouse' ? [m.outline] : []), m.border, m.radii, m.image, m.color, m.ink];
  return c.before.ariaDisabled === 'true' && c.before.disabled === false
    && c.during.layer.opacity === '0' && c.during.dataPressed === null
    && sameJson(host(c.during), host(c.before)) && sameJson(c.during.siblings, c.before.siblings) && sameJson(c.during.parent, c.before.parent)
    && c.signal === true && (c.input !== 'mouse' || (c.pixels?.length === 4 && c.pixels.every((p) => p.band <= 3 && p.beyond <= 3)));
}
export function ariaDisabledVerdict(theme, m) {
  return Boolean(m && m.theme === theme && m.cases?.length === ariaDisabledTargets.length * pressInputs.length
    && ariaDisabledTargets.every((t) => pressInputs.every((input) => m.cases.some((c) => c.name === t.name && c.input === input)))
    && m.cases.every((c) => ariaDisabledCaseVerdict(theme, c)));
}

const frames = '(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))))()';
const running = (el) => `${el}.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length`;
const restScan = `(() => { const probe = document.createElement('span'); document.body.append(probe); probe.style.backgroundImage = 'var(--color-neutral-fade)';
  const probeImage = getComputedStyle(probe).backgroundImage; probe.remove();
  const read = (t) => { const el = document.querySelector(t.selector); if (!el) return { name: t.name, missing: true }; const cs = getComputedStyle(el);
    return { name: t.name, image: cs.backgroundImage, color: cs.backgroundColor, border: cs.borderTopWidth, ink: cs.color, running: ${running('el')} }; };
  return { probe: probeImage, rows: TARGETS.map(read),
    selectedChip: getComputedStyle(document.querySelector('#folder-tabs .chip[data-ref="all"]')).backgroundImage }; })()`.replace('TARGETS', JSON.stringify(neutralFadeTargets));
// MSGR-11.256-DESKTOP: the received bubble's reading (the real #transcript row) plus an off-screen fixture on document.body (never inside
// #transcript, so voice.js's observer and the anchor are undisturbed): a voice action in a received bubble and one in a sent bubble, both aria-disabled.
const recvScan = `(() => { const probe = document.createElement('span'); document.body.append(probe); probe.style.backgroundImage = 'var(--color-recv-fade)';
  const probeImage = getComputedStyle(probe).backgroundImage; probe.remove();
  const voice = '<span class="msg-voice"><button type="button" class="msg-file-action" aria-disabled="true">Play</button></span>';
  const host = document.createElement('div'); host.dataset.nfFixture = 'recv'; host.style.cssText = 'position:absolute;left:-9999px;top:0';
  host.innerHTML = '<div class="msg"><div class="msg-bubble">' + voice + '</div></div><div class="msg-own">' + voice + '</div>';
  document.body.append(host);
  try { const real = document.querySelector(${JSON.stringify(recvBubbleTarget.selector)}), rs = getComputedStyle(real), el = real;
    const ink = (b) => { const cs = getComputedStyle(b); return { ink: cs.color, border: cs.borderTopColor }; }, [recv, own] = host.querySelectorAll('button');
    return { probe: probeImage, bubble: { image: rs.backgroundImage, border: rs.borderTopWidth, running: ${running('el')} }, voice: ink(recv), ownVoice: ink(own) };
  } finally { host.remove(); } })()`;
const cleanRest = `(() => { const els = ${JSON.stringify([...neutralFadeTargets.map((t) => t.selector), recvBubbleTarget.selector])}.map((s) => document.querySelector(s));
  return els.every((el) => el && ${running('el')} === 0); })()`;
const rowState = (selector) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return [el.getAttribute('aria-selected'), el.getAttribute('aria-current')].join('|'); })()`;

export async function probeNeutralFade({ win, run, until, check, report, reportsDir }) {
  const press = makePresser({ win, run, until, reportsDir }), { wc } = press, dbg = wc.debugger;
  const restShots = neutralFadeShots(report.platform, report.arch), rowShots = rowPressShots(report.platform, report.arch), navShots = settingsRowPressShots(report.platform, report.arch);
  const measured = { rest: {}, rowPress: {}, disabled: {}, ariaDisabled: {}, recv: {} };
  const frame = () => run(frames, 'two frames painted');
  const setTheme = (theme) => run(`document.documentElement.dataset.theme = '${theme}'; ${frames}`, `${theme} theme painted`);
  const before = await run("document.documentElement.getAttribute('data-theme')", 'theme before the neutral fade probe');
  const block = (on) => run(on
    ? `(() => { window.__nfBlock = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
        // Registered after press.js's capture listeners, so press.js has already seen the key; pins.js / chats.js / settings-nav.js never do.
        window.__nfKey = (e) => { if ((e.key === ' ' || e.key === 'Enter') && e.target.closest?.('.chat-row, .settings-nav-item, #conversation-pinned-open')) e.stopImmediatePropagation(); };
        for (const t of ['click', 'contextmenu']) window.addEventListener(t, window.__nfBlock, true); window.addEventListener('keydown', window.__nfKey, true); return true; })()`
    : `(() => { for (const t of ['click', 'contextmenu']) window.removeEventListener(t, window.__nfBlock, true); window.removeEventListener('keydown', window.__nfKey, true);
        delete window.__nfBlock; delete window.__nfKey; return true; })()`, on ? 'swallow clicks and row keys' : 'stop swallowing');
  const fixtures = await run(`(() => { const tabs = document.getElementById('folder-tabs'), chip = document.createElement('button');
    chip.className = 'chip'; chip.type = 'button'; chip.setAttribute('role', 'tab'); chip.setAttribute('aria-selected', 'false'); chip.dataset.kind = 'user'; chip.dataset.nfFixture = '1'; chip.textContent = 'Work';
    tabs.insertBefore(chip, tabs.querySelector('[data-ref="unread"]'));
    const pinned = document.getElementById('conversation-pinned'), text = document.getElementById('conversation-pinned-text'), wasHidden = pinned.hidden, wasText = text.textContent;
    pinned.hidden = false; if (!text.textContent) text.textContent = 'Pinned message';
    const newMessage = document.getElementById('new-message'), multi = document.getElementById('multi-toggle');
    return { wasHidden, wasText, newMessageDisabled: newMessage.disabled, multiDisabled: multi.disabled, multiAria: multi.getAttribute('aria-disabled') }; })()`, 'neutral fade fixtures');
  // One inert control (a disabled button, or MSGR-11.237-DESKTOP's aria-disabled="true" one) held three ways per target: nothing about it reacts.
  // `focusFirst`: an aria-disabled button keeps focus, so a key case focuses it BEFORE the first reading (ariaDisabledCaseVerdict explains the focus ring).
  const inertCases = async (theme, label, targets, focusFirst) => {
    await setTheme(theme);
    const cases = [];
    await block(true);
    try {
      for (const t of targets) for (const input of pressInputs) {
        const name = `${label} ${theme} ${t.name} ${input}`, key = input === 'space' ? 'Space' : 'Enter', sel = JSON.stringify(t.selector);
        const r = await press.box(t.selector), point = { x: Math.round(r[0] + r[2] / 2), y: Math.round(r[1] + r[3] / 2) };
        await run(`(() => { document.activeElement?.blur?.(); window.__nfSeen = 0; const seen = () => { window.__nfSeen++; };
          const kinds = ['keydown', 'mouseup', 'pointerup']; // a disabled control may swallow the mouse event but not the pointer one
          window.__nfSeenOff = () => { for (const k of kinds) window.removeEventListener(k, seen, true); };
          for (const k of kinds) window.addEventListener(k, seen, true); return true; })()`, `${name}: input listener`);
        wc.sendInputEvent({ type: 'mouseMove', ...point });
        if (focusFirst && input !== 'mouse') await run(`(() => { document.querySelector(${sel}).focus(); return true; })()`, `${name}: focused before the first reading`);
        await frame();
        const c = { name: t.name, input, theme };
        const measure = () => run(`(() => { const el = document.querySelector(${sel}), cs = getComputedStyle(el), after = getComputedStyle(el, '::after');
          const rect = (n) => { const b = n.getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; }, px = (l) => l.map((v) => parseFloat(v));
          return { disabled: el.disabled, ariaDisabled: el.getAttribute('aria-disabled'), rect: rect(el), parent: rect(el.parentElement), siblings: [...el.parentElement.children].filter((n) => n !== el).map(rect),
            padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].join(' '), outline: [cs.outlineStyle, cs.outlineWidth, cs.outlineOffset, cs.outlineColor].join(' '),
            border: px([cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth]),
            radii: px([cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius]),
            image: cs.backgroundImage, color: cs.backgroundColor, ink: cs.color, active: el.matches(':active'), dataPressed: el.getAttribute('data-pressed'), focused: document.activeElement === el,
            layer: { opacity: after.opacity } }; })()`, `${name}: measured`);
        c.before = await measure();
        const shotBefore = input === 'mouse' ? await press.capture(r) : null;
        if (input === 'mouse') { wc.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 }); }
        else { await run(`(() => { document.querySelector(${sel}).focus(); return true; })()`, `${name}: focus attempt`); wc.sendInputEvent({ type: 'keyDown', keyCode: key }); }
        await frame(); await until(`document.querySelector(${sel}).getAnimations({ subtree: true }).every((a) => a.playState !== 'running')`, `${name}: no animation`);
        c.during = await measure();
        if (shotBefore) c.pixels = press.pixels(r, shotBefore, await press.capture(r));
        if (input === 'mouse') wc.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 }); else wc.sendInputEvent({ type: 'keyUp', keyCode: key });
        // The input's own arrival signal (a mouse-up or a key-down reached the window), so a swallowed event cannot pass as "no reaction".
        c.signal = await run('new Promise((resolve) => { const t0 = performance.now(); const tick = () => { if (window.__nfSeen > 0) resolve(true); else if (performance.now() - t0 > 3000) resolve(false); else requestAnimationFrame(tick); }; tick(); })', `${name}: input arrived`);
        await run('window.__nfSeenOff(); delete window.__nfSeenOff; delete window.__nfSeen; true', `${name}: listener removed`);
        cases.push(c);
      }
    } finally { await block(false); }
    return cases;
  };
  try {
    // Keyboard input needs the key window; another app may have taken focus since the press probe, so ask for it back first.
    win.show(); win.focus();
    await until('document.hasFocus()', 'neutral fade probe window focused');
    await until("document.querySelector('#transcript .msg:not(.msg-own) .msg-bubble') !== null && document.querySelectorAll('#chat-rows .chat-row').length >= 4", 'received bubble and chat rows present');
    // ---- Resting fills: explicit Dark / Light, then System under each emulated OS scheme. ----
    for (const [i, theme] of ['dark', 'light'].entries()) {
      await setTheme(theme); await until(cleanRest, `${theme}: no animation running on the secondary controls`);
      const m = { theme, ...await run(restScan, `${theme}: resting fills`) };
      await writeFile(new URL(restShots[i], reportsDir), (await wc.capturePage()).toPNG());
      m.system = [];
      const recv = measured.recv[theme] = { theme, ...await run(recvScan, `${theme}: received bubble and voice action`), system: [] };
      dbg.attach('1.3');
      try {
        await run("document.documentElement.removeAttribute('data-theme'); true", `${theme}: System`);
        for (const os of ['dark', 'light']) {
          await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: os }] });
          await run(frames, `System under OS ${os} painted`); await until(cleanRest, `System ${os}: no animation running`);
          const s = await run(restScan, `System under OS ${os}: resting fills`);
          m.system.push({ os, probe: s.probe, images: s.rows.map((r) => r.image) });
          const r = await run(recvScan, `System under OS ${os}: received bubble and voice action`);
          recv.system.push({ os, probe: r.probe, image: r.bubble.image, voiceInk: r.voice.ink });
        }
        await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [] });
      } finally { if (dbg.isAttached()) dbg.detach(); }
      measured.rest[theme] = m;
    }
    // ---- Rows and cards, held by real input, per theme. ----
    for (const [i, theme] of ['dark', 'light'].entries()) {
      await setTheme(theme);
      const cases = [], withState = async (k, input, name, shot) => {
        const state = { before: await run(rowState(k.selector), `${name}: row state before`) };
        const c = await press.pressCase(k, input, name, shot); state.after = await run(rowState(k.selector), `${name}: row state after`);
        return { ...c, state }; };
      await block(true);
      try {
        for (const k of rowPressCases.filter((x) => x.name !== 'settings-row'))
          for (const input of pressInputs) cases.push(await withState(k, input, `row press ${theme} ${k.name} ${input}`, k.name === 'chat-row' && input === 'mouse' ? rowShots[i] : null));
      } finally { await block(false); }
      await run("document.getElementById('rail-settings').click(); true", 'open Settings');
      await until("document.body.dataset.view === 'settings'", 'settings view');
      await block(true);
      try {
        const k = rowPressCases.find((x) => x.name === 'settings-row');
        for (const input of pressInputs) cases.push(await withState(k, input, `row press ${theme} ${k.name} ${input}`, input === 'mouse' ? navShots[i] : null));
      } finally { await block(false); }
      await run("document.getElementById('rail-chats').click(); true", 'back to chats');
      await until("document.body.dataset.view !== 'settings'", 'workspace view');
      measured.rowPress[theme] = { theme, cases };
    }
    // ---- A disabled button, held three ways: nothing about it reacts. ----
    await run("(() => { document.getElementById('multi-toggle').disabled = true; return true; })()", 'Multi disabled by the probe');
    for (const theme of ['dark', 'light']) measured.disabled[theme] = { theme, cases: await inertCases(theme, 'disabled', disabledTargets, false) };
    // ---- MSGR-11.237-DESKTOP nit 1: Multi enabled again but aria-disabled="true" (it keeps focus), held three ways: still no press. ----
    await run("(() => { const m = document.getElementById('multi-toggle'); m.disabled = false; m.setAttribute('aria-disabled', 'true'); return true; })()", 'Multi aria-disabled by the probe');
    for (const theme of ['dark', 'light']) measured.ariaDisabled[theme] = { theme, cases: await inertCases(theme, 'aria-disabled', ariaDisabledTargets, true) };
  } finally {
    if (dbg.isAttached()) dbg.detach();
    await run(`(() => { const html = document.documentElement;
      document.querySelectorAll('[data-nf-fixture]').forEach((n) => n.remove());
      const pinned = document.getElementById('conversation-pinned'); pinned.hidden = ${fixtures.wasHidden === true}; document.getElementById('conversation-pinned-text').textContent = ${JSON.stringify(fixtures.wasText)};
      document.getElementById('multi-toggle').disabled = ${fixtures.multiDisabled === true};
      ${fixtures.multiAria === null ? "document.getElementById('multi-toggle').removeAttribute('aria-disabled');" : `document.getElementById('multi-toggle').setAttribute('aria-disabled', ${JSON.stringify(fixtures.multiAria)});`}
      document.getElementById('new-message').disabled = ${fixtures.newMessageDisabled === true};
      document.activeElement?.blur?.();
      ${before === null ? "html.removeAttribute('data-theme');" : `html.dataset.theme = ${JSON.stringify(before)};`}
      return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))); })()`, 'state restored after the neutral fade probe');
  }
  report.measurements.neutralFade = measured.rest; report.measurements.rowPress = measured.rowPress; report.measurements.disabledPress = measured.disabled;
  report.measurements.ariaDisabledPress = measured.ariaDisabled; report.measurements.recvBubble = measured.recv;
  report.neutralFadeScreenshots = [...restShots, ...rowShots, ...navShots];
  check(neutralFadeCheck, ['dark', 'light'].every((t) => neutralFadeVerdict(t, measured.rest[t])), measured.rest);
  check(recvBubbleCheck, ['dark', 'light'].every((t) => recvBubbleVerdict(t, measured.recv[t])), measured.recv);
  check(rowPressCheck, ['dark', 'light'].every((t) => rowPressVerdict(t, measured.rowPress[t])), measured.rowPress);
  check(disabledPressCheck, ['dark', 'light'].every((t) => disabledVerdict(t, measured.disabled[t])), measured.disabled);
  check(ariaDisabledPressCheck, ['dark', 'light'].every((t) => ariaDisabledVerdict(t, measured.ariaDisabled[t])), measured.ariaDisabled);
}
