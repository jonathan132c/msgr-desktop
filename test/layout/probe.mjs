// Workspace layout probe (MSGR-13.1-DESKTOP): `npm run layout` runs `electron test/layout/probe.mjs`. It loads the
// PRODUCTION entrypoint (dist/renderer/index.html, with tokens.css, workspace.css and ui.js) in a window built from the
// PRODUCTION windowPreferences() (sandboxed, context-isolated, no Node; no preload, so no bridge and no capability),
// drives the real controls with element.click(), and MEASURES the result with getBoundingClientRect/getComputedStyle
// at 1280, 800 and 600 px content width, then (MSGR-13.8-DESKTOP) the multi-chat columns at 1600 and 1599 px. Controlled state: the window size, the linked signal (the Conversations region
// shown, which sync.js does once linked) and the design of record's sample chats/transcript (test/layout/evidence.mjs),
// written as DOM with textContent in the production classes, because listing and messages are later tickets. It writes
// the retained report test/layout/reports/<digest16>/<platform>-<arch>.json plus one screenshot per width, stamped with
// layoutDigest(). Every wait is bounded and named on the effect's own signal (a renderer condition re-checked each
// animation frame), never a fixed sleep. Exit 1 on any failure.
// MSGR-13.10-DESKTOP: then the transcript position before/after each relayout (test/layout/anchor.mjs).
import { app, BrowserWindow, nativeImage, nativeTheme, powerMonitor } from 'electron';
import { rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { windowPreferences } from '../../dist/main/security.js';
import { createCallWindows } from '../../dist/main/call-window.js';
import { callWindowEntrypoint, createElectronCallWindows } from '../../dist/main/call-window-electron.js';
import { probeWindowProtection } from './window-protection.mjs';
import { probeCallWindow } from './call-window.mjs';
import { probeAccentFade } from './accent-fade.mjs';
import { probeAnchors } from './anchor.mjs';
import { probeCallCard, probeCallPlace } from './call-place.mjs';
import { probeCallVideo } from './call-video.mjs';
import { probeLinkWidth } from './link-width.mjs';
import { probeMyStory } from './my-story.mjs';
import { probeStoryCompose, probeStoryLists, probeStoryTabs } from './story-compose.mjs';
import { probePress } from './press.mjs';
import { probeNeutralFade } from './neutral-fade.mjs';
import { probeWarnFade } from './warn-fade.mjs';
import { probeToasts } from './toasts.mjs';
import { probeStoryViewer } from './stories-viewer.mjs';
import { probeTextSize } from './text-size.mjs';
import { probeShotsDot } from './shots-dot.mjs';
import { probeVerifiedBadge } from './verified-badge.mjs';
import { probeTimeGaps } from './time-gaps.mjs';
import { probeViewOnce } from './view-once.mjs';
import { probeAppLock } from './app-lock.mjs';
import { probeNotificationSettings } from './notification-settings.mjs';
import { probeChatMute } from './chat-mute.mjs';
import { probeBackground } from './background.mjs';
import { probeShortcuts } from './shortcuts.mjs';
import { probeA11y } from './a11y.mjs';
import { bindWorkspaceShortcuts } from '../../dist/main/shortcut-keys.js';
import { anchorImage, contentHeight, fixtureDetails, fixtureFolders, fixtureRows, fixtureTranscript, layoutDigest, longFolderName, railLabels, reportName, reportsDir, shotName,
  ticket, tolerance, widths } from './evidence.mjs';
import { makeDigestDir, writeEvidence } from '../evidence-dir.mjs';

const anchorImageUrl = new URL(`../../dist/renderer/${anchorImage.file}`, import.meta.url);
// This run's digest-keyed report directory (<digest16>/ of the layout digest); screenshots land in it as they are taken.
const evidenceDir = layoutDigest().then((digest) => makeDigestDir(reportsDir, digest));
// The fixture labels/screenshots start in dark mode; the live toggle below still
// proves both themes. Do not let the host OS choose this controlled input.
nativeTheme.themeSource = 'dark';

const report = { ticket, platform: process.platform, arch: process.arch, osVersion: process.getSystemVersion(), electron: process.versions.electron,
  sourceDigest: null, startedAt: new Date().toISOString(), result: 'fail', checks: [], measurements: {}, screenshots: [] };
const check = (name, pass, observed) => { report.checks.push({ name, pass: pass === true, observed }); };
const within = (promise, ms, name) => Promise.race([promise,
  new Promise((_resolve, reject) => setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), ms).unref())]);
const near = (value, want, tol) => typeof value === 'number' && Math.abs(value - want) <= tol;

// Renderer-side helpers, installed once: rect/visibility of a region and the accessible name of a control.
const helpers = `(() => {
  const q = (s) => document.querySelector(s);
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    const shown = cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom), shown }; };
  const regions = () => Object.fromEntries(['rail', 'list', 'conversation', 'details', 'conversation-header', 'pinned', 'transcript', 'composer']
    .map((n) => [n, box(q('[data-region="' + n + '"]'))]));
  const name = (el) => el ? (el.getAttribute('aria-label') || el.textContent.trim()) : null;
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const until = async (fn) => { while (!fn()) await frame(); await frame(); return true; };
  window.__layout = { q, box, regions, name, until };
})(); true`;

