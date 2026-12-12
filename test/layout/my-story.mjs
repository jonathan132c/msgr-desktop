// MSGR-23.19-DESKTOP: the My story row's profile image DRIVEN and MEASURED in the production-sandboxed layout window (test/layout/probe.mjs,
// the Stories view open), the AC flow end to end through the PRODUCTION scripts story-compose.js (New story, stories.post) and story-media.js
// (the row, stories.ownMedia). The window has no preload, so a CONTROLLED frozen bridge (the probeStoryLists / toasts.mjs precedent) stands
// in for the main process: stories.post keeps a posted text story in posting order, as stories-post.ts + story-media.ts saveText do, and
// stories.ownMedia answers it OLDEST first (story-media.ts ownStoryOrder), the count with includeMedia false, the story's word / font / body
// with includeMedia true; the list / group channels answer none. Real input only (sendInputEvent clicks, webContents.insertText, a real Escape).
//   AC2: before any post, the row's measured state: data-own-story none, the 2 px dashed ring, the 24 px plus badge drawn at the avatar's
//        bottom-LEFT (4 px outside its left and bottom edges) on the accent FADE (MSGR-27.16: its measured background-image), no preview.
//   AC1: two stories posted through New story by real clicks (Post); then the row is active, the ring measures 2.5 px solid accent, the plus
//        is not rendered and the preview tile shows the MOST RECENT story ("Second story", Plum).
//   AC3: a real click on the profile image opens the viewer on the FIRST posted story ("First story"), Previous disabled; a real click on
//        Next shows the second; a real click on Close returns focus to the row. New story never opened.
//   AC4: a real click on the row's name (outside the image) opens New story, never the viewer; a real Escape closes it, focus on the row.
// The bridge is then removed and the row returns to none. No Electron import here: test/layout/evidence.mjs and the gate (plain node)
// import the check names and the verdict.
export const myStoryChecks = Object.freeze([
  'MSGR-23.19 AC2 (MSGR-11.252 N1): with no story posted the My story row is data-own-story none and draws no story ring: its ring is the MSGR-23.4 2 px dashed line-strong placeholder, not the 2.5 px solid accent story ring; a shown 24 px plus badge at the image\'s bottom-LEFT (4 px outside its left and bottom edges), no preview',
  'MSGR-23.19 AC1: after two stories are posted through New story by real clicks the row is active: a 2.5 px solid accent ring, no plus badge, and the preview is the most recent story (Second story, Plum)',
  'MSGR-23.19 AC3: a real click on the profile image opens the viewer on the first posted story (Previous disabled), a real click on Next shows the second, Close returns focus to the row; New story stays closed',
  'MSGR-23.19 AC4: a real click on the row outside the image opens New story and never the viewer; a real Escape closes it with focus back on the row',
  'MSGR-11.252 N2: the preview tile measures the story typography weight the viewer tile uses (700) and its 1.15 leading',
]);

/** The five checks' verdicts over the retained measurement (the probe and test/workspace-layout.test.mjs both use it). */
export function myStoryVerdict(m) {
  const near = (a, b, tol = 1) => typeof a === 'number' && Math.abs(a - b) <= tol;
  const n = m.none, a = m.active, v = m.viewer, o = m.outside;
  const none = n.state === 'none' && n.asked === true && n.ring.width === '2px' && n.ring.style === 'dashed'
    && n.ring.color === m.colors.lineStrong && n.ring.color !== m.colors.accent && n.plus.box.shown
    && n.plus.box.w === 24 && n.plus.box.h === 24 && n.plus.radius === '9px' && n.plus.bg === m.colors.fade
    && near(n.plus.box.x, n.avatar.x - 4) && near(n.plus.box.bottom, n.avatar.bottom + 4) && n.plus.box.right < n.avatar.right - n.avatar.w / 2
    && n.thumbnail === 0;
  const active = m.posts.length === 2 && m.posts.every((p) => p.audience === 'my-story') && a.state === 'active'
    && near(parseFloat(a.ring.width), 2.5, 0.5) && a.ring.style === 'solid' && a.ring.color === m.colors.accent && a.plus.shown === false
    && a.tile.text === 'Second story' && a.tile.background === 'plum' && a.tile.bg === m.colors.plum && a.sub === '2 updates';
  const viewer = v.hitAvatar === true && v.first === 'First story' && v.previousDisabled === true && v.second === 'Second story' && v.nextDisabled === true
    && v.composeOpened === false && v.closedFocus === true;
  const outside = o.hitAvatar === false && o.composeOpen === true && o.viewerOpen === false && o.closedFocus === true && m.cleared === true;
  const typography = a.tile.weight === '700' && a.tile.weight === v.stageWeight && near(parseFloat(a.tile.leading) / parseFloat(a.tile.size), 1.15, 0.02);
  return [none, active, viewer, outside, typography];
}

