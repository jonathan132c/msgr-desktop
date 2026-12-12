// MSGR-33.8-DESKTOP: the screenshot dot MEASURED in the production window at 1280 px, in both themes (no Electron import here: the gate,
// test/workspace-layout.test.mjs, reads the same verdict from the retained measurements). The rows are the probe's controlled chat rows
// built as chats.js builds them (an aria-hidden avatar, then the PRODUCTION verified-badge.js and shots-dot.js mark() for a flagged DIRECT
// row only: a group that says it allows screenshots wears none); the dot, its paint and its stylesheet are the shipped ones. Per theme:
//   - placement: on the 44 px list avatar the dot box is max(8, 25 %) = 11 px, its top-left equal to the avatar's border box top-left; the
//     row, avatar and text boxes are identical with the dot marked and unmarked (it takes no space); it is not clipped (the avatar's
//     overflow is visible and a point inside the dot hits it); an unflagged row and a flagged group row have none;
//   - paint (MSGR-27.10-DESKTOP: a warn FILL is the warn fade): the computed background image is the resolved --color-warn-fade (warn-1 to
//     warn-2 at 135deg, the same in both themes) and the 2 px ring the resolved --color-bg, and the captured pixel at the dot's centre is the
//     fade's midpoint while the same spot of an unflagged avatar is not;
//   - the other avatars: the conversation header's (opened through production ui.js, then marked by the component as profile.js does) and a
//     group member's avatar in the details column (a controlled row of profile.js's shape) wear the same corner dot at max(8, 25 %) of THEIR size;
//   - the real Chromium accessibility tree (CDP Accessibility.getPartialAXTree): the flagged row's name carries "allows screenshots" and an
//     unflagged avatar is ignored; the dot on the header and on a member row is a named image "Allows screenshots". Inside the chat list's
//     role=option rows Chromium flattens the children into the row's name, which is why the row's label (chats.js) carries the fact.
// One retained screenshot per theme beside the report. Controlled state only; the state the probe left is restored afterwards.
import { writeEvidence } from '../evidence-dir.mjs';

export const shotsDotChecks = Object.freeze([
  'MSGR-33.8 AC3: a flagged direct row\'s 44 px avatar carries ONE dot of max(8 px, 25 %) = 11 px at its top-left corner, taking no space, not clipped; an unflagged row and a flagged group row have none, in both themes',
  'MSGR-33.8 AC3: the dot paints the resolved --color-warn-fade (MSGR-27.10) ringed 2 px in the resolved --color-bg per theme, and the captured pixels agree',
  'MSGR-33.8 AC4: the conversation header\'s avatar and a group member\'s avatar wear the same top-left dot at 25 % of their size (8 px minimum), in both themes',
  'MSGR-33.8 AC3: the real Chromium accessibility tree names the flagged row "allows screenshots", names the header and member dots "Allows screenshots" and leaves an unflagged avatar out']);
export const shotsDotShots = (platform, arch) => ['dark', 'light'].map((theme) => `${platform}-${arch}-shots-dot-${theme}.png`);
/** The tokens as Chromium computes them: the dot's fill (--color-warn-fade, MSGR-27.10-DESKTOP), the fade's midpoint (what the dot's
 * centre pixel shows: halfway between warn-1 #DE2D35 and warn-2 #B01820) and its ring (--color-bg). */
const warnFade = 'linear-gradient(135deg, rgb(222, 45, 53) 0%, rgb(176, 24, 32) 100%)';
export const shotsDotExpected = Object.freeze({
  dark: { image: warnFade, dot: 'rgb(199, 35, 43)', ring: 'rgb(15, 19, 21)' },
  light: { image: warnFade, dot: 'rgb(199, 35, 43)', ring: 'rgb(247, 248, 244)' } });

const close = (a, b, tol) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;
const rgb = (text) => (/^rgb\((\d+), (\d+), (\d+)\)$/.exec(text ?? '') ?? []).slice(1).map(Number);
const dist = (a, b) => (a.length === 3 && b.length === 3 ? Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) : Infinity);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** The dot's box on an avatar: max(8, 25 % of the avatar), its top-left on the avatar's top-left, inside the avatar's own box. */
const cornerDot = (side) => Boolean(side && side.dot && side.dot.count === 1 && close(side.dot.box.w, Math.max(8, side.avatar.w / 4), 0.5) && close(side.dot.box.h, Math.max(8, side.avatar.h / 4), 0.5)
  && close(side.dot.box.x, side.avatar.x, 0.5) && close(side.dot.box.y, side.avatar.y, 0.5));

