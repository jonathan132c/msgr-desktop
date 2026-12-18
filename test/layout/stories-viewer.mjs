// MSGR-23.13-DESKTOP: the story viewer MEASURED in the production-sandboxed layout window (design/msgr/DesktopStories.dc.html).
// Geometry / focus / motion only. This window has no preload bridge, so the entrypoint's story-viewer.js returned at load; the
// probe runs the SAME shipped source once more with a controlled layout-only bridge (three stories of one row: a text story, a
// text story with a link, a photo with a caption) and selects the row as stories.js does (#stories[data-selected]). The
// bridge/dispatcher behaviour is proven by test/story-viewer-ui.test.mjs and test/story-viewer.test.mjs, not here.
import { readFile } from 'node:fs/promises';

export const storyViewerChecks = Object.freeze([
  'MSGR-23.13: the stage measures 400 x 700 px with a 24 px radius and the artboard shadow, flanked 28 px away by the 48 px round Previous story / Next story buttons; Close stories is 44 px with a 15 px radius at the top right',
  'MSGR-23.13: one 3 px bar per story, 4 px apart and 12 px from the stage edges, the current one running ds-fill over 5 s; the header has the 34 px, 12 px-radius avatar, the 14 px / 600 name, the 12 px .75 subtitle and 40 px Pause, Mute and More options',
  'MSGR-23.13: a text story renders in the display font at 34 px / 700 on its background; a photo fills the stage (object-fit contain) with its caption at 14 px .7 opacity; MSGR-23.7: the hint row reads the five chips, "R reply" between "M mute" and "Esc close"',
  'MSGR-23.13: from Previous story, real Tab input reaches Pause, Mute, More options, the link chip, (MSGR-23.7) the Reply field and the three React buttons, Next story and Close stories in order, each with a visible focus ring',
  'MSGR-23.13: under prefers-reduced-motion: reduce .ds-run resolves to animation: none at scaleX(.5)',
  'MSGR-23.7: the Reply field is 44 px tall with a 22 px radius and a 1 px border at 35% white, the three React buttons 40 x 40 px with a 20 px radius on 12% white and an 18 px emoji, 12 px from the stage sides, 14 px from its bottom, 8 px apart; a photo caption stands above the bar',
  'MSGR-23.7: real R input focuses the Reply field and types no r into it; while it has focus .ds-run holds its transform, and after blur it moves again',
  'MSGR-23.25: a video story (decoded frames from the controlled bridge) fills the stage like a photo: its canvas measures 400 x 700 px with object-fit contain, the caption is 14 px at .7 opacity, data-kind is video and the stage is named "Video, <caption>"',
  'MSGR-11.274: a real click on More options holds .ds-run (the computed transform is identical 1.5 s apart, data-held true); a real Esc closes the menu and the bar runs again',
]);

const bridge = `(() => {
  const rgba = btoa(String.fromCharCode(...new Array(16).fill(200)));
  const story = (index) => {
    const base = { schemaVersion: 1, found: true, storyRef: String(index).repeat(32), body: '', background: '', font: '', caption: '', subtitle: '2 h ago · ' + (index + 1) + ' of 3',
      position: index + 1, total: 3, duration: 5000, hasLink: false, viewed: false, chatRef: '', replyName: 'Reply to Mara…', canReply: true };
    if (index === 0) return { ...base, kind: 'text', body: 'Rent strike meeting moved to Thursday.', font: 'display', background: '#3E6B14' };
    if (index === 1) return { ...base, kind: 'text', body: 'First tomatoes of the year. Bring a bag Saturday.', font: 'display', background: '#1F5F8B', hasLink: true };
    return { ...base, kind: window.__storyVideo ? 'video' : 'photo', caption: 'Saturday market' };
  };
  window.__storyStart = 1; window.__storyVideo = false; window.__storyFrames = 0;
  const none = { schemaVersion: 1, state: 'none', seq: 0, position: 0, width: 0, height: 0, rgba: new Uint8Array(0) };
  window.msgr = Object.freeze({ invoke: async (channel, payload) => {
    if (channel === 'stories.open') return { schemaVersion: 1, found: true, name: 'Mara Okafor', count: 3, start: window.__storyStart };
    if (channel === 'stories.view') return story(payload.index);
    if (channel === 'stories.media') return { schemaVersion: 1, state: 'ready', width: 2, height: 2, rgba };
    if (channel === 'stories.markViewed') return { schemaVersion: 1, done: true };
    if (channel === 'stories.reply' || channel === 'stories.react') return { schemaVersion: 1, state: 'queued' };
    // MSGR-23.25: the video story's playback, controlled: ready at once, ONE decoded 2 x 2 frame, then nothing new.
    if (channel === 'stories.video') return { schemaVersion: 1, state: 'ready', duration: 9000, width: 2, height: 2 };
    if (channel === 'stories.frame') return window.__storyFrames++ === 0 ? { schemaVersion: 1, state: 'frame', seq: 1, position: 0, width: 2, height: 2, rgba: new Uint8Array(16).fill(200) } : none;
    if (channel === 'stories.playback') return { schemaVersion: 1, done: true, paused: false, muted: false };
    return { schemaVersion: 1, opened: false };
  } });
  return true;
})()`;