export async function probeMyStory({ app, win, run, until, check, report }) {
  const wc = win.webContents;
  if (process.platform === 'darwin') app?.focus?.({ steal: true });
  win.show(); win.focus(); wc.focus();
  await until('document.hasFocus()', 'my story: window focused');
  /** Where a real click on `selector` lands, and whether the element there is inside the row's profile image. */
  const clickAt = async (selector, name) => {
    const p = await run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); const r = el.getBoundingClientRect();
      const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
      return { x, y, avatar: document.elementFromPoint(x, y)?.closest('.story-avatar') !== null && document.elementFromPoint(x, y)?.closest('#stories-mine') !== null }; })()`, `${name}: target`);
    wc.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 }); wc.sendInputEvent({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    return p.avatar;
  };
  await run(`(() => {
    const own = [], posts = [], ask = { ownMedia: 0 };
    const none = (count) => ({ schemaVersion: 1, state: 'none', count, revision: own.length, mime: '', bytes: new Uint8Array(), kind: '', text: '', background: '', font: '' });
    const answers = {
      'stories.customLists': () => ({ schemaVersion: 1, count: 0, revision: 0 }), 'stories.groupAudiences': () => ({ schemaVersion: 1, count: 0, revision: 0 }),
      'stories.post': ({ text, background, font, audience }) => { posts.push({ audience }); own.push({ text, background, font }); return { schemaVersion: 1, state: 'posted', note: '' }; },
      'stories.ownMedia': ({ index, includeMedia }) => { ask.ownMedia++; const s = own[index];
        return includeMedia && s ? { ...none(own.length), state: 'ready', kind: 'text', text: s.text, background: s.background, font: s.font } : none(own.length); },
    };
    window.__myStory = { posts, ask };
    window.msgr = Object.freeze({ invoke: async (channel, payload) => { if (!Object.hasOwn(answers, channel)) throw new Error('capability refused'); return answers[channel](payload); } });
    return true; })()`, 'my story: controlled bridge');
  const colors = await run(`(() => { const probe = document.createElement('span'); document.body.append(probe);
    const color = (v) => { probe.style.backgroundColor = 'var(' + v + ')'; return getComputedStyle(probe).backgroundColor; };
    const image = (v) => { probe.style.backgroundImage = 'var(' + v + ')'; return getComputedStyle(probe).backgroundImage; };
    const out = { accent: color('--color-accent'), lineStrong: color('--color-line-strong'), fade: image('--color-accent-fade'), plum: color('--sc-bg-plum') }; probe.remove(); return out; })()`, 'my story: token colours');

  // AC2: the production script answered from the bridge (asked at least once) and left the row none.
  await until("window.__myStory.ask.ownMedia > 0 && document.getElementById('stories-mine').dataset.ownStory === 'none'", 'my story: the row read none from stories.ownMedia');
  const none = await run(`(() => { const L = window.__layout, q = (s) => document.querySelector(s), cs = (el) => getComputedStyle(el);
    const ring = q('#stories-mine .story-ring-mine'), plus = q('#stories-mine .story-own-add');
    return { state: q('#stories-mine').dataset.ownStory, asked: window.__myStory.ask.ownMedia > 0, avatar: L.box(q('#stories-mine .story-avatar')),
      ring: { width: cs(ring).borderTopWidth, style: cs(ring).borderTopStyle, color: cs(ring).borderTopColor },
      plus: { box: L.box(plus), radius: cs(plus).borderTopLeftRadius, bg: cs(plus).backgroundImage }, thumbnail: q('#story-own-thumbnail').children.length }; })()`, 'my story: none state');

  // AC1: two text stories posted through New story by real input.
  const postStory = async (body, swatch, name) => {
    await clickAt('#stories-compose', `New story (${name})`);
    await until("document.getElementById('story-compose').dataset.state === 'open' && document.activeElement === document.getElementById('story-text')", `my story: New story open (${name})`);
    await wc.insertText(body);
    await until(`document.getElementById('story-text').value === ${JSON.stringify(body)}`, `my story: typed (${name})`);
    if (swatch) {
      await clickAt(`#story-backgrounds [aria-label="${swatch}"]`, `${swatch} swatch`);
      await until(`document.getElementById('story-canvas').dataset.background === ${JSON.stringify(swatch.toLowerCase())}`, `my story: ${swatch} selected`);
    }
    await clickAt('#story-post', `Post (${name})`);
    await until("document.getElementById('story-compose').hidden", `my story: posted and closed (${name})`);
  };
  await postStory('First story', null, 'first');
  await until("document.getElementById('stories-mine').dataset.ownStory === 'active' && document.querySelector('#story-own-thumbnail .story-own-tile')?.textContent === 'First story'", 'my story: active after the first post');
  await postStory('Second story', 'Plum', 'second');
  await until("document.querySelector('#story-own-thumbnail .story-own-tile')?.textContent === 'Second story'", 'my story: the preview moved to the most recent story');
  const active = await run(`(() => { const L = window.__layout, q = (s) => document.querySelector(s), cs = (el) => getComputedStyle(el);
    const ring = q('#stories-mine .story-ring-mine'), tile = q('#story-own-thumbnail .story-own-tile');
    return { state: q('#stories-mine').dataset.ownStory, ring: { width: cs(ring).borderTopWidth, style: cs(ring).borderTopStyle, color: cs(ring).borderTopColor },
      plus: L.box(q('#stories-mine .story-own-add')), tile: { text: tile.textContent, background: tile.dataset.background, bg: cs(tile).backgroundColor, weight: cs(tile).fontWeight, size: cs(tile).fontSize, leading: cs(tile).lineHeight },
      sub: q('#stories-mine .stories-mine-sub').textContent }; })()`, 'my story: active state');

  // AC3: the profile image opens the viewer on the first posted story; Next walks forward; Close returns focus to the row.
  const stage = "document.querySelector('#story-own-stage .story-own-tile')?.textContent";
  const hitAvatar = await clickAt('#stories-mine .story-avatar', 'My story image');
  await until(`document.getElementById('story-own-viewer').open && ${stage} === 'First story'`, 'my story: viewer opened on the first story');
  const first = await run(`({ text: ${stage}, previous: document.getElementById('story-own-previous').disabled, compose: !document.getElementById('story-compose').hidden,
    weight: getComputedStyle(document.querySelector('#story-own-stage .story-own-tile')).fontWeight })`, 'my story: first story');
  await clickAt('#story-own-next', 'Next');
  await until(`${stage} === 'Second story'`, 'my story: Next showed the second story');
  const second = await run(`({ text: ${stage}, next: document.getElementById('story-own-next').disabled })`, 'my story: second story');
  await clickAt('#story-own-close', 'Close');
  await until("!document.getElementById('story-own-viewer').open && document.activeElement === document.getElementById('stories-mine')", 'my story: viewer closed, focus on the row');
  const viewer = { hitAvatar, stageWeight: first.weight, first: first.text, previousDisabled: first.previous, second: second.text, nextDisabled: second.next, composeOpened: first.compose, closedFocus: true };

  // AC4: anywhere else on the row opens New story, never the viewer.
  const hitName = await clickAt('#stories-mine .story-name', 'My story name');
  await until("document.getElementById('story-compose').dataset.state === 'open'", 'my story: New story opened from the row');
  const opened = await run("({ compose: !document.getElementById('story-compose').hidden, viewer: document.getElementById('story-own-viewer').open })", 'my story: outside click');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await until("document.getElementById('story-compose').hidden && document.activeElement === document.getElementById('stories-mine')", 'my story: New story closed by a real Escape, focus on the row');
  const outside = { hitAvatar: hitName, composeOpen: opened.compose, viewerOpen: opened.viewer, closedFocus: true };

  const posts = await run('window.__myStory.posts', 'my story: posts');
  await run('delete window.msgr; delete window.__myStory; true', 'my story: the controlled bridge removed');
  await until("document.getElementById('stories-mine').dataset.ownStory === 'none' && document.getElementById('story-own-thumbnail').children.length === 0", 'my story: the row back to none without the bridge');
  const m = { colors, posts, none, active, viewer, outside, cleared: true };
  report.measurements.myStory = m;
  myStoryVerdict(m).forEach((pass, i) => check(myStoryChecks[i], pass, m));
}