/** One theme's measurements judged, clause by clause (all must hold). */
export function shotsDotVerdict(theme, m) {
  const want = shotsDotExpected[theme];
  if (!want || !m || m.theme !== theme) return { ok: false };
  const { jonas, dad, family } = m.rows, p = m.paint;
  const placement = Boolean(cornerDot(jonas) && close(jonas.avatar.w, 44, 0.5) && close(jonas.dot.box.w, 11, 0.5) && jonas.flag === 'true'
    && dad.dot.count === 0 && dad.flag === 'false' && family.dot.count === 0 && family.flag === 'false');
  const reflow = same(m.noReflow.marked, m.noReflow.unmarked) && m.noReflow.restored === true;
  const clip = jonas.overflow === 'visible' && jonas.hit.dot === true && dad.hit.dot === false;
  const paint = Boolean(p.image === want.image && p.background === 'rgba(0, 0, 0, 0)' && p.ring.includes(want.ring) && p.ring.includes('2px') && p.position === 'absolute');
  const x = m.pixels;
  const pixels = Boolean(dist(x.centre, rgb(want.dot)) <= 24 && dist(x.dadSpot, rgb(want.dot)) >= 60);
  const others = cornerDot(m.header) && cornerDot(m.member) && m.header.dot.box.w >= 8 && m.member.dot.box.w >= 8;
  return { ok: placement && reflow && clip && paint && pixels && others, placement, reflow, clip, paint, pixels, others };
}
/** The real accessibility tree, judged once (theme independent). */
export function shotsDotAxVerdict(m) {
  const a = m?.ax;
  return Boolean(a && a.row && a.dad && a.header && a.member && /(^|, )allows screenshots(,|$)/i.test(a.row.name)
    && (a.dad.ignored === true || a.dad.name === '')
    && a.header.ignored === false && a.header.name === 'Allows screenshots' && a.member.ignored === false && a.member.name === 'Allows screenshots');
}

const frames = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))';
const rowOf = `(title) => [...document.querySelectorAll('#chat-rows .chat-row')].find((r) => r.querySelector('.chat-row-name').textContent === title)`;
/** Everything the page can say about the rows, the dot and its paint in the CURRENT theme. */
const scan = `(() => { const cs = (el) => getComputedStyle(el);
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
  const rowOf = ${rowOf};
  const side = (title) => { const row = rowOf(title), avatar = row.querySelector('.avatar'), dots = avatar.querySelectorAll('[data-shots-dot]'), a = rect(avatar);
    const dot = dots[0] ?? null, hitAt = dot ? (() => { const d = rect(dot); return document.elementFromPoint(d.x + d.w / 2, d.y + d.h / 2); })() : document.elementFromPoint(a.x + 4, a.y + 4);
    return { row: rect(row), avatar: a, text: rect(row.querySelector('.chat-row-text')), flag: avatar.dataset.shots ?? null, role: avatar.getAttribute('role'), hidden: avatar.getAttribute('aria-hidden'),
      overflow: cs(avatar).overflow, dot: { count: dots.length, box: dot ? rect(dot) : null }, hit: { dot: hitAt?.hasAttribute?.('data-shots-dot') === true } }; };
  const jonas = side('Jonas Reyes'), dad = side('Dad'), family = side('Family'), dot = rowOf('Jonas Reyes').querySelector('[data-shots-dot]'), style = cs(dot);
  return { theme: document.documentElement.dataset.theme, rows: { jonas, dad, family },
    paint: { background: style.backgroundColor, image: style.backgroundImage, ring: style.boxShadow, position: style.position } }; })()`;