const measure = `(() => {
  const L = window.__layout, by = (id) => document.getElementById(id), cs = (n) => getComputedStyle(n);
  const stage = by('story-stage'), bars = [...by('story-bars').children], text = by('story-view-text');
  const fill = by('story-bars').querySelector('.ds-run');
  return { stage: L.box(stage), radius: cs(stage).borderTopLeftRadius, shadow: cs(stage).boxShadow, background: cs(stage).backgroundColor, kind: by('story-viewer').dataset.kind,
    prev: L.box(by('story-prev')), prevRadius: cs(by('story-prev')).borderTopLeftRadius, next: L.box(by('story-next')), nextRadius: cs(by('story-next')).borderTopLeftRadius,
    close: L.box(by('story-close')), closeRadius: cs(by('story-close')).borderTopLeftRadius, closeName: L.name(by('story-close')),
    bars: bars.map((b) => L.box(b)), barsHidden: by('story-bars').getAttribute('aria-hidden'),
    run: fill ? { name: cs(fill).animationName, duration: cs(fill).animationDuration, timing: cs(fill).animationTimingFunction, transform: cs(fill).transform } : null,
    avatar: L.box(by('story-avatar')), avatarRadius: cs(by('story-avatar')).borderTopLeftRadius,
    name: { text: by('story-name').textContent, size: cs(by('story-name')).fontSize, weight: cs(by('story-name')).fontWeight },
    subtitle: { text: by('story-subtitle').textContent, size: cs(by('story-subtitle')).fontSize, opacity: cs(by('story-subtitle')).opacity },
    controls: ['story-pause', 'story-mute', 'story-more'].map((id) => ({ id, box: L.box(by(id)), name: L.name(by(id)) })),
    body: { box: L.box(by('story-body')), family: cs(by('story-body')).fontFamily, size: cs(by('story-body')).fontSize, weight: cs(by('story-body')).fontWeight,
      leading: cs(by('story-body')).lineHeight, tracking: cs(by('story-body')).letterSpacing, displayFamily: cs(document.documentElement).getPropertyValue('--font-display').trim() },
    caption: { box: L.box(by('story-caption')), size: cs(by('story-caption')).fontSize, opacity: cs(by('story-caption')).opacity },
    picture: { box: L.box(by('story-picture')), fit: cs(by('story-picture')).objectFit },
    link: L.box(by('story-view-link')), textTop: L.box(text).y,
    hints: [...by('story-hints').children].map((n) => n.textContent.replace(/\\s+/g, ' ').trim()), hintSize: cs(by('story-hints')).fontSize,
    label: stage.getAttribute('aria-label'),
    reply: (() => {
      const field = by('story-reply'), buttons = [...by('story-reply-bar').querySelectorAll('.dsv-react')], bar = L.box(by('story-reply-bar')), f = cs(field);
      return { bar, field: L.box(field), radius: f.borderTopLeftRadius, border: f.borderTopWidth + ' ' + f.borderTopStyle + ' ' + f.borderTopColor, size: f.fontSize, placeholder: field.placeholder, disabled: field.disabled,
        buttons: buttons.map((b) => ({ box: L.box(b), radius: cs(b).borderTopLeftRadius, fill: cs(b).backgroundColor, size: cs(b).fontSize, name: L.name(b) })) };
    })() };
})()`;

