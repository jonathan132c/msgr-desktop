import { app, BrowserWindow, ipcMain } from 'electron';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dispatchCapability, mayNavigate, mayRequest, permissionDecision, windowOpenAction, windowPreferences } from '../../dist/main/security.js';
import { storiesBoundary } from '../../dist/main/stories-boundary.js';
import { storiesViewerBoundary } from '../../dist/main/stories-viewer-boundary.js';
import { maxStories } from '../../dist/main/stories.js';
import { storedStory } from '../fixtures/stories/stories-ui.mjs';
import { storyState } from '../fixtures/stories/state.mjs';
import { storyLayoutChecks } from './evidence.mjs';

const entry = new URL('../../dist/renderer/index.html', import.meta.url);
const storyText = 'First tomatoes of the year. Bring a bag Saturday.';

export async function probeStoriesViewer({ check, report, reportsDir, within }) {
  const now = 1_800_000_000_000, authorAci = 'fedcba98-7654-4321-8765-0123456789ab';
  const attachment = { attachmentId: authorAci, size: 16, viewOnce: false, key: Buffer.alloc(32).toString('base64'),
    digest: Buffer.alloc(32).toString('base64'), nonce: Buffer.alloc(12).toString('base64') };
  const seed = ['display', 'body', 'mono', 'photo', 'video'].map((kind, i) => {
    const row = storedStory({ authorAci, timestamp: now - (5 - i) * 3_600_000 });
    if (i < 3) {
      row.text = { body: i === 0 ? storyText : `Story in ${kind}`, background: ['#3E6B14', '#1F5F8B', '#6B3FA0'][i], font: kind };
      if (i === 0) row.link = 'https://example.org/garden';
    } else {
      row.text = null;
      row.caption = 'Garden plot';
      row.attachment = { ...attachment, contentType: kind === 'photo' ? 'image/png' : 'video/mp4', duration: 9000 };
    }
    return row;
  });
  const state = { now, members: () => [{ aci: authorAci, row: { kind: 'direct' } }],
    titles: { direct: new Map([[authorAci, 'Mara Okafor']]), groups: new Map() } };
  let { stories } = storyState({ ...state, seed });
  if (stories.list().length !== 1 || stories.stored()?.length !== seed.length) throw new Error('Stories layout fixture refused');
  // Synthetic decoded non-square pixels feed the actual stage. The separate native media probe verifies decoding.
  const frame = () => ({ width: 200, height: 100, rgba: new Uint8Array(200 * 100 * 4).fill(230), duration: 9000, position: 0 });
  const viewer = storiesViewerBoundary({ service: () => stories, allowed: () => true, members: () => [],
    media: async (file) => file.contentType === 'image/png' ? { state: 'photo', pixels: frame() }
      : { state: 'video', output: { frame: async () => frame(), keepAlive: () => true, stop() {} } } });
  const handlers = { ...storiesBoundary(() => stories), ...viewer.handlers,
    'sync.status': () => ({ schemaVersion: 1, state: 'applied', contacts: 0, groups: 0, conversations: 0, requests: 0,
      readReceipts: true, linkPreviews: false, revision: 0 }) };
  const win = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false, enableLargerThanScreen: true,
    webPreferences: { ...windowPreferences(), preload: fileURLToPath(new URL('../../dist/preload/preload.cjs', import.meta.url)),
      partition: 'msgr-story-layout', backgroundThrottling: false } });
  const wc = win.webContents, debug = wc.debugger, session = wc.session;
  const requested = [], errors = [];
  wc.on('console-message', ({ message }) => { if (message.startsWith('Uncaught')) errors.push(message); });
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(permissionDecision()));
  session.setPermissionCheckHandler(() => permissionDecision());
  const root = new URL('./', entry).href;
  session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !mayRequest(details.url, root) }));
  wc.setWindowOpenHandler(() => windowOpenAction());
  wc.on('will-navigate', (event, target) => { if (!mayNavigate(target, entry.href)) event.preventDefault(); });
  for (const channel of Object.keys(handlers)) ipcMain.handle(channel, (event, payload) => {
    requested.push(channel);
    return dispatchCapability(handlers, { channel, payload, senderUrl: event.senderFrame?.url ?? '', entrypoint: entry.href });
  });
  const run = (script, name) => within(wc.executeJavaScript(script), 10_000, name);
  const until = (condition, name) => run(`(async () => {
    while (!(${condition})) await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame); return true;
  })()`, name);
  const send = (keyCode, modifiers = []) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    // Enter activates a focused Chromium button on its character event.
    if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  };
  const focus = (id) => until(`document.activeElement.id === 'story-viewer-${id}'`, `viewer focus on ${id}`);
  const focusStyle = (name) => run(`(() => {
    const el = document.activeElement, css = getComputedStyle(el);
    return { id: el.id, visible: el.matches(':focus-visible'), style: css.outlineStyle, width: css.outlineWidth };
  })()`, name);
  async function accessibleName() {
    const { root } = await debug.sendCommand('DOM.getDocument');
    const { nodeId } = await debug.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#story-viewer-stage' });
    const { nodes } = await debug.sendCommand('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
    return nodes[0]?.name?.value;
  }
  try {
    await within(win.loadURL(entry.href), 20_000, 'Stories viewer layout entrypoint');
    debug.attach();
    await debug.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    win.show();
    if (process.platform === 'darwin') app.focus({ steal: true });
    win.focus();
    await until('document.hasFocus() && innerWidth === 1440 && innerHeight === 900', 'Stories artboard viewport');
    await run(`document.getElementById('onboarding').dataset.state = 'done';
      document.getElementById('sync').hidden = false; true`, 'linked layout fixture');
    await until("document.body.dataset.view === 'workspace' && document.getElementById('rail').dataset.stories === 'enabled'", 'Stories rail enabled');
    await run("document.getElementById('rail-stories').focus()", 'focus Stories rail entry');
    send('Enter');
    try { await until("document.getElementById('story-viewer-name').textContent === 'Mara Okafor'", 'seeded viewer displayed'); }
    catch (error) {
      const status = await run(`({
        visible: document.visibilityState, route: document.body.dataset.view,
        rows: document.querySelectorAll('.story-row').length, current: document.querySelectorAll('.story-row[aria-current=true]').length,
        hidden: document.getElementById('story-viewer-player').hidden
      })`, 'viewer state on timeout');
      throw new Error(`${error.message} ${JSON.stringify({ status, requested: [...new Set(requested)], errors })}`);
    }
    send('Space');
    await until("document.getElementById('story-viewer-stage').dataset.paused === 'true'", 'Space pauses after keyboard entry');
    send('Space');
    await until("document.getElementById('story-viewer-stage').dataset.paused === 'false'", 'Space resumes from the rail');
    const geometry = await run(`(() => {
      const el = (id) => document.getElementById('story-viewer-' + id), box = (node) => {
        const { left, right, top, bottom, width, height } = node.getBoundingClientRect(); return { left, right, top, bottom, width, height };
      };
      const stage = el('stage'), stageBox = box(stage), progress = el('progress'), p = box(progress), css = getComputedStyle(stage);
      const fill = getComputedStyle(progress.querySelector('.ds-run'));
      // Vertical placement: the artboard centres the stage row and the hint row as one group in the main area, 18 px apart.
      const main = box(document.getElementById('story-viewer')), player = box(el('player')), hintRow = box(el('hints'));
      const vertical = { gap: hintRow.top - player.bottom,
        centerOffset: (player.top + hintRow.bottom) / 2 - (main.top + main.bottom) / 2 };
      return { viewport: [innerWidth, innerHeight], stage: stageBox, vertical, radius: css.borderRadius, shadow: css.boxShadow, prev: box(el('prev')), next: box(el('next')),
        close: box(el('close')), avatar: box(el('avatar')), header: ['pause','mute','more'].map((id) => box(el(id))),
        progress: { ariaHidden: progress.getAttribute('aria-hidden'), height: box(progress.firstElementChild).height,
          gap: getComputedStyle(progress).columnGap, insets: [p.left - stageBox.left, stageBox.right - p.right] },
        motion: { animation: fill.animationName, scale: new DOMMatrixReadOnly(fill.transform).a },
        hints: [...el('hints').children].map((hint) => hint.textContent.trim()) };
    })()`, 'Stories viewport measurements');
    const screenshot = `${report.platform}-${report.arch}-stories-viewer.png`;
    await writeFile(new URL(screenshot, reportsDir), (await within(wc.capturePage(), 10_000, 'Stories frame')).toPNG());
    geometry.screenshot = screenshot;
    const square = (box, size) => box.width === size && box.height === size;
    check(storyLayoutChecks[0], geometry.stage.width === 400 && geometry.stage.height === 700 && geometry.radius === '24px'
      && geometry.shadow === 'rgba(0, 0, 0, 0.35) 0px 24px 60px 0px'
      && geometry.stage.left - geometry.prev.right === 28 && geometry.next.left - geometry.stage.right === 28
      && geometry.vertical.gap === 18 && Math.abs(geometry.vertical.centerOffset) < 1
      && square(geometry.prev, 48) && square(geometry.next, 48) && square(geometry.close, 44) && square(geometry.avatar, 34)
      && geometry.header.every((box) => square(box, 40)) && geometry.progress.height === 3 && geometry.progress.gap === '4px'
      && geometry.progress.insets.every((px) => px === 12)
      && JSON.stringify(geometry.hints) === JSON.stringify(['← → previous / next', 'Space pause', 'M mute', 'Esc close']), geometry);
    const styles = async () => run(`(() => {
      const el = (id) => document.getElementById('story-viewer-' + id), t = getComputedStyle(el('text')), c = getComputedStyle(el('caption'));
      const canvas = el('canvas'), text = el('text').getBoundingClientRect(), stage = el('stage').getBoundingClientRect();
      return { font: t.fontFamily, weight: t.fontWeight, color: t.color, background: getComputedStyle(el('stage')).backgroundColor,
        centerOffset: [(text.left + text.right - stage.left - stage.right) / 2, (text.top + text.bottom - stage.top - stage.bottom) / 2],
        caption: [c.fontSize, c.opacity, c.color], media: [canvas.width, canvas.height, getComputedStyle(canvas).objectFit] };
    })()`, 'story content styles');
    const a11y = { names: [await accessibleName()], fonts: [await styles()], focus: [] };
    await run("document.getElementById('story-viewer-close').focus(); true", 'focus before first viewer tab');
    send('Tab'); await focus('prev');
    send('Tab', ['shift']); await focus('close'); a11y.focus.push(await focusStyle('close'));
    for (const id of ['prev', 'pause', 'mute', 'more']) {
      send('Tab'); await focus(id); a11y.focus.push(await focusStyle(id));
    }
    const more = await run(`(() => {
      const r = document.getElementById('story-viewer-more').getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`, 'More options hit target');
    for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, ...more, button: 'left', clickCount: 1 });
    await focus('chat');
    send('Tab', ['shift']); await focus('more');
    send('Tab'); await focus('chat'); a11y.focus.push(await focusStyle('menu item'));
    send('Escape'); await focus('more');
    send('Tab'); await focus('link'); a11y.focus.push(await focusStyle('link'));
    send('Tab'); await focus('next'); a11y.focus.push(await focusStyle('next'));
    send('Tab', ['shift']); await focus('link');
    for (let i = 2; i <= 5; i++) {
      send('Right');
      await until(`document.getElementById('story-viewer-subtitle').textContent.endsWith('${i} of 5')`, `story ${i}`);
      if (i < 4) a11y.fonts.push(await styles());
      else {
        await until("!document.getElementById('story-viewer-canvas').hidden", 'media drawn');
        a11y.names.push(await accessibleName());
        (a11y.media ??= []).push(await styles());
      }
    }
    win.setContentSize(480, 480);
    await until('innerWidth === 480 && innerHeight === 480', 'minimum Stories viewport');
    geometry.compactList = await run(`(() => {
      const list = document.querySelector('.stories-list');
      const player = document.querySelector('.ds-player');
      const box = () => {
        const { left, width } = list.getBoundingClientRect();
        const header = getComputedStyle(list.querySelector('.stories-head'));
        return [left, width, header.paddingLeft, header.paddingRight];
      };
      const open = box();
      const row = list.querySelector('#stories-new button, #stories-viewed button');
      row.scrollIntoView({ block: 'nearest', container: 'nearest' });
      const { left, top, width, height } = row.getBoundingClientRect();
      const rowReachable = row.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      player.hidden = true;
      const closed = box();
      player.hidden = false;
      return { open, closed, rowReachable };
    })()`, 'compact Stories list geometry while opening the player');
    geometry.compactControls = await run(`['prev', 'next', 'pause', 'mute', 'more'].map(id => {
      const el = document.getElementById('story-viewer-' + id);
      const { x, y, width, height } = el.getBoundingClientRect();
      return { width, height, reachable: el.contains(document.elementFromPoint(x + width / 2, y + height / 2)) };
    })`, 'compact Stories hit targets');
    geometry.compactLabels = await run(`(() => {
      const el = id => document.getElementById('story-viewer-' + id);
      return [el('avatar'), el('name'), el('subtitle'), ...el('hints').children].map(node => {
        const { left, right, top, bottom, width, height } = node.getBoundingClientRect();
        const hit = document.elementFromPoint(left + width / 2, top + height / 2);
        return { text: node.textContent.trim(), width, height, visible: width > 0 && height > 0 && left >= 0 &&
          right <= innerWidth && top >= 0 && bottom <= innerHeight && node.scrollWidth <= node.clientWidth && node.contains(hit) };
      });
    })()`, 'compact story identity, position and keyboard hints');
    win.setContentSize(760, 440);
    await until('innerWidth === 760 && innerHeight === 440', 'compact caption viewport');
    a11y.longCaption = await run(`(() => {
      const canvas = document.getElementById('story-viewer-canvas');
      document.getElementById('story-viewer-caption').textContent = 'Long story caption '.repeat(220);
      const media = canvas.getBoundingClientRect(), content = canvas.parentElement.getBoundingClientRect();
      return { visibleHeight: Math.max(0, Math.min(media.bottom, content.bottom) - Math.max(media.top, content.top)),
        scrollable: canvas.parentElement.scrollHeight > canvas.parentElement.clientHeight };
    })()`, 'media remains visible with a wrapping caption');
    check(storyLayoutChecks[1], geometry.motion.animation === 'none' && geometry.motion.scale === .5 && geometry.progress.ariaHidden === 'true'
      && geometry.compactControls.every((box, i) => box.reachable && square(box, i < 2 ? 48 : 40))
      && geometry.compactLabels.every(label => label.visible) && square(geometry.compactLabels[0], 34)
      && JSON.stringify(geometry.compactLabels.map(label => label.text)) === JSON.stringify(['MO', 'Mara Okafor', '1 h ago · 5 of 5', ...geometry.hints])
      && geometry.compactList.rowReachable && [geometry.compactList.open, geometry.compactList.closed].every(
        box => JSON.stringify(box) === JSON.stringify([72, 360, '8px', '8px']))
      && a11y.focus.every((item) => item.visible && item.style === 'solid' && item.width === '2px')
      && JSON.stringify(a11y.names) === JSON.stringify([storyText, 'Photo Garden plot', 'Video Garden plot'])
      && a11y.fonts.every((style, i) => style.font.includes(['Bricolage Grotesque', 'Hanken Grotesk', 'JetBrains Mono'][i])
        && style.weight === ['700', '600', '500'][i] && style.color === 'rgb(255, 255, 255)'
        && style.background === ['rgb(62, 107, 20)', 'rgb(31, 95, 139)', 'rgb(107, 63, 160)'][i])
      && a11y.fonts.every((style) => style.centerOffset.every((px) => Math.abs(px) < 1))
      && a11y.media.every((style) => style.caption.join() === '14px,0.7,rgb(255, 255, 255)' && style.media.join() === '200,100,contain')
      && a11y.longCaption.visibleHeight >= 75 && a11y.longCaption.scrollable, a11y);
    win.setContentSize(1440, 900);
    const denseSeed = Array.from({ length: maxStories }, (_, i) =>
      storedStory({ authorAci, timestamp: now - maxStories + i, viewed: i < maxStories - 1 }));
    stories = storyState({ ...state, seed: denseSeed }).stories;
    await within(win.loadURL(entry.href), 20_000, 'fresh workspace with the dense Stories row');
    await run("document.getElementById('onboarding').dataset.state = 'done'; document.getElementById('sync').hidden = false; true", 'linked dense row fixture');
    await until("document.body.dataset.view === 'workspace' && document.querySelector('.story-row')", 'dense row listed');
    await run("document.getElementById('rail-stories').click()", 'open the dense row');
    await until(`document.getElementById('story-viewer-subtitle').textContent.endsWith('${maxStories} of ${maxStories}')`, 'last segment displayed');
    const dense = await run(`(() => {
      const row = document.getElementById('story-viewer-progress'), bounds = row.getBoundingClientRect();
      const current = row.querySelector('.ds-run').parentElement.getBoundingClientRect();
      return { count: row.children.length, minWidth: Math.min(...Array.from(row.children, bar => bar.getBoundingClientRect().width)),
        visible: current.left >= bounds.left && current.right <= bounds.right };
    })()`, 'dense progress bar dimensions');
    check(storyLayoutChecks[2], dense.count === maxStories && dense.minWidth >= 4 && dense.visible, dense);
    report.measurements.storiesViewer = { geometry, a11y, dense };
  } finally {
    viewer.close();
    for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
    if (!win.isDestroyed()) win.destroy();
  }
}