/** The same boxes with the dot marked then unmarked (the PRODUCTION mark()), restored at the end. */
const reflow = `(async () => { const row = (${rowOf})('Jonas Reyes'), avatar = row.querySelector('.avatar');
  const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
  const take = () => ({ row: box(row), avatar: box(avatar), text: box(row.querySelector('.chat-row-text')), name: box(row.querySelector('.chat-row-name')), time: box(row.querySelector('.chat-row-time')) });
  const marked = take(); window.msgrShotsDot.mark(avatar, false, 'Jonas Reyes', 'hidden'); await ${frames}; const unmarked = take();
  window.msgrShotsDot.mark(avatar, true, 'Jonas Reyes', 'hidden'); await ${frames};
  return { marked, unmarked, restored: avatar.querySelector('[data-shots-dot]') !== null && avatar.dataset.shots === 'true' }; })()`;
/** The header avatar and a member avatar (a controlled row of profile.js's shape) marked by the production component, measured, then put back. */
const others = `(async () => { const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
  const header = document.getElementById('conversation-avatar'), members = document.getElementById('details-members'), roster = document.getElementById('details-members-section');
  const row = document.createElement('div'); row.className = 'details-row profile-member';
  const member = document.createElement('span'); member.className = 'avatar avatar-sm'; member.setAttribute('aria-hidden', 'true'); member.textContent = 'JR';
  const name = document.createElement('span'); name.textContent = 'Jonas Reyes'; row.append(member, name); members.append(row); roster.hidden = false;
  window.msgrShotsDot.mark(header, true, 'Jonas Reyes', 'img'); window.msgrShotsDot.mark(member, true, 'Jonas Reyes', 'hidden'); await ${frames};
  const side = (avatar) => { const dot = avatar.querySelector('[data-shots-dot]'); return { avatar: rect(avatar), dot: { count: avatar.querySelectorAll('[data-shots-dot]').length, box: dot ? rect(dot) : null } }; };
  return { header: side(header), member: side(member) }; })()`;
const restoreOthers = `(async () => { const header = document.getElementById('conversation-avatar'), members = document.getElementById('details-members');
  window.msgrShotsDot.mark(header, false, 'Jonas Reyes', 'img'); for (const row of [...members.querySelectorAll('.profile-member')]) row.remove();
  document.getElementById('details-members-section').hidden = true; await ${frames}; return true; })()`;

