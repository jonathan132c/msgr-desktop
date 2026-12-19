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
    const groups = [{ ref: 'group-' + 'b'.repeat(32), name: 'Tenants Union', meta: 'Group story · 23 members' }];
    const row = (rows) => ({ index }) => { const r = rows[index]; return { schemaVersion: 1, found: r !== undefined, ref: r ? r.ref : '', name: r ? r.name : '', ...(rows === people ? {} : { meta: r ? r.meta : '' }) }; };
    const answers = { 'stories.customLists': () => ({ schemaVersion: 1, count: lists.length, revision: 1 }), 'stories.customList': row(lists),
      'stories.groupAudiences': () => ({ schemaVersion: 1, count: groups.length, revision: 1 }), 'stories.groupAudience': row(groups),
      'stories.listCandidates': () => ({ schemaVersion: 1, count: people.length }), 'stories.listCandidate': row(people) };
    window.msgr = Object.freeze({ invoke: async (channel, payload) => { if (!Object.hasOwn(answers, channel)) throw new Error('capability refused'); return answers[channel](payload); } });
    return true; })()`, 'story lists: controlled bridge');
  await clickAt('#stories-compose', 'New story (lists)');
  await until("document.getElementById('story-compose').dataset.state === 'open' && document.querySelectorAll('#story-audience-lists .story-audience-row').length === 2", 'story lists: the list row and (MSGR-23.10) the group row rendered by the production script');
  const resolver = `const probe = document.createElement('span'); document.body.append(probe);
    const color = (v) => { probe.style.color = 'var(' + v + ')'; return getComputedStyle(probe).color; };
    const image = (v) => { probe.style.backgroundImage = 'var(' + v + ')'; return getComputedStyle(probe).backgroundImage; };`;
  const before = await run(`(() => { const L = window.__layout, q = (s) => document.querySelector(s), cs = (el) => getComputedStyle(el); ${resolver}
    const row = q('#story-audience-lists .story-audience-row'), title = row.querySelector('.story-audience-name'), sub = row.querySelector('.story-audience-sub'), radio = row.querySelector('.story-radio'), neu = q('#story-audience-new');
    const g = q('#story-audience-lists .story-audience-row[data-audience^="group-"]'), gTitle = g.querySelector('.story-audience-name'), gSub = g.querySelector('.story-audience-sub'), gRadio = g.querySelector('.story-radio');
    const out = { colors: { line: color('--color-line'), muted: color('--color-muted'), accent: color('--color-accent'), lineStrong: color('--color-line-strong'), fade: image('--color-accent-fade') },
      rowCount: document.querySelectorAll('#story-audience-lists .story-audience-row:not([data-audience^="group-"])').length,
      groupCount: document.querySelectorAll('#story-audience-lists .story-audience-row[data-audience^="group-"]').length,
      groupRow: { box: L.box(g), line: cs(g).borderTopWidth, lineStyle: cs(g).borderTopStyle, lineColor: cs(g).borderTopColor, title: { size: cs(gTitle).fontSize, weight: cs(gTitle).fontWeight },
        sub: { size: cs(gSub).fontSize, color: cs(gSub).color }, radio: { w: Math.round(gRadio.getBoundingClientRect().width), h: Math.round(gRadio.getBoundingClientRect().height), border: cs(gRadio).borderTopWidth },
        name: gTitle.textContent, meta: gSub.textContent, checked: g.getAttribute('aria-checked'), dotImage: cs(g.querySelector('.story-radio-dot')).backgroundImage,
        afterList: row.nextElementSibling === g, top: Math.round(g.getBoundingClientRect().top) > Math.round(row.getBoundingClientRect().top) },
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
  // MSGR-23.10-DESKTOP: a real click on the group row selects it, the same selected look as a list row.
  await clickAt('#story-audience-lists .story-audience-row[data-audience^="group-"]', 'Tenants Union row');
  await until("document.querySelector('#story-audience-lists .story-audience-row[data-audience^=\"group-\"]').getAttribute('aria-checked') === 'true'", 'story groups: the row selected by a real click');
  const groupSelected = await run(`(() => { const cs = (el) => getComputedStyle(el), row = document.querySelector('#story-audience-lists .story-audience-row[data-audience^="group-"]');
    return { checked: row.getAttribute('aria-checked'), mine: document.getElementById('story-audience-mine').getAttribute('aria-checked'),
      listChecked: document.querySelector('#story-audience-lists .story-audience-row:not([data-audience^="group-"])').getAttribute('aria-checked'),
      radioBorder: cs(row.querySelector('.story-radio')).borderTopColor, dotImage: cs(row.querySelector('.story-radio-dot')).backgroundImage }; })()`, 'story groups: selected row');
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
  const m = { ...before, selected, groupSelected, dialog, dialogOpened: true, listClosedByEscape: true, focusOnNew: true };
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await until("document.getElementById('story-compose').hidden && document.activeElement === document.getElementById('stories-compose')", 'story lists: New story closed by a second real Escape');
  m.storyClosedByEscape = true;
  await run('delete window.msgr; true', 'story lists: the controlled bridge removed');
  report.measurements.storyLists = m;
  storyListsVerdict(m).forEach((pass, i) => check(storyListsChecks[i], pass, m));
  storyGroupsVerdict(m).forEach((pass, i) => check(storyGroupsChecks[i], pass, m));
}

// MSGR-23.21-DESKTOP: the header's Text / Photo / Video segmented control MEASURED (StoryCompose.dc.html lines 24-27) by REAL input: New story is
// opened by a click, the tablist's computed values are read (3 px padding, 14 px radius, 14 px / 600 type, the surface background; the selected
// tab on the raised surface with an 11 px radius and 8px 16px padding, the others muted), a real click on Photo moves the raised background
// to the Photo tab and off Text, the media pane takes the canvas box (on the surface, a Choose button), and a real Escape with nothing picked
// closes the dialog. The layout window has no preload, so no pick is asked here (the pick's behaviour is test/story-media-compose-ui.test.mjs).
// There is no artboard for the Photo / Video canvas (named gap): only the tablist's values are measured against the design.
export const storyTabsChecks = Object.freeze([
  'MSGR-23.21: the Text / Photo / Video tablist is a 3 px-padded, 14 px-radius, 14 px 600 segmented control on the surface; Text is selected on the raised surface with an 11 px radius and 8px 16px padding, the others muted',
  'MSGR-23.21: a real click on Photo moves the raised background to the Photo tab and off Text, hides the text pane, shows the Choose pane in the canvas on the surface, and a real Escape with nothing picked closes the dialog',
]);

/** The two checks' verdicts over the retained measurement (the probe and test/workspace-layout.test.mjs both use it). */
export function storyTabsVerdict(m) {
  const c = m.colors, list = m.tablist, [text, photo, video] = m.tabs, after = m.afterPhoto, [aText, aPhoto] = after.tabs;
  const near = (a, b, tol = 1) => typeof a === 'number' && Math.abs(a - b) <= tol;
  const control = list.radius === '14px' && list.padding === '3px' && list.size === '14px' && list.weight === '600' && list.bg === c.surface
    && m.tabs.length === 3 && m.tabs.map((t) => t.text).join('|') === 'Text|Photo|Video' && m.tabs.every((t) => t.padding === '8px 16px' && t.radius === '11px')
    && text.selected === 'true' && text.bg === c.raised && text.color === c.text && [photo, video].every((t) => t.selected === 'false' && t.bg === 'rgba(0, 0, 0, 0)' && t.color === c.muted)
    && near(list.box.h, text.box.h + 6) && list.box.w > 0 && m.cancel.w === 44 && m.cancel.h === 44 && near(m.spacer.w, 44);
  const moved = after.mode === 'photo' && aPhoto.selected === 'true' && aPhoto.bg === c.raised && aPhoto.color === c.text && aText.selected === 'false' && aText.bg === 'rgba(0, 0, 0, 0)'
    && aText.color === c.muted && near(aPhoto.box.x, photo.box.x) && after.textPaneShown === false && after.mediaPaneShown === true && after.chooseText === 'Choose photo'
    && after.chooseBox.w > 0 && after.chooseBox.h >= 40 && after.canvasBg === c.surface && after.canvas.h === 440 && after.captionShown === false && after.postDisabled === true
    && m.closedByEscape === true && m.focusOnNew === true;
  return [control, moved];
}

export async function probeStoryTabs({ app, win, run, until, check, report }) {
  const wc = win.webContents;
  if (process.platform === 'darwin') app?.focus?.({ steal: true });
  win.show(); win.focus(); wc.focus();
  await until('document.hasFocus()', 'story tabs: window focused');
  const clickAt = async (selector, name) => {
    const p = await run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`, `${name}: target`);
    wc.sendInputEvent({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 }); wc.sendInputEvent({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 });
  };
  await clickAt('#stories-compose', 'New story (tabs)');
  await until("document.getElementById('story-compose').dataset.state === 'open'", 'story tabs: New story opened by a real click');
  const resolver = `const probe = document.createElement('span'); document.body.append(probe);
    const resolve = (property, v) => { probe.style[property] = 'var(' + v + ')'; return getComputedStyle(probe)[property]; };`;
  const read = `const L = window.__layout, q = (s) => document.querySelector(s), cs = (el) => getComputedStyle(el);
    const tab = (el) => ({ text: el.textContent, selected: el.getAttribute('aria-selected'), box: L.box(el), radius: cs(el).borderTopLeftRadius, padding: cs(el).paddingTop + ' ' + cs(el).paddingRight, bg: cs(el).backgroundColor, color: cs(el).color });`;
  const first = await run(`(() => { ${read} ${resolver}
    const list = q('#story-tabs'), out = { colors: { surface: resolve('backgroundColor', '--color-surface'), raised: resolve('backgroundColor', '--color-raised'), muted: resolve('color', '--color-muted'), text: resolve('color', '--color-text') },
      tablist: { box: L.box(list), radius: cs(list).borderTopLeftRadius, padding: cs(list).paddingTop, size: cs(list).fontSize, weight: cs(list).fontWeight, bg: cs(list).backgroundColor },
      tabs: [...list.querySelectorAll('[role=tab]')].map(tab), cancel: L.box(q('#story-compose-cancel')), spacer: L.box(q('.story-compose-spacer')) };
    probe.remove(); return out; })()`, 'story tabs: the segmented control');
  await clickAt('#story-tab-photo', 'Photo tab');
  await until("document.getElementById('story-compose').dataset.mode === 'photo'", 'story tabs: Photo selected by a real click');
  const afterPhoto = await run(`(() => { ${read}
    return { mode: q('#story-compose').dataset.mode, tabs: [...q('#story-tabs').querySelectorAll('[role=tab]')].map(tab), textPaneShown: !q('#story-text-pane').hidden, mediaPaneShown: !q('#story-media-pane').hidden,
      chooseText: q('#story-media-choose').textContent, chooseBox: L.box(q('#story-media-choose')), canvasBg: cs(q('#story-canvas')).backgroundColor, canvas: L.box(q('#story-canvas')),
      captionShown: !q('#story-media-caption').hidden, postDisabled: q('#story-post').disabled }; })()`, 'story tabs: after a real click on Photo');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await until("document.getElementById('story-compose').hidden && document.activeElement === document.getElementById('stories-compose')", 'story tabs: closed by a real Escape with nothing picked, focus on New story');
  const m = { ...first, afterPhoto, closedByEscape: true, focusOnNew: true };
  report.measurements.storyTabs = m;
  storyTabsVerdict(m).forEach((pass, i) => check(storyTabsChecks[i], pass, m));
}

// MSGR-23.10-DESKTOP: the group row ("Tenants Union" / "Group story · 23 members", the artboard's third Send to row) MEASURED in the same
// controlled-bridge window: the production script renders it from the two group channels, after the list row, with the Send to row's values.
export const storyGroupsChecks = Object.freeze([
  'MSGR-23.10: the Tenants Union row follows the custom list, is at least 48 px with a 1 px solid line top border, a 15 px 600 title, a 12 px muted sub and a 20 px radio with a 2 px border; a real click selects it (accent border, accent-fade dot) and deselects the others',
]);

/** The group row's verdict over the retained measurement (the probe and test/workspace-layout.test.mjs both use it). */
export function storyGroupsVerdict(m) {
  const c = m.colors, g = m.groupRow, sel = m.groupSelected;
  return [m.groupCount === 1 && m.rowCount === 1 && g.afterList === true && g.top === true && g.box.h >= 48 && g.line === '1px' && g.lineStyle === 'solid' && g.lineColor === c.line
    && g.title.size === '15px' && g.title.weight === '600' && g.sub.size === '12px' && g.sub.color === c.muted && g.radio.w === 20 && g.radio.h === 20 && g.radio.border === '2px'
    && g.name === 'Tenants Union' && g.meta === 'Group story · 23 members' && g.checked === 'false' && g.dotImage === 'none'
    && sel.checked === 'true' && sel.mine === 'false' && sel.listChecked === 'false' && sel.radioBorder === c.accent && sel.dotImage === c.fade];
}
