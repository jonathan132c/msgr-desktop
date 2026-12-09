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

// MSGR-23.22-DESKTOP: the custom-list row and the New custom list dialog MEASURED, in the same bridge-less layout window. The production
// story-compose.js reads window.msgr at each call, so a CONTROLLED frozen bridge (the toasts.mjs precedent) answering only the five list
// channels with fixed data feeds the production script, which renders the rows: one list "Close friends" / "Custom list · 2 people" and two
// candidates. Real input only (sendInputEvent clicks, webContents.insertText, a real Escape): New story, the Close friends row, New custom
// list, a typed name and one candidate. Measured: the row (>= 48 px, 1 px solid var(--color-line) top border, 15 px / 600 title, 12 px
// var(--color-muted) sub, 20 px radio with a 2 px border) unselected and after the click (accent border, the accent-fade dot), the New
// custom list row, and the dialog (56 px rows at a 14 px radius, a 22 px / 7 px / 2 px check box, checked = accent border + accent fade, the
// 44 px name field). Escape closes the dialog (focus on New custom list), a second one New story; the bridge is then removed again.
// There is no artboard for the row or the dialog (named gap): the values are the Send to row's and DesktopAddMembers.dc.html's.
export const storyListsChecks = Object.freeze([
  'MSGR-23.22: the Close friends row is at least 48 px with a 1 px solid line top border, a 15 px 600 title, a 12 px muted sub and a 20 px radio with a 2 px border; a real click selects it (accent border, accent-fade dot); New custom list is at least 48 px with the same 1 px line',
  'MSGR-23.22: the New custom list dialog lists 56 px rows at a 14 px radius, each with a 22 px check box (7 px radius, 2 px border); a real click checks one (accent border and accent fade); the name field is 44 px; Save is enabled by a typed name and a checked row',
  'MSGR-23.22: a real Escape closes the New custom list dialog with focus back on New custom list, and a second real Escape closes New story',
]);

/** The three checks' verdicts over the retained measurement (the probe and test/workspace-layout.test.mjs both use it). */
export function storyListsVerdict(m) {
  const c = m.colors, row = m.row, sel = m.selected;
  const listRow = row.box.h >= 48 && row.line === '1px' && row.lineStyle === 'solid' && row.lineColor === c.line && row.title.size === '15px' && row.title.weight === '600'
    && row.sub.size === '12px' && row.sub.color === c.muted && row.radio.w === 20 && row.radio.h === 20 && row.radio.border === '2px'
    && row.name === 'Close friends' && row.meta === 'Custom list · 2 people' && row.checked === 'false' && row.dotImage === 'none' && m.rowCount === 1
    && sel.checked === 'true' && sel.mine === 'false' && sel.radioBorder === c.accent && sel.dotImage === c.fade
    && m.newRow.box.h >= 48 && m.newRow.line === '1px' && m.newRow.lineStyle === 'solid' && m.newRow.lineColor === c.line && m.newRow.text === 'New custom list';
  const d = m.dialog, [on, off] = d.rows;
  const dialog = m.dialogOpened === true && d.rows.length === 2 && d.rows.every((r) => r.box.h === 56 && r.radius === '14px' && r.check.w === 22 && r.check.h === 22
      && r.check.radius === '7px' && r.check.border === '2px') && on.checked === 'true' && on.check.borderColor === c.accent && on.check.image === c.fade
    && off.checked === 'false' && off.check.borderColor === c.lineStrong && off.check.image === 'none' && d.names.join('|') === 'Alice Liddell|Erin Vale'
    && d.field.h === 44 && d.typed === 'Weekend crew' && d.saveEnabled === true && d.listMax === '440px';
  const closes = m.listClosedByEscape === true && m.focusOnNew === true && m.storyClosedByEscape === true;
  return [listRow, dialog, closes];
}