async function probe(win) {
  const wc = win.webContents;
  const run = (code, name) => within(wc.executeJavaScript(code), 10000, name);
  const until = (expr, name) => run(`window.__layout.until(() => (${expr}))`, name);
  const regions = (name) => run('window.__layout.regions()', name);
  const resize = async (w) => { win.setContentSize(w, contentHeight); await until(`innerWidth === ${w} && innerHeight === ${contentHeight}`, `content size ${w}x${contentHeight}`); };
  const click = (selector, name) => run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.click(); return true; })()`, name);
  const shot = async (w) => { const image = await within(wc.capturePage(), 10000, `screenshot ${w}`); const file = shotName(report.platform, report.arch, w);
    await writeEvidence(new URL(file, await evidenceDir), image.toPNG()); report.screenshots.push(file); };
  // MSGR-11.110: actual rectangles and hit testing in the hardened window; the modeled DOM does not prove geometry.
  const pinScan = async (width) => {
    const m = await run(`(() => { const L = window.__layout, row = L.q('#conversation-pinned'), button = L.q('#conversation-pinned-open');
      const glyph = button.querySelector('svg'), text = L.q('#conversation-pinned-text'), count = L.q('#conversation-pinned-count');
      const r = row.getBoundingClientRect(), b = button.getBoundingClientRect(), cs = getComputedStyle(button);
      const center = (el) => { const x = el.getBoundingClientRect(); return [x.left + x.width / 2, x.top + x.height / 2]; };
      const points = [['left padding', b.left + parseFloat(cs.paddingLeft) / 2, b.top + b.height / 2],
        ['glyph', ...center(glyph)], ['text', ...center(text)], ['count', ...center(count)],
        ['right padding', b.right - parseFloat(cs.paddingRight) / 2, b.top + b.height / 2]];
      const hits = points.map(([part, x, y]) => { const el = document.elementFromPoint(x, y);
        return { part, x, y, button: el?.closest('button')?.id ?? null }; });
      const live = L.q('#pin-live'), ls = getComputedStyle(live);
      return { row: L.box(row), button: L.box(button), glyph: L.box(glyph), text: L.box(text), count: L.box(count), hits,
        padding: [parseFloat(cs.paddingLeft), parseFloat(cs.paddingRight)],
        edges: { left: b.left - r.left, top: b.top - r.top, right: r.right - b.right, bottom: r.bottom - b.bottom },
        live: { position: ls.position, width: ls.width, height: ls.height, overflow: ls.overflow, clipPath: ls.clipPath,
          display: ls.display, visibility: ls.visibility, hidden: live.hidden, ariaHidden: live.getAttribute('aria-hidden'),
          role: live.getAttribute('role'), politeness: live.getAttribute('aria-live'), atomic: live.getAttribute('aria-atomic') } }; })()`, `pin surface at ${width}`);
    report.measurements[`pin-${width}`] = m;
    check(`${width}: MSGR-11.110 the whole pinned surface is a >=44 px button; glyph, text, count and both padded edges hit it`,
      m.row.shown && m.button.shown && m.button.h >= 44 && Object.values(m.edges).every((v) => Math.abs(v) <= 1)
      && m.glyph.shown && m.glyph.x >= m.button.x && m.glyph.right <= m.button.right
      && m.glyph.y >= m.button.y && m.glyph.bottom <= m.button.bottom && m.padding.every((v) => v > 0)
      && m.hits.every((h) => h.button === 'conversation-pinned-open'), m);
    if (width === 1280) check('MSGR-11.110 the always-present polite pin live region is visually clipped by the shared rule',
      m.live.position === 'absolute' && m.live.width === '1px' && m.live.height === '1px' && m.live.overflow === 'hidden' && m.live.clipPath === 'inset(50%)'
      && m.live.display !== 'none' && m.live.visibility === 'visible' && !m.live.hidden && m.live.ariaHidden === null
      && m.live.role === 'status' && m.live.politeness === 'polite' && m.live.atomic === 'true', m.live);
  };

  const entry = wc.getURL().split(new URL('../../', import.meta.url).href).join('file:///<repo>/');
  await run(helpers, 'install measurement helpers');
  const sandbox = await run("[typeof process, typeof require, typeof window.msgr].join(',')", 'sandbox scan');
  check('canary: production entrypoint loaded in the production-sandboxed window', /\/dist\/renderer\/index\.html$/.test(entry) && sandbox === 'undefined,undefined,undefined', { entry, sandbox });

  await resize(widths[0]);
  const before = { view: await run('document.body.dataset.view', 'view'), ...(await regions('regions before linking')) };
  check('before linking, the rail and the workspace are not rendered (link screen only)', before.view === 'link' && !before.rail.shown && !before.list.shown && !before.conversation.shown, before);
  await probeLinkWidth({ run, check, report });

  // MSGR-12.13-DESKTOP: the onboarding route (onboarding.js writes #onboarding[data-state] from onboarding.status; this
  // window has no bridge, so the probe writes the route as controlled state, the same way it writes the linked signal).
  await run("document.getElementById('onboarding').dataset.state = 'undecided'; document.getElementById('sync').hidden = false; true", 'linked, route undecided');
  await run('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))', 'two frames');
  const undecidedView = { view: await run('document.body.dataset.view', 'view'), onboarding: await run("window.__layout.box(document.getElementById('onboarding'))", 'onboarding box'),
    ...(await regions('regions while undecided')) };
  check('MSGR-12.13: linked with the onboarding route undecided, the link screen stays and onboarding is not rendered',
    undecidedView.view === 'link' && !undecidedView.onboarding.shown && !undecidedView.rail.shown && !undecidedView.list.shown, undecidedView);
  await run("document.getElementById('onboarding').dataset.state = 'onboarding'; true", 'route onboarding');
  await until("document.body.dataset.view === 'onboarding'", 'onboarding view');
  const onboardingView = await run(`(() => { const L = window.__layout, b = (id) => L.box(document.getElementById(id)), q = (s) => document.querySelector(s);
    const cs = (el) => getComputedStyle(el), field = q('#onboarding-field'), next = q('#onboarding-next');
    const ticks = [...document.querySelectorAll('#onboarding-username .onboarding-tick')].map((t) => ({ box: L.box(t), bg: cs(t).backgroundColor }));
    return { onboarding: b('onboarding'), username: b('onboarding-username'), profile: b('onboarding-profile'), contacts: b('onboarding-contacts'),
      link: L.box(q('main.link-page')), ...L.regions(), ticks, accent: cs(document.documentElement).getPropertyValue('--color-accent').trim(),
      field: { box: L.box(field), radius: cs(field).borderTopLeftRadius }, next: { box: L.box(next), radius: cs(next).borderTopLeftRadius, disabled: next.disabled, text: next.textContent },
      skips: [...q('#onboarding-username').querySelectorAll('button')].filter((x) => x.textContent.trim() === 'Skip').length }; })()`, 'onboarding measurements');
  report.measurements.onboarding = onboardingView;
  check('MSGR-12.13: the onboarding route shows only the username step: no rail, workspace or link screen',
    onboardingView.onboarding.shown && onboardingView.username.shown && !onboardingView.profile.shown && !onboardingView.contacts.shown
      && !onboardingView.link.shown && !onboardingView.rail.shown && !onboardingView.list.shown && !onboardingView.conversation.shown, onboardingView);
  check('MSGR-12.13: the username step is the design\'s column: 4 px progress ticks, the 56 px / 16 px-radius field, a disabled 52 px / 18 px-radius Continue, no Skip',
    onboardingView.ticks.length === 3 && onboardingView.ticks.every((t) => t.box.h === 4) && onboardingView.field.box.h === 56 && onboardingView.field.radius === '16px'
      && onboardingView.next.box.h === 52 && onboardingView.next.radius === '18px' && onboardingView.next.disabled === true && onboardingView.skips === 0
      && onboardingView.username.w <= 390, onboardingView);
  // The linked signal: sync.js shows the Conversations region once linked; with the route done the workspace opens. Then the controlled sample content.
  await run("document.getElementById('onboarding').dataset.state = 'done'; document.getElementById('sync').hidden = false; true", 'linked signal');
  await until("document.body.dataset.view === 'workspace'", 'workspace view');
  check('the Conversations region showing (linked) opens the workspace view', true, 'workspace');
  await run(`(() => { const rows = ${JSON.stringify(fixtureRows)}, t = ${JSON.stringify(fixtureTranscript)}, d = ${JSON.stringify(fixtureDetails)};
    const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
    const list = document.getElementById('chat-rows');
    for (const r of rows) {
      const row = el('button', 'chat-row'); row.type = 'button'; row.setAttribute('role', 'option'); row.setAttribute('aria-selected', 'false');
      for (const k of ['title', 'initials', 'tint', 'kind', 'verified', 'timer', 'call', 'pinned', 'pinnedCount']) if (r[k]) row.dataset[k] = r[k];
      const top = el('span', 'chat-row-top'); top.append(el('span', 'chat-row-name', r.title), el('span', 'chat-row-time', r.time));
      // The chats.js row structure (MSGR-13.2-DESKTOP): preview, @ badge, unread badge; a state the row lacks is hidden.
      const mention = el('span', 'chat-row-mention', '@'), badge = el('span', 'chat-row-badge', r.unread || '');
      mention.hidden = !r.mention; badge.hidden = !r.unread;
      const bottom = el('span', 'chat-row-bottom'); bottom.append(el('span', 'chat-row-preview', r.preview), mention, badge);
      const text = el('span', 'chat-row-text'); text.append(top, bottom);
      // chats.js builds the avatar aria-hidden and then asks the production badge component (MSGR-30.3-DESKTOP) about it on every paint: a
      // verified DIRECT row wears the badge, every other row (a group that says verified, Note to Self) is marked decorative.
      const avatar = el('span', r.tint ? 'avatar tint-' + r.tint : 'avatar', r.initials);
      avatar.setAttribute('aria-hidden', 'true'); window.msgrVerifiedBadge.mark(avatar, r.verified === 'true' && r.kind === 'direct', r.title);
      // MSGR-33.8-DESKTOP: then the screenshot dot's, after the badge it defers to: a flagged DIRECT row only (a group that says it allows screenshots wears none).
      window.msgrShotsDot.mark(avatar, r.shots === 'true' && r.kind === 'direct', r.title, 'hidden');
      row.append(avatar, text); list.append(row);
    }
    const log = document.getElementById('transcript');
    const inMsg = el('div', 'msg'), bubble = el('div', 'msg-bubble'), line = el('span');
    line.append(el('span', 'mention', t.incoming.mention), document.createTextNode(t.incoming.text));
    bubble.append(el('span', 'msg-author', t.incoming.author), line, el('span', 'msg-meta', t.incoming.time));
    inMsg.append(el('div', 'avatar avatar-sm tint-blue', t.incoming.initials), bubble);
    const own = el('div', 'msg-own'); own.append(el('span', '', t.own.text), el('span', 'msg-meta', t.own.meta));
    log.append(el('div', 'msg-system', t.system), inMsg, own);
    const about = document.getElementById('details-about'); about.textContent = d.about; about.hidden = false;
    const box = document.getElementById('details-rows');
    for (const [k, v] of d.rows) { const r = el('div', 'details-row'); r.append(el('span', '', k), el('span', 'details-value', v)); box.append(r); }
    box.hidden = false; return true; })()`, 'controlled sample content');
  await click('#chat-rows [role="option"]:nth-child(1)', 'open Tenants Union');
  await until("document.getElementById('workspace').dataset.pane === 'conversation'", 'conversation open');

  // 1280: true columns.
  const wide = await regions('1280 regions'); report.measurements['1280'] = wide;
  check('1280: the rail is 72 px', near(wide.rail.w, 72, tolerance.rail), wide.rail);
  check('1280: the chat list is about 320 px', near(wide.list.w, 320, tolerance.column), wide.list);
  check('1280: the details column is about 300 px', wide.details.shown && near(wide.details.w, 300, tolerance.column), wide.details);
  check('1280: the conversation takes the remaining width', near(wide.rail.w + wide.list.w + wide.conversation.w + wide.details.w, 1280, tolerance.edge), wide);
  check('1280: the four regions are disjoint columns in order', wide.rail.right <= wide.list.x && wide.list.right <= wide.conversation.x && wide.conversation.right <= wide.details.x
    && near(wide.details.right, 1280, tolerance.edge), wide);
  const rowBoxes = await run(`(() => { const L = window.__layout, list = L.box(L.q('[data-region="list"]'));
    return { list, rows: [...document.querySelectorAll('#chat-rows .chat-row')].map((row) => { const box = L.box(row);
      const parts = ['.avatar', '.chat-row-name', '.chat-row-time', '.chat-row-preview', '.chat-row-mention', '.chat-row-badge'].map((s) => [s, L.box(row.querySelector(s))]);
      return { box, parts: Object.fromEntries(parts) }; }) }; })()`, 'chat row scan');
  report.measurements.rows = rowBoxes;
  const inside = (b, o) => b.x >= o.x - 1 && b.right <= o.right + 1 && b.y >= o.y - 1 && b.bottom <= o.bottom + 1;
  const badges = rowBoxes.rows.flatMap((r) => ['.chat-row-mention', '.chat-row-badge'].filter((s) => r.parts[s].shown)).length;
  check('1280: every chat row keeps its 64 px height and its badges, time and preview inside the row and the list',
    rowBoxes.rows.length === fixtureRows.length && badges === 3 && rowBoxes.rows.every((r) => r.box.h >= 64 && r.box.x >= rowBoxes.list.x
      && r.box.right <= rowBoxes.list.right
      && Object.values(r.parts).every((p) => !p.shown || inside(p, r.box))), { badges, rows: rowBoxes.rows.length });
  // MSGR-13.3-DESKTOP: the design's 44 px "Search on this device" field (radius 14 px on the surface), above the rows.
  const field = await run(`(() => { const L = window.__layout, row = L.q('.list-search'), input = document.getElementById('search-field'), cs = getComputedStyle(row);
    return { row: L.box(row), input: L.box(input), rows: L.box(document.getElementById('chat-rows')), list: L.box(L.q('[data-region="list"]')),
      radius: cs.borderTopLeftRadius, type: input.type, placeholder: input.placeholder }; })()`, 'search field scan');
  report.measurements.searchField = field;
  check('1280: the chat-list search field is the 44 px, 14 px-radius field inside the list, above the rows', field.row.shown && field.row.h === 44
    && field.radius === '14px' && field.input.shown && field.row.x >= field.list.x && field.row.right <= field.list.right && field.row.bottom <= field.rows.y
    && field.type === 'search' && field.placeholder === 'Search on this device', field);
  // MSGR-13.4-DESKTOP: the design's folder pills (Desktop.dc.html: 36 px high, radius 18, 8 px gap, the selected one on the
  // accent, the others with a 1 px outline). No bridge runs in this window, so the design's sample folders are placed
  // between the bundled fixed All and Unread tabs as tabs shaped like folders.js renders them.
  const strip = await run(`(() => { const L = window.__layout, tabs = document.getElementById('folder-tabs'), unread = tabs.querySelector('[data-ref="unread"]');
    for (const name of ${JSON.stringify(fixtureFolders)}) { const b = document.createElement('button'); b.className = 'chip'; b.type = 'button'; b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', 'false'); b.dataset.kind = 'user'; b.textContent = name; tabs.insertBefore(b, unread); }
    // MSGR-27.16: the selected pill's fill is the accent FADE, so a pill's paint is its background-image when it has one.
    const probeImage = (v) => { const s = document.createElement('span'); s.style.backgroundImage = v; document.body.append(s); const c = getComputedStyle(s).backgroundImage; s.remove(); return c; };
    return { strip: L.box(tabs), rows: L.box(document.getElementById('chat-rows')), accent: probeImage('var(--color-accent-fade)'),
      tabs: [...tabs.children].map((b) => { const cs = getComputedStyle(b); return { text: b.textContent, box: L.box(b), radius: cs.borderTopLeftRadius,
        bg: cs.backgroundImage !== 'none' ? cs.backgroundImage : cs.backgroundColor, border: cs.borderTopWidth + ' ' + cs.borderTopStyle, selected: b.getAttribute('aria-selected') === 'true', role: b.getAttribute('role') }; }) }; })()`, 'folder tab scan');
  report.measurements.folderTabs = strip;
  // The strip wraps (flex-wrap, as the design): pills on one line are 8 px apart, and a wrapped line starts 8 px below.
  const pills = strip.tabs, gaps = pills.slice(1).map((p, i) => (p.box.y === pills[i].box.y ? p.box.x - pills[i].box.right : p.box.y - pills[i].box.bottom));
  check('1280: the folder tabs are 36 px, 18 px-radius pills 8 px apart above the rows: All first and selected on the accent, Unread last, the others outlined',
    pills.map((p) => p.text).join() === ['All', ...fixtureFolders, 'Unread'].join() && pills.every((p) => p.box.shown && p.box.h === 36 && p.radius === '18px' && p.role === 'tab')
    && gaps.every((g) => g === 8) && pills[0].selected && pills[0].bg === strip.accent && pills.slice(1).every((p) => !p.selected && p.border === '1px solid')
    && strip.strip.bottom <= strip.rows.y, { pills, gaps });
  // MSGR-11.77-DESKTOP: a 256-character user folder pill (folderName's limit) stays one 36 px line inside the strip with its
  // name cut by an ellipsis; and the chat-row menu, once open, covers the top rows instead of pushing any of them down.
  const longPill = await run(`(() => { const L = window.__layout, tabs = document.getElementById('folder-tabs'), b = document.createElement('button');
    b.className = 'chip'; b.type = 'button'; b.setAttribute('role', 'tab'); b.dataset.kind = 'user'; b.textContent = ${JSON.stringify(longFolderName)}; b.title = b.textContent;
    tabs.insertBefore(b, tabs.querySelector('[data-ref="unread"]')); const cs = getComputedStyle(b);
    const out = { strip: L.box(tabs), pill: L.box(b), overflow: cs.textOverflow, wrap: cs.whiteSpace, cut: b.scrollWidth > b.clientWidth, chars: b.textContent.length };
    b.remove(); return out; })()`, 'long folder tab scan');
  report.measurements.longFolderTab = longPill;
  check('1280: MSGR-11.77 a 256-character folder pill is one 36 px line inside the strip, its name cut by an ellipsis', longPill.pill.shown && longPill.pill.h === 36
    && longPill.pill.x >= longPill.strip.x && longPill.pill.right <= longPill.strip.right && longPill.overflow === 'ellipsis' && longPill.wrap === 'nowrap'
    && longPill.cut && longPill.chars === 256, longPill);
  const rowMenu = await run(`(() => { const L = window.__layout, menu = document.getElementById('row-menu'), rows = () => [...document.querySelectorAll('#chat-rows .chat-row')].map((r) => L.box(r).y);
    const before = rows(); menu.hidden = false; const open = { menu: L.box(menu), rows: rows() }; menu.hidden = true;
    return { before, ...open, after: rows() }; })()`, 'row menu overlay scan');
  report.measurements.rowMenu = rowMenu;
  check('1280: MSGR-11.77 the open chat-row menu covers the top rows and moves none of them', rowMenu.menu.shown && rowMenu.before.length === fixtureRows.length
    && rowMenu.rows.join() === rowMenu.before.join() && rowMenu.after.join() === rowMenu.before.join() && rowMenu.menu.y <= rowMenu.before[0] + 1
    && rowMenu.menu.bottom > rowMenu.before[0], rowMenu);
  await click('#details-toggle', 'details toggle (collapse)');
  await until("document.getElementById('workspace').dataset.details === 'closed'", 'details collapsed');
  const collapsed = await regions('1280 collapsed'); report.measurements['1280-collapsed'] = collapsed;
  check('1280: the details toggle collapses the details and returns their width to the conversation',
    !collapsed.details.shown && near(collapsed.conversation.w - wide.conversation.w, wide.details.w, tolerance.edge), { open: wide.conversation, collapsed: collapsed.conversation });
  await click('#details-toggle', 'details toggle (restore)');
  await until("document.getElementById('workspace').dataset.details === 'open'", 'details restored');
  const restored = await regions('1280 restored');
  check('1280: the details toggle restores the details column', restored.details.shown && restored.conversation.w === wide.conversation.w && restored.details.w === wide.details.w, restored);

  const header = await run(`(() => { const L = window.__layout, h = L.q('[data-region="conversation-header"]').getBoundingClientRect();
    const inside = (id) => { const b = L.box(document.getElementById(id)); return b && b.shown && b.y >= h.top - 1 && b.bottom <= h.bottom + 1 ? b : null; };
    return { avatar: [L.name(document.getElementById('conversation-avatar')), document.getElementById('conversation-avatar').textContent, !!inside('conversation-avatar')],
      name: [document.getElementById('conversation-name').textContent, !!inside('conversation-name')],
      verified: [L.name(document.getElementById('conversation-verified')), !!inside('conversation-verified')],
      timer: [document.getElementById('conversation-timer').textContent, !!inside('conversation-timer-line')],
      call: [L.name(document.getElementById('conversation-call')), !!inside('conversation-call')],
      search: [L.name(document.getElementById('conversation-search')), !!inside('conversation-search')] }; })()`, 'header scan');
  report.measurements.header = header;
  check('1280: the chat header exposes avatar, name, verified state, timer, call and search', JSON.stringify(header) === JSON.stringify({
    // MSGR-30.3-DESKTOP: Tenants Union is a GROUP whose row says verified; its header shows no badge (the host keeps its name, hidden).
    avatar: ['Tenants Union', 'TU', true], name: ['Tenants Union', true], verified: ['Verified', false], timer: ['248 members · disappears after 4 weeks', true],
    call: ['Join call · 12', true], search: ['Search in chat', true] }), header);
  // MSGR-27.22-DESKTOP: the header actions sit 3 px apart (one third of the former 8 px) and keep their 44 px targets and 20 px icons.
  const headerActions = await run(`(() => { const L = window.__layout, host = document.querySelector('.conversation-actions');
    const buttons = [...host.querySelectorAll('button')].map((b) => ({ id: b.id, box: L.box(b), svg: L.box(b.querySelector('svg')) })).filter((b) => b.box.shown);
    return { columnGap: getComputedStyle(host).columnGap, buttons, gaps: buttons.slice(1).map((b, i) => b.box.x - buttons[i].box.right) }; })()`, 'header actions scan');
  report.measurements.headerActions = headerActions;
  check('1280: MSGR-27.22 the header actions sit 3 px apart and keep their 44 px click targets and 20 px icons', headerActions.columnGap === '3px'
    && headerActions.buttons.length >= 2 && headerActions.gaps.every((g) => near(g, 3, 0.5)) && headerActions.buttons.every((b) => b.box.h === 44 && b.box.w >= 44
    && (b.id === 'conversation-call' || b.box.w === 44) && (!b.svg || (b.svg.w === 20 && b.svg.h === 20))), headerActions);
  const places = (r) => r['conversation-header'].shown && r.pinned.shown && r.transcript.shown && r.composer.shown && r['conversation-header'].bottom <= r.pinned.y
    && r.pinned.bottom <= r.transcript.y && r.transcript.bottom <= r.composer.y && near(r.composer.bottom, contentHeight, tolerance.edge)
    && near(r.composer.bottom, r.conversation.bottom, tolerance.edge);
  check('1280: header, pinned banner, transcript and composer keep their order, composer at the bottom', places(wide), wide);
  await pinScan(1280);
  // MSGR-14.1-DESKTOP: the composer as Desktop.dc.html draws it (48 px field and Send, 16 px radius), multi-line through compose.js.
  const composer = await run(`(() => { const L = window.__layout, f = document.getElementById('composer-field'), s = document.getElementById('composer-send');
    const one = { field: L.box(f), send: L.box(s), radius: getComputedStyle(f).borderTopLeftRadius, sendRadius: getComputedStyle(s).borderTopLeftRadius, tag: f.tagName };
    f.value = 'Line one\\nLine two\\nLine three'; f.dispatchEvent(new Event('input'));
    const grown = { field: L.box(f), send: L.box(s) };
    f.value = ''; f.dispatchEvent(new Event('input'));
    return { one, grown, back: L.box(f) }; })()`, 'composer scan');
  report.measurements.composer = composer;
  check('1280: the composer is the design\'s 48 px, 16 px-radius field and Send, and grows with its lines (at most 144 px) with Send on its bottom line',
    composer.one.tag === 'TEXTAREA' && composer.one.field.h === 48 && composer.one.send.h === 48 && composer.one.radius === '16px' && composer.one.sendRadius === '16px'
    && composer.grown.field.h > 48 && composer.grown.field.h <= 144 && near(composer.grown.send.bottom, composer.grown.field.bottom, tolerance.edge)
    && composer.back.h === 48, composer);

  const labels = await run(`(() => { const L = window.__layout; document.getElementById('rail').dataset.stories = 'enabled';
    const rail = [...document.querySelectorAll('#rail .rail-item')].map(L.name); document.getElementById('rail').dataset.stories = 'disabled';
    return { rail, details: [L.name(document.getElementById('details-toggle')), L.name(document.getElementById('details-close'))],
      controls: [...document.querySelectorAll('#rail button, #details button, #details-toggle')].filter((b) => !L.name(b)).length }; })()`, 'label scan');
  check('rail controls carry accessible labels', JSON.stringify(labels.rail) === JSON.stringify(railLabels) && labels.controls === 0, labels);
  check('details controls carry accessible labels', JSON.stringify(labels.details) === JSON.stringify(['Details', 'Close details']), labels);
  const tokens = await run(`(() => { const probe = document.createElement('span'); document.body.append(probe);
    const resolve = (name) => { probe.style.color = 'var(' + name + ')'; return getComputedStyle(probe).color; };
    const image = (name) => { probe.style.backgroundImage = 'var(' + name + ')'; return getComputedStyle(probe).backgroundImage; };
    const cs = (id) => getComputedStyle(document.getElementById(id));
    const out = { chatsBg: [cs('rail-chats').backgroundColor, resolve('--color-accent-soft')], chatsInk: [cs('rail-chats').color, resolve('--color-accent')],
      settingsInk: [cs('rail-settings').color, resolve('--color-muted')], toggleBg: [cs('details-toggle').backgroundImage, image('--color-neutral-fade')], // MSGR-27.6: an icon button rests on the neutral fade
      railLine: [cs('rail').borderRightColor, resolve('--color-raised')], rowsBg: [cs('details-rows').backgroundColor, resolve('--color-surface')] };
    probe.remove(); return out; })()`, 'token scan');
  report.measurements.tokens = tokens;
  check('rail and details controls resolve to the shared tokens', Object.values(tokens).every(([got, want]) => got === want && want !== ''), tokens);
  const stories = await run(`(() => { const L = window.__layout, rail = document.getElementById('rail'), el = document.getElementById('rail-stories');
    const off = L.box(el); rail.dataset.stories = 'enabled'; const on = L.box(el); const label = L.name(el); rail.dataset.stories = 'disabled';
    return { off, on, label, after: L.box(el) }; })()`, 'stories scan');
  check('Stories is not rendered while disabled and renders with its label when enabled',
    !stories.off.shown && stories.off.w === 0 && stories.on.shown && stories.on.w === 48 && stories.label === 'Stories' && !stories.after.shown, stories);
  // MSGR-23.4-DESKTOP: the Stories column (design/msgr/DesktopStories.dc.html). This window has no bridge, so the probe enables the
  // rail entry as controlled state (stories.js writes it from stories.status in the app) and opens it through ui.js.
  await run("document.getElementById('rail').dataset.stories = 'enabled'; document.getElementById('rail-stories').click(); true", 'open Stories');
  await until("document.body.dataset.view === 'stories'", 'stories view');
  const column = await run(`(() => { const L = window.__layout, q = (s) => document.querySelector(s), cs = (el) => getComputedStyle(el);
    const probe = document.createElement('span'); document.body.append(probe);
    const resolve = (name) => { probe.style.color = 'var(' + name + ')'; return getComputedStyle(probe).color; };
    const image = (name) => { probe.style.backgroundImage = 'var(' + name + ')'; return getComputedStyle(probe).backgroundImage; };
    const list = q('.stories-list'), button = q('#stories-settings'), title = q('#stories-title'), mine = q('.stories-mine'), entry = q('#rail-stories');
    // This bridge-free layout host supplies empty row controls in the production classes. The DOM/bridge suite proves
    // how real rows are populated; these boxes isolate the shipped CSS dimensions, including both ring treatments.
    const rows = ['new', 'viewed'].map((section) => {
      const row = document.createElement('button'), avatar = document.createElement('span'), ring = document.createElement('span');
      row.className = 'story-row'; row.dataset.section = section; avatar.className = 'story-avatar'; ring.className = 'story-ring story-ring-' + section;
      avatar.appendChild(ring); row.appendChild(avatar); list.appendChild(row);
      const m = { section, box: L.box(row), radius: cs(row).borderTopLeftRadius, avatar: L.box(avatar), ring: cs(ring).borderTopWidth,
        ink: [cs(ring).borderTopColor, resolve(section === 'new' ? '--color-accent' : '--color-line-strong')], opacity: cs(row).opacity };
      row.remove(); return m;
    });
    // Resolve both sides of every shared tint pair in BOTH themes: neutral defaults must never override .tint-*.
    const root = document.documentElement, previousTheme = root.getAttribute('data-theme');
    const avatarTints = ['dark', 'light'].map((theme) => {
      root.dataset.theme = theme;
      const pairs = [['neutral', '--color-raised', '--color-text'], ['orange', '--color-tint-orange', '--color-warn'],
        ['green', '--color-tint-green', '--color-accent'], ['blue', '--color-tint-blue', '--color-ink-blue'], ['purple', '--color-tint-purple', '--color-ink-purple']];
      const avatars = pairs.map(([tint, bg, ink]) => {
        const avatar = document.createElement('span'), initials = document.createElement('span');
        avatar.className = 'story-avatar'; initials.className = 'story-initials' + (tint === 'neutral' ? '' : ' tint-' + tint);
        initials.textContent = 'MO'; avatar.appendChild(initials); list.appendChild(avatar);
        const colors = { tint, bg: [cs(initials).backgroundColor, resolve(bg)], ink: [cs(initials).color, resolve(ink)] };
        avatar.remove(); return colors;
      });
      const own = q('.stories-mine .story-initials');
      return { theme, avatars, mine: { bg: [cs(own).backgroundColor, resolve('--color-tint-green')], ink: [cs(own).color, resolve('--color-accent')] } };
    });
    if (previousTheme === null) root.removeAttribute('data-theme'); else root.dataset.theme = previousTheme;
    const out = { rail: L.box(q('#rail')), list: L.box(list), listLine: [cs(list).borderRightWidth, cs(list).borderRightColor, resolve('--color-raised')],
      button: L.box(button), buttonLine: [cs(button).borderTopWidth, cs(button).borderTopColor, resolve('--color-line')], buttonRadius: cs(button).borderTopLeftRadius,
      title: { box: L.box(title), size: cs(title).fontSize, weight: cs(title).fontWeight }, mine: { box: L.box(mine), radius: cs(mine).borderTopLeftRadius, bg: [cs(mine).backgroundImage, image('--color-neutral-fade')] },
      rows, avatarTints, myRing: { width: cs(q('.story-ring-mine')).borderTopWidth, style: cs(q('.story-ring-mine')).borderTopStyle },
      stage: L.box(q('.stories-stage')), workspace: L.box(q('#workspace')), entry: { current: entry.getAttribute('aria-current'), bg: [cs(entry).backgroundColor, resolve('--color-accent-soft')], ink: [cs(entry).color, resolve('--color-accent')] } };
    probe.remove(); return out; })()`, 'stories column');
  report.measurements.stories = column;
  check('MSGR-23.4: Stories shows the 360 px column beside the rail (1 px raised border) with the 44 px, 15 px-radius Story settings button in its head, the 28 px bold title and the 16 px-radius My story card; the workspace is not rendered; the entry is current on the accent',
    column.list.shown && column.list.w === 360 && near(column.list.x, column.rail.right, tolerance.rail) && column.listLine[0] === '1px' && column.listLine[1] === column.listLine[2]
    && column.button.shown && column.button.w === 44 && column.button.h === 44 && column.buttonRadius === '15px' && column.buttonLine[0] === '1px' && column.buttonLine[1] === column.buttonLine[2]
    && column.button.right <= column.list.right && column.button.y >= column.list.y && column.title.size === '28px' && column.title.weight === '700'
    && column.mine.box.shown && column.mine.radius === '16px' && column.mine.bg[0] === column.mine.bg[1] && column.stage.shown && !column.workspace.shown
    && column.entry.current === 'page' && column.entry.bg[0] === column.entry.bg[1] && column.entry.ink[0] === column.entry.ink[1], column);
  check('MSGR-23.4: Stories rows measure 64 px with 14 px radii and 48 px avatars; New and Viewed rings resolve to 2.5 px accent and 2 px line-strong, Viewed opacity .8 and My story 2 px dashed',
    column.rows.length === 2 && column.rows.every((r) => r.box.h === 64 && r.radius === '14px' && r.avatar.w === 48 && r.avatar.h === 48
      && r.ink[0] === r.ink[1] && near(parseFloat(r.ring), r.section === 'new' ? 2.5 : 2, 0.5) && r.opacity === (r.section === 'viewed' ? '0.8' : '1'))
      && column.myRing.width === '2px' && column.myRing.style === 'dashed', column);
  check('MSGR-23.4: story avatar backgrounds and text resolve to every shared tint pair in dark and light themes, including My story',
    column.avatarTints.length === 2 && column.avatarTints.every((m) => m.avatars.length === 5
      && [...m.avatars, m.mine].every((a) => a.bg[0] === a.bg[1] && a.ink[0] === a.ink[1])), column.avatarTints);
  await probeStoryCompose({ app, win, run, until, check, report }); // MSGR-23.20-DESKTOP: New story, by real input (test/layout/story-compose.mjs)
  await probeStoryLists({ app, win, run, until, check, report }); // MSGR-23.22-DESKTOP: the custom-list row and its dialog, controlled bridge + real input
  await probeStoryTabs({ app, win, run, until, check, report }); // MSGR-23.21-DESKTOP: the Text / Photo / Video segmented control, real input
  await probeMyStory({ app, win, run, until, check, report }); // MSGR-23.19-DESKTOP: post, then the My story row's ring / plus / preview / clicks, controlled bridge + real input
  await probeStoryViewer({ win, run, until, check, report }); // MSGR-23.13-DESKTOP: the viewer in the same Stories view.
  await run("document.getElementById('rail-chats').click(); document.getElementById('rail').dataset.stories = 'disabled'; true", 'back to chats');
  await until("document.body.dataset.view === 'workspace'", 'workspace view again');
  // The toggle starts from the host's OS mode, so the probe flips from whichever it is and back; the page background is
  // the generated --color-bg of each mode (#0F1315 dark, #F7F8F4 light).
  const bg = () => run('getComputedStyle(document.documentElement).backgroundColor', 'page background');
  const themeLabel = () => run("document.getElementById('rail-theme').getAttribute('aria-label')", 'theme label');
  const expected = { dark: 'rgb(15, 19, 21)', light: 'rgb(247, 248, 244)' };
  const start = { label: await themeLabel(), bg: await bg() };
  const startMode = start.label === 'Switch to light mode' ? 'dark' : 'light', other = startMode === 'dark' ? 'light' : 'dark';
  await click('#rail-theme', `theme toggle (${other})`); await until(`document.documentElement.dataset.theme === '${other}'`, `${other} theme`);
  const flipped = { label: await themeLabel(), bg: await bg() };
  await click('#rail-theme', `theme toggle (${startMode})`); await until(`document.documentElement.dataset.theme === '${startMode}'`, `${startMode} theme`);
  const back = { label: await themeLabel(), bg: await bg() };
  check('the theme toggle switches the shared tokens to light and back', start.bg === expected[startMode] && flipped.bg === expected[other] && back.bg === start.bg
    && flipped.label === (other === 'light' ? 'Switch to dark mode' : 'Switch to light mode') && back.label === start.label, { startMode, start, flipped, back });
  await probeAccentFade({ win, run, check, report, reportsDir: await evidenceDir });
  await probeReactionActions({ win, run, until });
  // MSGR-27.3-DESKTOP: the shared press style held by real mouse / Space / Enter input (the window is focused above).
  await probePress({ win, run, until, check, report, reportsDir: await evidenceDir });
  // MSGR-27.6-DESKTOP: the neutral fade at rest, the row / card press and a disabled button, by the same real input.
  await probeNeutralFade({ win, run, until, check, report, reportsDir: await evidenceDir });
  // MSGR-27.10-DESKTOP: the warn fade on the folder delete confirmation and the flat warn text of the folder menu's Delete, both themes.
  await probeWarnFade({ win, run, check, report, reportsDir: await evidenceDir });
  // MSGR-30.3-DESKTOP: the verified badge on a list avatar and beside the header / contact profile name, measured in both themes.
  await probeVerifiedBadge({ win, run, until, check, report, reportsDir: await evidenceDir });
  // MSGR-33.8-DESKTOP: the screenshot dot on a flagged direct row's avatar, the header's and a member's, measured in both themes.
  await probeShotsDot({ win, run, until, check, report, reportsDir: await evidenceDir });
  // MSGR-34.3-DESKTOP: the transcript's time gaps and separator, rows placed by the production time-gaps.js, in both themes.
  await probeTimeGaps({ win, run, until, check, report, reportsDir: await evidenceDir });
  // MSGR-14.14-DESKTOP: the view-once viewer opened by a real click on a tile's Open button, then closed by a real Escape, and a refusal.
  await probeViewOnce({ win, run, until, check, report });
  // MSGR-16.2-DESKTOP: the app-lock cover raised by a real Cmd/Ctrl+L through the production shortcut, measured at every width, its pixels and the call window's.
  await probeAppLock({ win, run, until, check, report, resize, widths, reportsDir: await evidenceDir, BrowserWindow, windowPreferences });
  // MSGR-16.6-DESKTOP: Settings > Notifications' radiogroup built by the production script from a controlled bridge, measured at every width, and a real ArrowDown.
  await probeNotificationSettings({ win, run, until, check, report, resize, widths });
  // MSGR-16.7-DESKTOP: Group details' Notifications row and the mute menu built by the production script from a controlled bridge, a real click, a real ArrowDown and a real Escape.
  await probeChatMute({ win, run, until, check, report, resize, widths });
  // MSGR-16.8-DESKTOP: Settings > Notifications' "When the window is closed" switches built by the production script from a controlled bridge, measured at every width, a real click and a real Tab.
  await probeBackground({ win, run, until, check, report, resize, widths });
  // MSGR-13.9-DESKTOP: the keyboard focus rings by a real Tab, a real Shift+Enter / Enter, Cmd/Ctrl+W and Cmd/Ctrl+R through the production binding.
  await probeShortcuts({ win, run, until, check, report, resize, widths, reportsDir: await evidenceDir, bindWorkspaceShortcuts, writeEvidence });
  // MSGR-16.3-DESKTOP: the withheld states (locked card, locked preview column, the call window's note) measured at 900 / 1280 / 1600 px.
  await probeWindowProtection({ win, run, until, check, report, resize, BrowserWindow, windowPreferences, callWindowEntrypoint });
  await shot(1280);

  // 800: the details slide-over. Crossing below 900 px re-applies the default (closed), so it never starts out covering.
  await resize(widths[1]);
  await until("document.getElementById('workspace').dataset.details === 'closed'", 'details default after crossing 900 px');
  const crossed = await regions('800 after resize'); report.measurements['800-crossed'] = crossed;
  check('800: crossing below 900 px closes the details by default', !crossed.details.shown
    && (await run("document.getElementById('details-toggle').getAttribute('aria-expanded')", 'toggle state')) === 'false', crossed);
  await click('#details-toggle', 'details toggle (open slide-over)');
  await until("document.getElementById('workspace').dataset.details === 'open'", 'slide-over open');
  const over = await regions('800 open'); report.measurements['800'] = over;
  check('800: open details overlay the conversation as a slide-over', over.details.shown && near(over.details.w, 300, tolerance.column)
    && over.details.x < over.conversation.right && over.details.right > over.conversation.x && near(over.conversation.right, 800, tolerance.edge), over);
  await shot(800);
  await click('#details-close', 'close slide-over'); await until("document.getElementById('workspace').dataset.details === 'closed'", 'slide-over closed');
  const shut = await regions('800 closed'); report.measurements['800-closed'] = shut;
  check('800: opening and closing the slide-over never reflows the conversation', !shut.details.shown && JSON.stringify(shut.conversation) === JSON.stringify(over.conversation), { open: over.conversation, closed: shut.conversation });
  check('800: header, pinned banner, transcript and composer keep their order, composer at the bottom', places(shut), shut);
  await pinScan(800);

  // 600: list and conversation stack.
  await resize(widths[2]);
  const stacked = await regions('600 conversation'); report.measurements['600'] = stacked;
  const full = 600 - stacked.rail.w;
  check('600: only the conversation shows, full width beside the rail', stacked.conversation.shown && !stacked.list.shown && near(stacked.conversation.w, full, tolerance.edge), stacked);
  check('600: header, pinned banner, transcript and composer keep their order, composer at the bottom', places(stacked), stacked);
  await pinScan(600);
  await shot(600);
  // Back with the details slide-over open: the list returns uncovered.
  await click('#details-toggle', 'details toggle (600)'); await until("document.getElementById('workspace').dataset.details === 'open'", 'slide-over open at 600');
  await click('#conversation-back', 'Back with details open'); await until("document.getElementById('workspace').dataset.pane === 'list'", 'list pane');
  const uncovered = await regions('600 Back with details open'); report.measurements['600-back-details'] = uncovered;
  check('600: Back with the details open returns to the list uncovered', uncovered.list.shown && !uncovered.details.shown && !uncovered.conversation.shown
    && near(uncovered.list.w, full, tolerance.edge), uncovered);
  await click('#chat-rows [role="option"]:nth-child(3)', 'open row 3'); await until("document.getElementById('workspace').dataset.pane === 'conversation'", 'row 3 open');
  const focus = await run('document.activeElement && document.activeElement.id', 'focus after opening');
  check('600: opening a chat moves focus into the conversation (Back)', focus === 'conversation-back', { focus });
  const opened = await run("document.getElementById('conversation-name').textContent", 'row 3 header');
  await click('#conversation-back', 'Back from row 3'); await until("document.getElementById('workspace').dataset.pane === 'list'", 'list pane again');
  const listed = await regions('600 list'); report.measurements['600-list'] = listed;
  check('600: Back shows only the list, full width beside the rail', listed.list.shown && !listed.conversation.shown && near(listed.list.w, full, tolerance.edge), listed);
  const kept = await run(`[...document.querySelectorAll('#chat-rows [role="option"]')].map((r) => r.getAttribute('aria-selected'))`, 'selection scan');
  check('600: Back keeps the selected chat selected', JSON.stringify(kept) === JSON.stringify(['false', 'false', 'true', 'false', 'false', 'false', 'false']), kept);
  await click('#chat-rows [role="option"][aria-selected="true"]', 're-enter'); await until("document.getElementById('workspace').dataset.pane === 'conversation'", 're-entered');
  const again = await run("document.getElementById('conversation-name').textContent", 're-entered header');
  check('600: re-entering shows the same conversation', opened === 'Note to Self' && again === opened, { opened, again });

  // MSGR-13.8-DESKTOP multi-chat at 1600 px (limit 4) and 1599 px (limit 3), driven through the production Multi toggle and
  // the rows' +N badges; with no bridge in this window nothing is persisted. Note to Self (selected above) becomes column 1.
  const columnScan = (name) => run(`(() => { const L = window.__layout, strip = document.getElementById('columns'), probe = document.createElement('span');
    document.body.append(probe); const resolve = (v) => { probe.style.color = 'var(' + v + ')'; return getComputedStyle(probe).color; };
    probe.style.backgroundImage = 'var(--color-accent-fade)'; const fade = getComputedStyle(probe).backgroundImage;
    const cols = [...strip.children].filter((c) => c.dataset.ref).map((c) => { const cs = getComputedStyle(c), slot = c.id === 'conversation' ? document.getElementById('column-slot') : c.querySelector('.column-slot');
      const s = getComputedStyle(slot); return { box: L.box(c), active: c.dataset.active === 'true', name: c.getAttribute('aria-label'), shadow: cs.boxShadow,
        slot: { box: L.box(slot), text: slot.textContent, bg: s.backgroundImage !== 'none' ? s.backgroundImage : s.backgroundColor, ink: s.color } }; });
    const badges = [...document.querySelectorAll('#chat-row-adds .chat-row-add, #chat-row-adds .chat-row-slot')]
      .map((b) => ({ state: b.classList.contains('chat-row-add') ? 'add' : 'open', shown: L.box(b).shown, text: b.textContent }));
    const hint = document.getElementById('multi-hint'), out = { cols, badges, hint: L.box(hint).shown ? hint.textContent : null, strip: L.box(strip),
      scroll: { width: strip.scrollWidth, client: strip.clientWidth }, accent: resolve('--color-accent'), fade, onAccent: resolve('--color-on-accent'), raised: resolve('--color-raised'),
      header: document.getElementById('conversation-name').textContent, pressed: document.getElementById('multi-toggle').getAttribute('aria-pressed') };
    probe.remove(); return out; })()`, name);
  await resize(widths[3]);
  await run(`(() => { [...document.querySelectorAll('#chat-rows [role="option"]')].forEach((r, i) => { r.dataset.ref = (i + 1).toString(16).padStart(32, '0'); }); return true; })()`, 'row refs');
  await click('#chat-rows [role="option"][aria-selected="true"]', 'select Note to Self'); await until("document.getElementById('workspace').dataset.pane === 'conversation'", 'Note to Self open');
  await click('#multi-toggle', 'Multi on'); await until("document.getElementById('multi-toggle').getAttribute('aria-pressed') === 'true'", 'Multi pressed');
  // Every "+N" is its own button beside its row (never inside the row button): it sits on the row's top-right corner, the
  // pointer reaches it there, and the rest of the row still takes the pointer (the lane over the rows lets it through).
  const plus = await run(`(() => { const L = window.__layout, rows = [...document.querySelectorAll('#chat-rows [role="option"]')];
    return rows.map((row) => { const slot = [...document.getElementById('chat-row-adds').children].find((s) => s.dataset.row === row.dataset.ref);
      const add = slot && slot.querySelector('.chat-row-add'), r = L.box(row), a = add ? L.box(add) : null;
      const at = (x, y) => document.elementFromPoint(x, y);
      return { selected: row.getAttribute('aria-selected') === 'true', row: r, add: a, label: add ? add.getAttribute('aria-label') : null, nested: add ? row.contains(add) : null,
        hitAdd: a && a.shown ? at(a.x + a.w / 2, a.y + 10) === add : null, hitRow: row.contains(at(r.x + 24, r.y + r.h / 2)) }; }); })()`, '+N scan');
  report.measurements['1600-plus'] = plus;
  check('1600: every +N is its own labelled button on its row\'s corner, outside the row button, and the pointer reaches both', plus.length === 7
    && plus.filter((p) => p.selected).length === 1 && plus.filter((p) => p.selected).every((p) => p.add && !p.add.shown)
    && plus.filter((p) => !p.selected).every((p) => p.add && p.add.shown && p.nested === false && p.hitAdd === true && p.hitRow === true
      && p.add.x >= p.row.x && p.add.right <= p.row.right + tolerance.edge && p.add.y >= p.row.y && p.add.bottom <= p.row.bottom + tolerance.edge
      && /^Open .+ in window 2$/.test(p.label)), plus);
  for (const n of [1, 2, 4]) {
    await click(`#chat-row-adds .chat-row-add-slot:nth-child(${n}) .chat-row-add`, `+N button beside row ${n}`);
    await until(`document.getElementById('columns').dataset.count === '${[1, 2, 4].indexOf(n) + 2}'`, `column ${[1, 2, 4].indexOf(n) + 2} open`);
  }
  const at1600 = await columnScan('1600 multi scan'); report.measurements['1600-multi'] = at1600;
  const accentLine = (c) => /inset/.test(c.shadow) && c.shadow.includes('0px 3px 0px') && c.shadow.includes(at1600.accent);
  check('1600: Multi opens 4 chat columns side by side, each at least 320 px wide', at1600.pressed === 'true' && at1600.cols.length === 4
    && at1600.cols.every((c) => c.box.shown && c.box.w >= 320) && at1600.cols.every((c, i) => i === 0 || at1600.cols[i - 1].box.right <= c.box.x), at1600.cols.map((c) => c.box));
  check('1600: only the active column carries the 3 px accent line and the filled number', at1600.cols.filter((c) => c.active).length === 1
    && at1600.cols.every((c) => c.active === accentLine(c)) && at1600.cols.every((c) => c.slot.box.shown && c.slot.text !== '')
    && at1600.cols.every((c) => (c.active ? c.slot.bg === at1600.fade && c.slot.ink === at1600.onAccent : c.slot.bg === at1600.raised))
    && at1600.cols[3].active && at1600.header === 'Dad', at1600.cols.map((c) => ({ active: c.active, shadow: c.shadow, slot: c.slot })));
  check('1600: at the limit of 4 every +N badge hides and the hint explains', at1600.badges.filter((b) => b.shown && b.state === 'add').length === 0
    && at1600.badges.filter((b) => b.shown && b.state === 'open').length === 4
    && at1600.hint === 'All 4 windows are open. Close one to add another, or click a chat to replace the active window.', { badges: at1600.badges, hint: at1600.hint });
  await shot(1600);
  // 1599: the limit drops to 3; the rightmost non-active column closes, the active one (Dad, the rightmost) stays.
  await resize(widths[4]);
  await until("document.getElementById('columns').dataset.count === '3'", 'limit 3 below 1600 px');
  const at1599 = await columnScan('1599 multi scan'); report.measurements['1599-multi'] = at1599;
  check('1599: below 1600 px the limit is 3: the rightmost non-active column closes and the active chat stays', at1599.cols.length === 3
    && at1599.cols[2].active && at1599.header === 'Dad' && JSON.stringify(at1599.cols.map((c) => c.name)) === JSON.stringify(['Window 1: Note to Self',
      'Window 2: Tenants Union', 'Window 3: Dad']), at1599.cols.map((c) => c.name));
  check('1599: each of the 3 columns is at least 320 px wide and the active one keeps its accent line', at1599.cols.every((c) => c.box.shown && c.box.w >= 320)
    && at1599.cols.every((c) => c.active === accentLine(c)), at1599.cols.map((c) => c.box));
  check('1599: at the limit of 3 every +N badge stays hidden and the hint explains', at1599.badges.filter((b) => b.shown && b.state === 'add').length === 0
    && at1599.hint === 'All 3 windows are open. Close one to add another, or click a chat to replace the active window.', { badges: at1599.badges, hint: at1599.hint });
  await shot(1599);

  await probeAnchors({ run, until, resize, click, check, report, widths });
  await probeToasts({ win, run, until, resize, check, report, reportsDir: await evidenceDir });
  await probeCallPlace({ win, run, until, check, report });
  await probeCallCard({ win, run, check, report });
  await probeCallVideo({ app, win, run, until, check, report, BrowserWindow, windowPreferences, pageUrl: new URL('../../dist/renderer/call-media.html', import.meta.url).href }); // MSGR-15.10-DESKTOP
  // MSGR-15.11-DESKTOP: the call's own window (the production controller and factory, real minimize / close), its warn-fade Leave and pressed Mute in both themes, and the return banner.
  await probeCallWindow({ win, run, until, check, report, reportsDir: await evidenceDir, writeEvidence, BrowserWindow, nativeTheme, powerMonitor, windowPreferences, createCallWindows, createElectronCallWindows });
}