/** The computed font-family serializes with double quotes where the token wrote single ones. */
const unquote = (family) => family.replace(/['"]/g, '');
const frames = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`;

export async function probeStoryViewer({ win, run, until, check, report }) {
  const wc = win.webContents;
  win.show(); win.focus();
  await run(bridge, 'controlled layout-only story bridge');
  await run(await readFile(new URL('../../src/renderer/story-viewer.js', import.meta.url), 'utf8'), 'production story viewer script for measurements');
  const select = async (start, name) => {
    // Two writes in two turns, so story-viewer.js's observer sees the clear before the selection (one turn would coalesce them).
    await run(`(() => { window.__storyStart = ${start}; document.getElementById('stories').dataset.selected = ''; return true; })()`, `${name} cleared`);
    await until("document.getElementById('story-viewer').dataset.state === 'empty'", `${name} viewer empty`);
    await run(`(() => { document.getElementById('stories').dataset.selected = 'ab'.repeat(16); return true; })()`, name);
    await until(`document.getElementById('story-subtitle').textContent === '2 h ago · ${start + 1} of 3' && document.getElementById('story-viewer').dataset.state === 'showing'`, `${name} shown`);
    await run(frames, `${name} painted`);
  };
  wc.debugger.attach('1.3');
  const media = (value) => wc.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
  try {
    // Reduced motion first: nothing advances while the probe measures.
    await media('reduce');
    await select(1, 'text story with a link');
    const text = await run(measure, 'story viewer text geometry');
    await select(2, 'photo story');
    await until("!document.getElementById('story-picture').hidden", 'photo painted');
    const photo = await run(measure, 'story viewer photo geometry');
    // MSGR-23.25: the same third story as a video: the canvas is painted from the controlled bridge's decoded frame.
    await run('(() => { window.__storyVideo = true; window.__storyFrames = 0; return true; })()', 'controlled bridge: the third story is a video');
    await select(2, 'video story');
    await until("document.getElementById('story-viewer').dataset.kind === 'video' && !document.getElementById('story-picture').hidden", 'video frame painted');
    const video = await run(measure, 'story viewer video geometry');
    await run('(() => { window.__storyVideo = false; return true; })()', 'controlled bridge: the third story is a photo again');
    await media('no-preference');
    await select(1, 'running text story');
    const running = await run(measure, 'story viewer running bar');
    // Real Tab input from Previous story (focused once by script) through the viewer's controls; each Tab awaited on its focusin.
    await run(`(() => { window.__storyTabs = 0; document.getElementById('story-prev').focus(); return true; })()`, 'start story keyboard order');
    const keyboard = [];
    for (let i = 0; i < 10; i++) {
      await run(`(() => { const n = ++window.__storyTabs; document.addEventListener('focusin', () => { window.__storyFocused = n; }, { once: true }); return true; })()`, 'arm story focus signal');
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
      await until(`window.__storyFocused === ${i + 1}`, `story Tab ${i + 1} moved focus`);
      keyboard.push(await run(`(() => { const n = document.activeElement, c = getComputedStyle(n); return { id: n.id || n.getAttribute('aria-label'), focus: n.matches(':focus-visible'), outline: c.outlineStyle, width: c.outlineWidth }; })()`, 'story visible focus'));
    }
    // MSGR-23.7: real R input. keyDown + char + keyUp, as a keyboard delivers them: the field takes the focus and receives no 'r'; its focus holds
    // the running bar (the computed transform stays put across 1.5 s), and a blur lets it run again.
    await select(1, 'text story for the reply field');
    await run(`(() => { document.activeElement && document.activeElement.blur(); window.__replyFocused = false; document.getElementById('story-reply').addEventListener('focus', () => { window.__replyFocused = true; }, { once: true }); return true; })()`, 'arm reply focus signal');
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'R' }); wc.sendInputEvent({ type: 'char', keyCode: 'r' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'R' });
    await until('window.__replyFocused === true', 'R focused the reply field');
    await run(frames, 'reply focused painted');
    const sample = `(() => { const n = document.querySelector('#story-bars .ds-run'); return { transform: getComputedStyle(n).transform, held: document.getElementById('story-bars').dataset.held ?? '', active: document.activeElement.id, value: document.getElementById('story-reply').value }; })()`;
    const heldBefore = await run(sample, 'held bar first sample');
    await run(`new Promise((r) => setTimeout(() => r(true), 1500))`, 'a held bar is sampled again 1.5 s later');
    const heldAfter = await run(sample, 'held bar second sample');
    await run(`(() => { document.getElementById('story-reply').blur(); return true; })()`, 'blur the reply field');
    await run(`new Promise((r) => setTimeout(() => r(true), 1000))`, 'a released bar runs again');
    const released = await run(sample, 'released bar sample');
    // MSGR-11.274 nit 3: a REAL click on More options opens the menu; it holds the running bar (data-held) like the reply field's focus does,
    // and a real Esc closes it so the bar runs again.
    await select(1, 'text story for More options');
    const centre = await run(`(() => { const r = document.getElementById('story-more').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`, 'More options centre');
    await run(`(() => { window.__menuOpened = false; document.getElementById('story-more').addEventListener('click', () => { window.__menuOpened = true; }, { once: true }); return true; })()`, 'arm More options signal');
    wc.sendInputEvent({ type: 'mouseDown', x: centre.x, y: centre.y, button: 'left', clickCount: 1 }); wc.sendInputEvent({ type: 'mouseUp', x: centre.x, y: centre.y, button: 'left', clickCount: 1 });
    await until('window.__menuOpened === true', 'a real click opened More options');
    await run(frames, 'menu held painted');
    const menuSample = `(() => { const n = document.querySelector('#story-bars .ds-run'); return { transform: getComputedStyle(n).transform, held: document.getElementById('story-bars').dataset.held ?? '', expanded: document.getElementById('story-more').getAttribute('aria-expanded') }; })()`;
    const menuBefore = await run(menuSample, 'menu-held bar first sample');
    await run(`new Promise((r) => setTimeout(() => r(true), 1500))`, 'a menu-held bar is sampled again 1.5 s later');
    const menuAfter = await run(menuSample, 'menu-held bar second sample');
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await until("document.getElementById('story-menu').hidden === true", 'a real Esc closed More options');
    await run(`new Promise((r) => setTimeout(() => r(true), 1000))`, 'a bar released from the menu runs again');
    const menuReleased = await run(menuSample, 'menu-released bar sample');
    await media('reduce');
    await select(1, 'reduced-motion text story');
    const reduced = await run(measure, 'story viewer reduced motion');
    report.measurements.storyViewer = { text, photo, video, running, keyboard, reduced, held: { heldBefore, heldAfter, released }, menu: { heldBefore: menuBefore, heldAfter: menuAfter, released: menuReleased } };
    const flank = (m) => Math.abs(m.stage.x - m.prev.right - 28) <= 1 && Math.abs(m.next.x - m.stage.right - 28) <= 1;
    check(storyViewerChecks[0], text.stage.w === 400 && text.stage.h === 700 && text.radius === '24px' && text.shadow === 'rgba(0, 0, 0, 0.35) 0px 24px 60px 0px'
      && [text.prev, text.next].every((b) => b.shown && b.w === 48 && b.h === 48) && text.prevRadius === '24px' && text.nextRadius === '24px' && flank(text)
      && text.close.shown && text.close.w === 44 && text.close.h === 44 && text.closeRadius === '15px' && text.closeName === 'Close stories', text);
    const barsOk = (m) => m.bars.length === 3 && m.bars.every((b) => b.h === 3) && m.bars[0].x - m.stage.x === 12 && m.stage.right - m.bars[2].right === 12
      && m.bars[0].y - m.stage.y === 12 && m.bars[1].x - m.bars[0].right === 4 && m.bars[2].x - m.bars[1].right === 4 && m.barsHidden === 'true';
    check(storyViewerChecks[1], barsOk(running) && running.run && running.run.name === 'ds-fill' && running.run.duration === '5s' && running.run.timing === 'linear'
      && running.avatar.w === 34 && running.avatar.h === 34 && running.avatarRadius === '12px' && running.name.text === 'Mara Okafor' && running.name.size === '14px' && running.name.weight === '600'
      && running.subtitle.text === '2 h ago · 2 of 3' && running.subtitle.size === '12px' && running.subtitle.opacity === '0.75'
      && running.controls.map((c) => c.name).join('|') === 'Pause|Mute|More options' && running.controls.every((c) => c.box.w === 40 && c.box.h === 40), running);
    check(storyViewerChecks[2], text.kind === 'text' && text.background === 'rgb(31, 95, 139)' && text.body.size === '34px' && text.body.weight === '700' && text.body.leading === '38.08px'
      && text.body.tracking === '-0.4px' && unquote(text.body.family) === unquote(text.body.displayFamily) && text.textTop - text.stage.y === 230 && text.link.shown && text.label === 'First tomatoes of the year. Bring a bag Saturday.'
      && photo.kind === 'photo' && photo.picture.box.shown && photo.picture.box.w === 400 && photo.picture.box.h === 700 && photo.picture.fit === 'contain'
      && photo.caption.box.shown && photo.caption.size === '14px' && photo.caption.opacity === '0.7' && photo.label === 'Photo, Saturday market'
      && JSON.stringify(text.hints) === JSON.stringify(['← → previous / next', 'Space pause', 'M mute', 'R reply', 'Esc close']) && text.hintSize === '13px', { text, photo });
    check(storyViewerChecks[3], JSON.stringify(keyboard.map((k) => k.id)) === JSON.stringify(['story-pause', 'story-mute', 'story-more', 'story-view-link', 'story-reply', 'React ❤️', 'React 😂', 'React 🔥', 'story-next', 'story-close'])
      && keyboard.every((k) => k.focus && k.outline !== 'none' && parseFloat(k.width) > 0), keyboard);
    check(storyViewerChecks[4], reduced.run !== null && reduced.run.name === 'none' && reduced.run.transform === 'matrix(0.5, 0, 0, 1, 0, 0)', reduced.run);
    // MSGR-23.7: the bar's box inside the stage (14 px up, 12 px in), the field and the buttons 8 px apart, then the photo caption above the bar.
    const bar = text.reply, field = bar.field, [heart, laugh, fire] = bar.buttons;
    const end = (b) => b.x + b.w, bottom = (b) => b.y + b.h;
    const gaps = [Math.abs(laugh.box.x - end(heart.box)), Math.abs(fire.box.x - end(laugh.box)), Math.abs(heart.box.x - end(field))];
    check(storyViewerChecks[5], field.h === 44 && bar.radius === '22px' && bar.border === '1px solid rgba(255, 255, 255, 0.35)' && bar.size === '14px' && bar.placeholder === 'Reply to Mara…' && bar.disabled === false
      && bar.buttons.length === 3 && bar.buttons.every((b) => b.box.w === 40 && b.box.h === 40 && b.radius === '20px' && b.fill === 'rgba(255, 255, 255, 0.12)' && b.size === '18px')
      && bar.buttons.map((b) => b.name).join('|') === 'React ❤️|React 😂|React 🔥' && Math.abs(bottom(text.stage) - bottom(bar.bar) - 14) <= 1
      && Math.abs(bar.bar.x - text.stage.x - 12) <= 1 && Math.abs(end(text.stage) - end(bar.bar) - 12) <= 1 && gaps.every((g) => Math.abs(g - 8) <= 1)
      && bottom(photo.caption.box) <= photo.reply.bar.y, { reply: text.reply, gaps, caption: photo.caption.box, bar: photo.reply.bar });
    check(storyViewerChecks[6], heldBefore.active === 'story-reply' && heldBefore.value === '' && heldBefore.held === 'true' && heldAfter.transform === heldBefore.transform && heldAfter.held === 'true'
      && released.held === '' && released.transform !== heldBefore.transform, { heldBefore, heldAfter, released });
    check(storyViewerChecks[7], video.kind === 'video' && video.picture.box.shown && video.picture.box.w === 400 && video.picture.box.h === 700 && video.picture.fit === 'contain'
      && video.caption.box.shown && video.caption.size === '14px' && video.caption.opacity === '0.7' && video.label === 'Video, Saturday market', video);
    check(storyViewerChecks[8], menuBefore.held === 'true' && menuBefore.expanded === 'true' && menuAfter.transform === menuBefore.transform && menuAfter.held === 'true'
      && menuReleased.held === '' && menuReleased.expanded === 'false' && menuReleased.transform !== menuBefore.transform, { menuBefore, menuAfter, menuReleased });
  } finally {
    await media('no-preference');
    wc.debugger.detach();
    await run("(() => { document.getElementById('stories').dataset.selected = ''; return true; })()", 'story viewer cleared');
    await until("document.getElementById('story-viewer').dataset.state === 'empty'", 'story viewer emptied');
    // The controlled bridge goes, as story-compose.mjs removes its own: later probes start from the bridge-less window.
    await run('delete window.msgr; delete window.__storyStart; delete window.__storyVideo; delete window.__storyFrames; true', 'story viewer: the controlled bridge removed');
  }
}