export async function probeStoryLists({ app, win, run, until, check, report }) {
  const wc = win.webContents;
  if (process.platform === 'darwin') app?.focus?.({ steal: true });
  win.show(); win.focus(); wc.focus();
  await until('document.hasFocus()', 'story lists: window focused');
  // The panel scrolls inside the viewport: bring the target into view first, then read where a real click must land.
  const clickAt = async (selector, name) => {
    const p = await run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`, `${name}: target`);
    wc.sendInputEvent({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 }); wc.sendInputEvent({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 });
  };
  await run(`(() => {
    const lists = [{ ref: 'a'.repeat(32), name: 'Close friends', meta: 'Custom list · 2 people' }];
    const people = [{ ref: '1'.repeat(32), name: 'Alice Liddell' }, { ref: '2'.repeat(32), name: 'Erin Vale' }];
    const row = (rows) => ({ index }) => { const r = rows[index]; return { schemaVersion: 1, found: r !== undefined, ref: r ? r.ref : '', name: r ? r.name : '', ...(rows === lists ? { meta: r ? r.meta : '' } : {}) }; };
    const answers = { 'stories.customLists': () => ({ schemaVersion: 1, count: lists.length, revision: 1 }), 'stories.customList': row(lists),
      'stories.listCandidates': () => ({ schemaVersion: 1, count: people.length }), 'stories.listCandidate': row(people) };
    window.msgr = Object.freeze({ invoke: async (channel, payload) => { if (!Object.hasOwn(answers, channel)) throw new Error('capability refused'); return answers[channel](payload); } });
    return true; })()`, 'story lists: controlled bridge');
  await clickAt('#stories-compose', 'New story (lists)');
  await until("document.getElementById('story-compose').dataset.state === 'open' && document.querySelectorAll('#story-audience-lists .story-audience-row').length === 1", 'story lists: the row rendered by the production script');
  const resolver = `const probe = document.createElement('span'); document.body.append(probe);
    const color = (v) => { probe.style.color = 'var(' + v + ')'; return getComputedStyle(probe).color; };
    const image = (v) => { probe.style.backgroundImage = 'var(' + v + ')'; return getComputedStyle(probe).backgroundImage; };`;
  const before = await run(`(() => { const L = window.__layout, q = (s) => document.querySelector(s), cs = (el) => getComputedStyle(el); ${resolver}
    const row = q('#story-audience-lists .story-audience-row'), title = row.querySelector('.story-audience-name'), sub = row.querySelector('.story-audience-sub'), radio = row.querySelector('.story-radio'), neu = q('#story-audience-new');
    const out = { colors: { line: color('--color-line'), muted: color('--color-muted'), accent: color('--color-accent'), lineStrong: color('--color-line-strong'), fade: image('--color-accent-fade') },
      rowCount: document.querySelectorAll('.story-audience-row').length - 1,
      row: { box: L.box(row), line: cs(row).borderTopWidth, lineStyle: cs(row).borderTopStyle, lineColor: cs(row).borderTopColor, title: { size: cs(title).fontSize, weight: cs(title).fontWeight },
        sub: { size: cs(sub).fontSize, color: cs(sub).color }, radio: { w: Math.round(radio.getBoundingClientRect().width), h: Math.round(radio.getBoundingClientRect().height), border: cs(radio).borderTopWidth },
        name: title.textContent, meta: sub.textContent, checked: row.getAttribute('aria-checked'), dotImage: cs(row.querySelector('.story-radio-dot')).backgroundImage },
      newRow: { box: L.box(neu), line: cs(neu).borderTopWidth, lineStyle: cs(neu).borderTopStyle, lineColor: cs(neu).borderTopColor, text: neu.textContent } };
    probe.remove(); return out; })()`, 'story lists: row geometry');
  await clickAt('#story-audience-lists .story-audience-row', 'Close friends row');
  await until("document.querySelector('#story-audience-lists .story-audience-row').getAttribute('aria-checked') === 'true'", 'story lists: the row selected by a real click');
  const selected = await run(`(() => { const cs = (el) => getComputedStyle(el), row = document.querySelector('#story-audience-lists .story-audience-row');
    return { checked: row.getAttribute('aria-checked'), mine: document.getElementById('story-audience-mine').getAttribute('aria-checked'),
      radioBorder: cs(row.querySelector('.story-radio')).borderTopColor, dotImage: cs(row.querySelector('.story-radio-dot')).backgroundImage }; })()`, 'story lists: selected row');
  await clickAt('#story-audience-new', 'New custom list');
  await until("document.getElementById('story-list-new').dataset.state === 'open' && document.querySelectorAll('#story-list-people [role=checkbox]').length === 2", 'story lists: the dialog opened by a real click with its candidates');
  await wc.insertText('Weekend crew');
  await until("document.getElementById('story-list-name').value === 'Weekend crew'", 'story lists: the name typed by real input');
  await clickAt('#story-list-people [role=checkbox]', 'first candidate');
  await until("document.querySelector('#story-list-people [role=checkbox]').getAttribute('aria-checked') === 'true'", 'story lists: a candidate checked by a real click');
  const dialog = await run(`(() => { const L = window.__layout, cs = (el) => getComputedStyle(el), people = document.getElementById('story-list-people');
    const rows =[...people.querySelectorAll('[role=checkbox]')].map((r) => { const box = r.querySelector('.story-check'), b = L.box(box);
      return { box: L.box(r), radius: cs(r).borderTopLeftRadius, checked: r.getAttribute('aria-checked'), check: { w: b.w, h: b.h, radius: cs(box).borderTopLeftRadius, border: cs(box).borderTopWidth, borderColor: cs(box).borderTopColor, image: cs(box).backgroundImage } }; });
    return { rows, names: [...people.querySelectorAll('.story-candidate-name')].map((n) => n.textContent), field: L.box(document.getElementById('story-list-name')), typed: document.getElementById('story-list-name').value,
      saveEnabled: !document.getElementById('story-list-save').disabled, listMax: cs(people).maxHeight }; })()`, 'story lists: dialog geometry');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await until("document.getElementById('story-list-new').hidden && document.activeElement === document.getElementById('story-audience-new')", 'story lists: the dialog closed by a real Escape, focus on New custom list');
  const m = { ...before, selected, dialog, dialogOpened: true, listClosedByEscape: true, focusOnNew: true };
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await until("document.getElementById('story-compose').hidden && document.activeElement === document.getElementById('stories-compose')", 'story lists: New story closed by a second real Escape');
  m.storyClosedByEscape = true;
  await run('delete window.msgr; true', 'story lists: the controlled bridge removed');
  report.measurements.storyLists = m;
  storyListsVerdict(m).forEach((pass, i) => check(storyListsChecks[i], pass, m));
}

// MSGR-23.21-DESKTOP: the Text / Photo / Video tabs and the Photo / Video slot MEASURED, in the same bridge-less layout window with a CONTROLLED
// frozen bridge answering only stories.pickMedia (a picked photo or video, no pixels) and stories.discardMedia, so the production
// story-compose.js renders the slot. Real input only (sendInputEvent clicks, webContents.insertText typing, real Escapes). The tablist is
// measured in BOTH themes (the data-theme attribute the avatar-tint probe also flips), each after a real click on Photo: the artboard's
// role=tablist on var(--color-surface) (14 px radius, 3 px padding) centred in the 48 px head between the 44 px Cancel and the 44 px
// spacer, each tab 8 px 16 px at 14 px / 600 with an 11 px radius, the SELECTED tab's background the resolved --color-raised (dark
// rgb(31, 38, 42), light rgb(233, 236, 230)) and the others transparent in --color-muted. Then the Photo slot (inside the 440 px canvas on
// the media background, the 44 px caption field 16 px below it, the text-only tools gone, Send to and Post still shown), 201 characters
// typed into the real caption field (200 kept), Post's disabled opacity (0.5) before a real pick and 1 after, and the discard confirm.
// The artboard has no Photo / Video content, Choose button, caption or media note (named gaps): their values are the canvas's and the link field's.
export const storyMediaChecks = Object.freeze([
  'MSGR-23.21: in dark and light themes a real click on Photo makes it the selected tab on the resolved --color-raised (11 px radius, 8 px 16 px padding, 14 px 600) and the others transparent in --color-muted; the tablist is on --color-surface (14 px radius, 3 px padding) centred in the 48 px head between the 44 px Cancel and a 44 px spacer',
  'MSGR-23.21: the Photo tab shows #story-media inside the 440 px canvas on --color-surface, a 44 px caption field 16 px below it, no text area, Font style, Add link or swatches, and Send to and Post still shown',
  'MSGR-23.21: 201 characters typed into the real caption field leave 200; Post is 0.5 opaque while nothing is picked and 1 after a real pick; a real Escape with media asks "Discard this story?" and Discard closes with focus back on New story',
]);
const mediaTheme = Object.freeze({ dark: 'rgb(31, 38, 42)', light: 'rgb(233, 236, 230)' });

/** The three checks' verdicts over the retained measurement (the probe and test/workspace-layout.test.mjs both use it). */
export function storyMediaVerdict(m) {
  const near = (a, b, tol = 1) => typeof a === 'number' && Math.abs(a - b) <= tol;
  const themeOk = (name) => {
    const t = m.themes?.[name];
    if (!t) return false;
    const [text, photo, vid] = t.tabs, idle = [text, vid];
    return t.colors.raised === mediaTheme[name] && t.colors.surface !== t.colors.raised && t.head.h === 48 && near(t.tablist.box.y + t.tablist.box.h / 2, t.head.y + t.head.h / 2)
      && t.close.w === 44 && t.close.h === 44 && t.spacer.w === 44 && t.tablist.bg === t.colors.surface && t.tablist.radius === '14px' && t.tablist.padding === '3px'
      && t.tabs.map((x) => x.text).join('|') === 'Text|Photo|Video' && t.tabs.every((x) => x.radius === '11px' && x.padding === '8px 16px' && x.size === '14px' && x.weight === '600')
      && photo.selected === 'true' && photo.bg === t.colors.raised && idle.every((x) => x.selected === 'false' && x.bg === 'rgba(0, 0, 0, 0)' && x.color === t.colors.muted)
      && t.kind === 'photo';
  };
  const tabs = themeOk('dark') && themeOk('light');
  const s = m.slot, inside = s.media.x >= s.canvas.x && s.media.right <= s.canvas.right && s.media.y >= s.canvas.y && s.media.bottom <= s.canvas.bottom;
  const slot = s.canvas.h === 440 && inside && s.canvasBg === s.surface && s.caption.h === 44 && s.caption.y - s.canvas.bottom === 16 && s.caption.w === s.panel.w - 32
    && s.pick.h >= 44 && s.hidden.every((d) => d === 'none') && s.hidden.length === 3 && s.sendTo !== 'none' && s.post !== 'none' && s.captionHidden === false && s.mediaHidden === false;
  const rest = m.maxChars === 200 && m.opacityEmpty === '0.5' && m.opacityPicked === '1' && m.picked === true && m.discardShown === true && m.discardTitle === 'Discard this story?'
    && m.discardButtons.join('|') === 'Keep editing|Discard' && m.closed === true && m.discardCalls === 1;
  return [tabs, slot, rest];
}

export async function probeStoryMedia({ app, win, run, until, check, report }) {
  const wc = win.webContents;
  if (process.platform === 'darwin') app?.focus?.({ steal: true });
  win.show(); win.focus(); wc.focus();
  await until('document.hasFocus()', 'story media: window focused');
  const clickAt = async (selector, name) => {
    const p = await run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`, `${name}: target`);
    wc.sendInputEvent({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 }); wc.sendInputEvent({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 });
  };
  const key = (keyCode) => { wc.sendInputEvent({ type: 'keyDown', keyCode }); wc.sendInputEvent({ type: 'keyUp', keyCode }); };
  await run(`(() => { window.__mediaCalls = []; window.__mediaTheme = document.documentElement.getAttribute('data-theme');
    window.msgr = Object.freeze({ invoke: async (channel, payload) => { window.__mediaCalls.push([channel, payload]);
      if (channel === 'stories.pickMedia') return { schemaVersion: 1, state: 'picked', kind: payload.kind, ref: 'b'.repeat(32), note: '', width: 0, height: 0, rgba: '', seconds: payload.kind === 'video' ? 12 : 0 };
      if (channel === 'stories.discardMedia') return { schemaVersion: 1, done: true };
      throw new Error('capability refused'); } });
    return true; })()`, 'story media: controlled bridge');
  await clickAt('#stories-compose', 'New story (media)');
  await until("document.getElementById('story-compose').dataset.state === 'open'", 'story media: New story opened by a real click');
  const resolver = `const probe = document.createElement('span'); document.body.append(probe);
    const color = (v) => { probe.style.color = 'var(' + v + ')'; return getComputedStyle(probe).color; };`;
  const themes = {};
  for (const name of ['dark', 'light']) {
    await run(`document.documentElement.dataset.theme = '${name}'; true`, `story media: ${name} theme`);
    await clickAt('#story-kind-text', `Text tab (${name})`);
    await until("document.getElementById('story-compose').dataset.kind === 'text'", `story media: Text selected (${name})`);
    await clickAt('#story-kind-photo', `Photo tab (${name})`);
    await until("document.getElementById('story-compose').dataset.kind === 'photo'", `story media: Photo selected by a real click (${name})`);
    themes[name] = await run(`(() => { const L = window.__layout, q = (s) => document.querySelector(s), cs = (el) => getComputedStyle(el); ${resolver}
      const list = q('#story-kinds'), out = { colors: { raised: color('--color-raised'), surface: color('--color-surface'), muted: color('--color-muted') }, head: L.box(q('.story-compose-head')),
        close: L.box(q('#story-compose-cancel')), spacer: L.box(q('.story-compose-spacer')), kind: document.getElementById('story-compose').dataset.kind,
        tablist: { box: L.box(list), bg: cs(list).backgroundColor, radius: cs(list).borderTopLeftRadius, padding: cs(list).paddingTop },
        tabs: [...list.querySelectorAll('[role=tab]')].map((t) => ({ text: t.textContent, selected: t.getAttribute('aria-selected'), bg: cs(t).backgroundColor, color: cs(t).color,
          radius: cs(t).borderTopLeftRadius, padding: cs(t).padding, size: cs(t).fontSize, weight: cs(t).fontWeight })) };
      probe.remove(); return out; })()`, `story media: tabs (${name})`);
  }
  await run("document.documentElement.dataset.theme = 'dark'; true", 'story media: dark theme again');
  const slot = await run(`(() => { const L = window.__layout, q = (s) => document.querySelector(s), cs = (el) => getComputedStyle(el); ${resolver}
    const out = { canvas: L.box(q('#story-canvas')), media: L.box(q('#story-media')), canvasBg: cs(q('#story-canvas')).backgroundColor, surface: color('--color-surface'), caption: L.box(q('#story-caption')),
      panel: L.box(q('.story-compose-panel')), pick: L.box(q('#story-media-pick')), hidden: ['#story-text', '.story-tools', '.story-backgrounds'].map((s) => cs(q(s)).display),
      sendTo: cs(q('#story-audience')).display, post: cs(q('#story-post')).display, captionHidden: q('#story-caption').hidden, mediaHidden: q('#story-media').hidden };
    probe.remove(); return out; })()`, 'story media: the Photo slot');
  const opacityEmpty = await run("getComputedStyle(document.getElementById('story-post')).opacity", 'story media: Post while nothing is picked');
  await clickAt('#story-caption', 'caption field');
  await until("document.activeElement === document.getElementById('story-caption')", 'story media: focus in the caption by a real click');
  await wc.insertText('y'.repeat(201));
  await until("document.getElementById('story-caption').value.length > 0", 'story media: the caption typed by real input');
  const maxChars = await run("document.getElementById('story-caption').value.length", 'story media: the caption length');
  await clickAt('#story-media-pick', 'Choose a photo');
  await until("document.getElementById('story-compose').dataset.media === 'photo'", 'story media: a photo held after a real pick');
  const opacityPicked = await run("getComputedStyle(document.getElementById('story-post')).opacity", 'story media: Post after a pick');
  key('Escape');
  await until("!document.getElementById('story-discard').hidden", 'story media: the discard confirm shown by a real Escape');
  const discard = await run(`(() => ({ title: document.getElementById('story-discard-title').textContent,
    buttons: [document.getElementById('story-discard-keep').textContent, document.getElementById('story-discard-confirm').textContent] }))()`, 'story media: the discard confirm');
  await clickAt('#story-discard-confirm', 'Discard');
  await until("document.getElementById('story-compose').hidden && document.activeElement === document.getElementById('stories-compose')", 'story media: Discard closed the dialog, focus on New story');
  const discardCalls = await run("window.__mediaCalls.filter(([c, p]) => c === 'stories.discardMedia' && p.ref === 'b'.repeat(32)).length", 'story media: the discard call');
  const m = { themes, slot, opacityEmpty, maxChars, opacityPicked, picked: true, discardShown: true, discardTitle: discard.title, discardButtons: discard.buttons, closed: true, discardCalls };
  await run(`delete window.msgr; delete window.__mediaCalls; if (window.__mediaTheme === null) document.documentElement.removeAttribute('data-theme'); else document.documentElement.dataset.theme = window.__mediaTheme; delete window.__mediaTheme; true`, 'story media: the controlled bridge removed, the theme restored');
  report.measurements.storyMedia = m;
  storyMediaVerdict(m).forEach((pass, i) => check(storyMediaChecks[i], pass, m));
}