/** MSGR-11.132-DESKTOP: short rows shaped exactly as search.js renders them (messages.list text / caption-less file,
 * Reply then React then Delete). No bridge is installed. Electron input traverses the existing hover bridge and delivers
 * pointer events; this is controlled geometry / hit-target evidence, not an attended OS right-click or physical hold. */
async function probeReactionActions({ win, run, until }) {
  await run(`(() => {
    const t = document.getElementById('transcript'), saved = [...t.childNodes], scrollTop = t.scrollTop;
    const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; if (text !== undefined) n.textContent = text; return n; };
    const row = (kind, id, reply = true, react = true, file = false) => {
      const n = el('div', kind), b = kind === 'msg-own' ? n : el('div', 'msg-bubble'); n.dataset.layoutRow = id;
      b.append(el('span', '', file ? '' : 'Okay'), el('span', 'msg-meta', '13:40'));
      if (file) { const f = el('span', 'msg-file'); f.append(el('span', 'msg-file-name', 'File.pdf'), el('span', 'msg-file-size', '1 KB')); b.append(f); }
      if (b !== n) n.append(b);
      for (const action of [...(reply ? ['reply'] : []), ...(react ? ['react'] : []), 'delete']) {
        const a = el('button', 'msg-' + action, action); a.type = 'button'; a.dataset.action = action; a.dataset.layoutAction = id + '-' + action;
        a.setAttribute('aria-label', action === 'delete' ? 'Delete for me' : action === 'reply' ? 'Reply' : 'React');
        if (action === 'react') { a.setAttribute('aria-controls', 'reaction-bar'); a.setAttribute('aria-expanded', 'false'); }
        n.append(a);
      }
      return n;
    };
    const p = { saved, scrollTop, row, moves: 0, downs: [], clicks: [] };
    p.move = (e) => { p.moves++; p.last = { x: e.clientX, y: e.clientY, target: e.target.closest('[data-layout-action]')?.dataset.layoutAction ?? null }; };
    p.down = (e) => p.downs.push(e.target.closest('[data-layout-action]')?.dataset.layoutAction ?? null);
    p.click = (e) => p.clicks.push(e.target.closest('[data-layout-action]')?.dataset.layoutAction ?? null);
    document.addEventListener('pointermove', p.move); document.addEventListener('pointerdown', p.down); document.addEventListener('click', p.click);
    window.__reactionProbe = p; return true;
  })()`, 'install short reaction row fixture');
  const measurements = { scenes: [], controls: [] };
  const move = async (x, y, name) => {
    x = Math.round(x); y = Math.round(y);
    const before = await run('window.__reactionProbe.moves', `${name}: pointer signal before`);
    win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    await until(`window.__reactionProbe.moves > ${before} && window.__reactionProbe.last.x === ${x} && window.__reactionProbe.last.y === ${y}`, name);
  };
  const contains = (b, outer) => b.x >= outer.x - 1 && b.right <= outer.right + 1 && b.y >= outer.y - 1 && b.bottom <= outer.bottom + 1;
  // MSGR-11.135-DESKTOP: a probe launched from a background process (a lane, not a foreground terminal) is not the active
  // app, and macOS gives an inactive app's window no document focus; activate the probe app first (no-op when it already is).
  if (process.platform === 'darwin') app.focus({ steal: true });
  win.show(); win.focus(); win.webContents.focus();
  try {
    await until('document.hasFocus()', 'reaction pointer probe window focused');
    for (const kind of ['msg', 'msg-own']) {
      await run(`(() => { const p = window.__reactionProbe, t = document.getElementById('transcript');
        t.replaceChildren(p.row('${kind}', 'first'), p.row('${kind}', 'next')); t.scrollTop = t.scrollHeight; return true; })()`, `${kind}: adjacent short rows`);
      const m = await run(`(() => { const L = window.__layout, p = window.__reactionProbe, t = document.getElementById('transcript'), [row, next] = t.children, cs = getComputedStyle(row);
        const plain = p.row('${kind}', 'baseline', false, false); t.append(plain); const baseline = L.box(plain), baselineBubble = L.box('${kind}' === 'msg' ? plain.children[0] : plain); plain.remove();
        return { kind: '${kind}', transcript: L.box(t), row: L.box(row), next: L.box(next), baseline, baselineBubble,
          bubble: L.box('${kind}' === 'msg' ? row.querySelector('.msg-bubble') : row), reply: L.box(row.querySelector('.msg-reply')),
          react: L.box(row.querySelector('.msg-react')), delete: L.box(row.querySelector('.msg-delete')),
          controlSize: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--size-control')),
          slotGap: parseFloat(cs.getPropertyValue('--ws-gap-xs')), rowGap: parseFloat(getComputedStyle(t).rowGap),
          padding: parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom), minHeight: parseFloat(cs.minHeight) }; })()`, `${kind}: short row rectangles`);
      await move(m.transcript.x + 2, m.transcript.y + 2, `${kind}: pointer outside rows`);
      m.idle = await run(`(() => { const L = window.__layout, t = document.getElementById('transcript');
        return [...t.querySelectorAll('button')].map((a) => { const r = L.box(a), cs = getComputedStyle(a); return { action: a.dataset.layoutAction,
          opacity: cs.opacity, pointerEvents: cs.pointerEvents, hit: document.elementFromPoint(r.x + r.w / 2, r.y + r.h / 2) === a }; }); })()`, `${kind}: hidden actions do not intercept`);
      const y = m.react.y + m.react.h / 2, rowY = m.row.y + m.row.h / 2, edge = kind === 'msg' ? m.row.right : m.row.x, direction = kind === 'msg' ? 1 : -1;
      await move(edge - direction, rowY, `${kind}: pointer enters the short row`);
      await until("document.querySelector('[data-layout-row=first]').matches(':hover')", `${kind}: row hover revealed actions`);
      const bridgeX = (edge + (kind === 'msg' ? m.react.x : m.react.right)) / 2;
      await move(bridgeX, rowY, `${kind}: cross hover bridge`);
      await move(bridgeX, y, `${kind}: follow hover bridge to React height`);
      m.bridge = await run(`(() => { const row = document.querySelector('[data-layout-row=first]'); return { hovered: row.matches(':hover'),
        pointerEvents: getComputedStyle(row.querySelector('.msg-react')).pointerEvents }; })()`, `${kind}: hover bridge state`);
      await move(m.react.x + m.react.w / 2, y, `${kind}: pointer reaches React`);
      m.hit = await run(`(() => { const row = document.querySelector('[data-layout-row=first]'), next = document.querySelector('[data-layout-row=next]'), a = row.querySelector('.msg-react'), r = a.getBoundingClientRect();
        return { react: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === a, nextHovered: next.matches(':hover'),
          nextReplyPointerEvents: getComputedStyle(next.querySelector('.msg-reply')).pointerEvents, deliveredMove: window.__reactionProbe.last.target }; })()`, `${kind}: React hit target`);
      const counts = await run('[window.__reactionProbe.downs.length, window.__reactionProbe.clicks.length]', `${kind}: pointer activation signals before`);
      const point = { x: Math.round(m.react.x + m.react.w / 2), y: Math.round(y), button: 'left', clickCount: 1 };
      win.webContents.sendInputEvent({ type: 'mouseDown', ...point });
      win.webContents.sendInputEvent({ type: 'mouseUp', ...point });
      await until(`window.__reactionProbe.downs.length > ${counts[0]} && window.__reactionProbe.clicks.length > ${counts[1]}`, `${kind}: injected pointerdown and click delivered`);
      [m.hit.deliveredDown, m.hit.deliveredClick] = await run(`[window.__reactionProbe.downs[${counts[0]}], window.__reactionProbe.clicks[${counts[1]}]]`, `${kind}: delivered pointerdown and click targets`);
      measurements.scenes.push(m);
    }
    measurements.controls = await run(`(() => { const L = window.__layout, p = window.__reactionProbe, t = document.getElementById('transcript'), out = [];
      for (const kind of ['msg', 'msg-own']) for (const mode of ['no-reply', 'no-react']) {
        const noReply = mode === 'no-reply', baseline = p.row(kind, 'baseline', false, false, noReply), control = p.row(kind, 'control', !noReply, noReply, noReply);
        t.replaceChildren(baseline, control); t.scrollTop = t.scrollHeight;
        const a = control.querySelector(noReply ? '.msg-react' : '.msg-reply');
        out.push({ kind, mode, baseline: L.box(baseline), row: L.box(control), action: L.box(a), delete: L.box(control.querySelector('.msg-delete')) });
      }
      return out; })()`, 'no-Reply and no-React control geometry');
  } finally {
    await run(`(() => { const p = window.__reactionProbe, t = document.getElementById('transcript');
      document.removeEventListener('pointermove', p.move); document.removeEventListener('pointerdown', p.down); document.removeEventListener('click', p.click);
      t.replaceChildren(...p.saved); t.scrollTop = p.scrollTop; delete window.__reactionProbe; return true; })()`, 'restore sample transcript after reaction measurements');
  }
  report.measurements.reactionActions = measurements;
  const scenes = measurements.scenes;
  check('MSGR-11.132: short incoming and own rows contain Reply and React at full control height with unchanged spacing', scenes.length === 2 && scenes.every((m) =>
    m.reply.h === m.controlSize && m.react.h === m.controlSize && contains(m.reply, { ...m.transcript, y: m.row.y, bottom: m.row.bottom })
    && contains(m.react, { ...m.transcript, y: m.row.y, bottom: m.row.bottom }) && contains(m.row, m.transcript) && contains(m.next, m.transcript)
    && m.row.h === m.baseline.h && m.bubble.h === m.baselineBubble.h && near(m.next.y - m.row.bottom, m.rowGap, 1)
    && m.react.y === m.row.y && m.reply.y === m.row.y && near(m.kind === 'msg' ? m.react.x - m.reply.right : m.reply.x - m.react.right, m.slotGap, 1)
    && near(m.delete.y - m.row.y, m.controlSize + m.slotGap, 1)), scenes);
  check('MSGR-11.132: React receives pointer movement and activation through the hover bridge beside an idle next row', scenes.length === 2 && scenes.every((m) =>
    m.bridge.hovered && m.bridge.pointerEvents === 'auto' && m.hit.react && !m.hit.nextHovered && m.hit.nextReplyPointerEvents === 'none'
    && m.hit.deliveredMove === 'first-react' && m.hit.deliveredDown === 'first-react' && m.hit.deliveredClick === 'first-react'), scenes.map((m) => ({ kind: m.kind, bridge: m.bridge, hit: m.hit })));
  check('MSGR-11.132: idle hidden row actions do not intercept pointer targets', scenes.length === 2 && scenes.every((m) => m.idle.length === 6
    && m.idle.every((a) => a.opacity === '0' && a.pointerEvents === 'none' && !a.hit)), scenes.map((m) => ({ kind: m.kind, idle: m.idle })));
  check('MSGR-11.132: rows without Reply or React keep their height and first or second action slot', measurements.controls.length === 4 && measurements.controls.every((m) =>
    m.row.h === m.baseline.h && m.action.h === scenes[0].controlSize && m.action.y === m.row.y
    && near(m.delete.y - m.row.y, scenes[0].controlSize + scenes[0].slotGap, 1)), measurements.controls);
}