export async function probeShotsDot({ win, run, until, check, report, reportsDir }) {
  const wc = win.webContents, files = shotsDotShots(report.platform, report.arch), measured = {};
  // Opens a chat by its row, through the production ui.js (its click handler writes the header from the row's data-*).
  const open = async (title) => { await run(`(${rowOf})(${JSON.stringify(title)}).click(); true`, `open ${title}`);
    await until(`document.getElementById('conversation-name').textContent === ${JSON.stringify(title)}`, `${title} open`); await run(frames, `${title} painted`); };
  // The window capture: BGRA on every platform Electron runs on (read from a calibration swatch, not assumed), one sample per page point.
  const capture = async (r) => { const x = Math.floor(r.x) - 8, y = Math.floor(r.y) - 8, rect = { x, y, width: Math.ceil(r.w) + 24, height: Math.ceil(r.h) + 24 };
    const bitmap = (await wc.capturePage(rect)).toBitmap(), scale = Math.sqrt(bitmap.length / 4 / (rect.width * rect.height)), w = Math.round(rect.width * scale);
    return { at: (cx, cy) => { const o = (Math.floor((cy - y) * scale) * w + Math.floor((cx - x) * scale)) * 4; return [bitmap[o], bitmap[o + 1], bitmap[o + 2]]; } }; };
  const before = await run("document.documentElement.getAttribute('data-theme')", 'theme before the shots-dot probe');
  const was = await run(`document.getElementById('conversation-name').textContent`, 'chat open before the shots-dot probe');
  // chats.js names the row for the fact too (a role=option row flattens its children into its own name): the controlled flagged row does likewise.
  await run(`(${rowOf})('Jonas Reyes').setAttribute('aria-label', 'Jonas Reyes, allows screenshots, Yesterday'); true`, 'flagged row labelled');
  await open('Jonas Reyes');
  for (const [i, theme] of ['dark', 'light'].entries()) {
    await run(`(() => { document.documentElement.dataset.theme = '${theme}'; return ${frames}; })()`, `shots dot ${theme} theme painted`);
    const m = { ...(await run(scan, `shots dot ${theme} scan`)) };
    m.noReflow = await run(reflow, `shots dot ${theme} marked / unmarked`);
    Object.assign(m, await run(others, `shots dot ${theme} header and member`));
    await run(`(() => { const s = document.createElement('div'); s.id = '__swatch'; s.style.cssText = 'position:fixed;left:40px;top:40px;width:8px;height:8px;background:rgb(200,100,50);z-index:99999'; document.body.append(s); return ${frames}; })()`, 'swatch painted');
    const swatch = await capture({ x: 40, y: 40, w: 8, h: 8 }), seen = swatch.at(42, 42);
    await run("document.getElementById('__swatch').remove(); true", 'swatch removed');
    const order = seen[0] === 50 && seen[2] === 200 ? 'bgra' : seen[0] === 200 && seen[2] === 50 ? 'rgba' : null;
    const px = (shot, cx, cy) => { const v = shot.at(cx, cy); return order === 'bgra' ? [v[2], v[1], v[0]] : v; };
    const { avatar, dot } = m.rows.jonas, dadAvatar = m.rows.dad.avatar;
    const shot = await capture(avatar), dadShot = await capture(dadAvatar);
    m.pixels = { order, centre: px(shot, dot.box.x + dot.box.w / 2, dot.box.y + dot.box.h / 2), dadSpot: px(dadShot, dadAvatar.x + dot.box.w / 2, dadAvatar.y + dot.box.h / 2) };
    measured[theme] = m;
    await writeEvidence(new URL(files[i], reportsDir), (await wc.capturePage()).toPNG());
    await run(restoreOthers, `shots dot ${theme} header and member restored`);
  }
  // The real accessibility tree (the header and member dots are marked again just for it).
  const dbg = wc.debugger;
  await run(others, 'shots dot header and member for the accessibility tree');
  try {
    dbg.attach('1.3');
    await dbg.sendCommand('DOM.enable'); await dbg.sendCommand('Accessibility.enable');
    const { root } = await dbg.sendCommand('DOM.getDocument', { depth: 0 });
    const ax = async (selector) => {
      const { nodeId } = await dbg.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector });
      const { nodes } = await dbg.sendCommand('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
      const n = nodes[0] ?? {};
      return { ignored: n.ignored === true, role: n.role?.value ?? null, name: n.name?.value ?? '' };
    };
    const nth = (title) => `#chat-rows .chat-row:nth-child(${[...['Tenants Union', 'Mara Okafor', 'Note to Self', 'Dad', 'Family', 'Jonas Reyes', 'Priya Lal']].indexOf(title) + 1})`;
    measured.ax = { row: await ax(nth('Jonas Reyes')), dad: await ax(`${nth('Dad')} .avatar`),
      header: await ax('#conversation-avatar [data-shots-dot]'), member: await ax('#details-members .profile-member [data-shots-dot]') };
  } finally { if (dbg.isAttached()) dbg.detach(); }
  await run(restoreOthers, 'shots dot header and member restored after the accessibility tree');
  report.measurements.shotsDot = measured; report.shotsDotScreenshots = files;
  // Put the probe's state back: the chat that was open, the theme it started in, the row's own label.
  await run(`(${rowOf})('Jonas Reyes').removeAttribute('aria-label'); true`, 'flagged row label removed');
  await open(was);
  await run(`(() => { const html = document.documentElement; ${before === null ? "html.removeAttribute('data-theme');" : `html.dataset.theme = ${JSON.stringify(before)};`} return ${frames}; })()`, 'theme restored after the shots-dot probe');
  const verdicts = Object.fromEntries(['dark', 'light'].map((theme) => [theme, shotsDotVerdict(theme, measured[theme])]));
  const every = (key) => ['dark', 'light'].every((theme) => verdicts[theme][key] === true);
  check(shotsDotChecks[0], every('placement') && every('reflow') && every('clip'), { verdicts, rows: { dark: measured.dark.rows, light: measured.light.rows } });
  check(shotsDotChecks[1], every('paint') && every('pixels'), { verdicts, paint: { dark: measured.dark.paint, light: measured.light.paint }, pixels: { dark: measured.dark.pixels, light: measured.light.pixels } });
  check(shotsDotChecks[2], every('others'), { header: { dark: measured.dark.header, light: measured.light.header }, member: { dark: measured.dark.member, light: measured.light.member } });
  check(shotsDotChecks[3], shotsDotAxVerdict(measured), measured.ax);
}