async function main() {
  await app.whenReady();
  let code = 1;
  try {
    await evidenceDir;
    // The image the anchor section loads (build output under dist/renderer, so CSP img-src 'self' admits it); removed below.
    const pixels = Buffer.alloc(anchorImage.width * anchorImage.height * 4, 0x80);
    await writeFile(anchorImageUrl, nativeImage.createFromBitmap(pixels, { width: anchorImage.width, height: anchorImage.height }).toPNG());
    // The production preferences unchanged; backgroundThrottling (not a security preference) only keeps animation frames
    // running if the probe window ends up behind another one, so the frame-checked waits cannot stall.
    // enableLargerThanScreen (macOS) lets the 1600 px measurement run on a smaller display; it is a window-size option only.
    const win = new BrowserWindow({ width: widths[0], height: contentHeight, useContentSize: true, minWidth: 480, minHeight: 480, show: false, enableLargerThanScreen: true,
      webPreferences: { ...windowPreferences(), backgroundThrottling: false } });
    const loaded = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
    await win.loadFile(fileURLToPath(new URL('../../dist/renderer/index.html', import.meta.url)));
    await within(loaded, 20000, 'entrypoint did-finish-load');
    win.showInactive();
    await probe(win);
    await probeTextSize({ check, report, within });
    await probeA11y({ check, report, within }); // MSGR-13.11-DESKTOP: OS text scales, hit targets, reduced motion, the modal Tab trap
    report.sourceDigest = await layoutDigest();
    report.result = report.checks.length > 0 && report.checks.every((c) => c.pass) ? 'pass' : 'fail';
    code = report.result === 'pass' ? 0 : 1;
  } catch (error) {
    check('harness completed', false, String(error && error.message));
  }
  await rm(anchorImageUrl, { force: true });
  await writeEvidence(new URL(reportName(report.platform, report.arch), await evidenceDir), JSON.stringify(report, null, 2) + '\n');
  for (const c of report.checks) process.stdout.write(`${c.pass ? 'ok  ' : 'FAIL'} ${c.name}\n`);
  process.stdout.write(`layout ${report.result}: ${report.checks.filter((c) => c.pass).length}/${report.checks.length}\n`);
  app.exit(code);
}
// Not a top-level await: the entry module must finish evaluating so Electron can emit 'ready'.
main().catch((error) => { process.stderr.write(`layout probe crashed: ${error && error.message}\n`); app.exit(1); });
