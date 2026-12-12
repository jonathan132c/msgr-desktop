// MSGR-30.3-DESKTOP: the verified badge MEASURED in the production window at 1280 px, in both themes (no Electron import here:
// the gate, test/workspace-layout.test.mjs, reads the same verdict from the retained measurements). The rows are the probe's
// controlled chat rows built as chats.js builds them (an aria-hidden avatar, then the PRODUCTION verified-badge.js mark() for a verified
// DIRECT row only); the badge, its paint and its stylesheet are the shipped ones. Per theme:
//   - placement: the badge box is 16 px, 5 px beyond the 44 px avatar's right and bottom edge; the row, avatar and text boxes are
//     identical with the badge marked and unmarked (it takes no space); a point just beyond the avatar's corner hits the seal (the avatar
//     does not clip it); an unverified row has no badge;
//   - paint: the seal's computed fill is the gradient whose stops resolve to accent-1 / accent-2, its ring is the page background at
//     stroke 3 painted under the fill, the check is on-accent at 2.4 with round caps (computed style, per theme);
//   - pixels: the window is captured and a point inside the seal is the gradient's interpolation, the check's vertex is nearer
//     on-accent than the seal, the ring over the avatar is nearer the background than the avatar's tint, and the same spot of an
//     unverified avatar is just its tint;
//   - names beside the person: the conversation header's badge (opened through production ui.js: Mara) and the contact profile's title
//     badge (a controlled data-screen=profile) are as tall as the name's line (1lh) and 6 px from it; a group's header shows none;
//   - the real Chromium accessibility tree (CDP Accessibility.getPartialAXTree) for a verified and an unverified avatar.
// One retained screenshot per theme beside the report. Controlled state only; the state the probe left is restored afterwards.
import { writeEvidence } from '../evidence-dir.mjs';

export const verifiedBadgeChecks = Object.freeze([
  'MSGR-30.3 AC1: a verified direct row\'s avatar carries a 16 px badge 5 px beyond its bottom-right corner (44 px avatar), taking no space, not clipped; an unverified row has none, in both themes',
  'MSGR-30.3 AC1: the badge paints the artboard\'s seal (the accent fade, ringed in the background), on-accent check and weights, resolved per theme, and the captured pixels agree',
  'MSGR-30.3 AC3: the conversation header\'s and the contact profile title\'s badge are the name\'s line height (1lh) and 6 px from the name, in both themes',
  'MSGR-30.3 AC4: a group\'s header shows no badge even when its row says verified',
  'MSGR-30.3 AC5: the real Chromium accessibility tree names a verified avatar "<name>, verified" and leaves an unverified one out']);
export const verifiedBadgeShots = (platform, arch) => ['dark', 'light'].map((theme) => `${platform}-${arch}-verified-badge-${theme}.png`);
/** The tokens as Chromium computes them: the fade stops (accent-1 / accent-2), the ring (--color-bg), the check (--color-on-accent). */
export const verifiedBadgeExpected = Object.freeze({
  dark: { stops: ['rgb(255, 255, 255)', 'rgb(205, 211, 207)'], ring: 'rgb(15, 19, 21)', check: 'rgb(15, 19, 21)' },
  light: { stops: ['rgb(46, 53, 57)', 'rgb(11, 15, 17)'], ring: 'rgb(247, 248, 244)', check: 'rgb(255, 255, 255)' } });

const close = (a, b, tol) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;
const rgb = (text) => (/^rgb\((\d+), (\d+), (\d+)\)$/.exec(text ?? '') ?? []).slice(1).map(Number);
const dist = (a, b) => (a.length === 3 && b.length === 3 ? Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) : Infinity);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** The gradient's colour at bounding-box position t (0..1) between two stops, as Chromium blends sRGB. */
const lerp = (from, to, t) => from.map((v, i) => v + (to[i] - v) * t);
/** One theme's name-beside-person measurement judged: the badge is the name's line height, 6 px beyond it, on its line. */
const besideName = (b) => Boolean(b && b.shown && b.badge && close(b.badge.h, b.name.h, 0.5) && close(b.badge.w, b.name.h, 0.5) && close(b.badge.x - b.name.right, 6, 0.5)
  && close(b.badge.y + b.badge.h / 2, b.name.y + b.name.h / 2, 0.5));

/** One theme's row measurements judged, clause by clause (all must hold). */
export function verifiedBadgeVerdict(theme, m) {
  const want = verifiedBadgeExpected[theme];
  if (!want || !m || m.theme !== theme) return { ok: false };
  const { mara, dad } = m.rows, p = m.paint;
  const placement = Boolean(mara.badge && close(mara.badge.w, 16, 0.5) && close(mara.badge.h, 16, 0.5) && close(mara.avatar.w, 44, 0.5) && close(mara.avatar.h, 44, 0.5)
    && close(mara.badge.right - mara.avatar.right, 5, 0.5) && close(mara.badge.bottom - mara.avatar.bottom, 5, 0.5) && mara.flag === 'true'
    && dad.badge === null && dad.flag === 'false');
  const reflow = same(m.noReflow.marked, m.noReflow.unmarked) && m.noReflow.restored === true;
  const clip = mara.hit.seal === true && mara.overflow === 'visible' && dad.hit.seal === false;
  const paint = Boolean(p.seal.fill.replace(/"/g, '') === 'url(#verified-fade)' && p.seal.stroke === want.ring && p.seal.strokeWidth === '3px' && p.seal.paintOrder === 'stroke'
    && p.check.fill === 'none' && p.check.stroke === want.check && p.check.strokeWidth === '2.4px' && p.check.cap === 'round' && p.check.join === 'round' && same(p.stops, want.stops));
  const x = m.pixels, expectedSeal = lerp(rgb(want.stops[0]), rgb(want.stops[1]), x.t);
  const pixels = Boolean(x.order && dist(x.seal, expectedSeal) <= 24 && dist(x.check, rgb(want.check)) < dist(x.check, x.seal)
    && dist(x.ring, rgb(want.ring)) < dist(x.ring, x.tint) && dist(x.dadSpot, x.dadTint) <= 6 && dist(x.maraSpot, x.tint) >= 30);
  const header = besideName(m.header), profile = besideName(m.profile);
  return { ok: placement && reflow && clip && paint && pixels && header && profile, placement, reflow, clip, paint, pixels, header, profile };
}
/** The group header and the real accessibility tree, judged once (theme independent). */
export function verifiedBadgeGroupVerdict(m) { return Boolean(m && m.group && m.group.hostShown === false && m.group.badges === 1); }
export function verifiedBadgeAxVerdict(m) {
  const a = m?.ax;
  return Boolean(a && a.mara && a.dad && a.mara.ignored === false && a.mara.name === 'Mara Okafor, verified' && /verified/i.test(a.mara.name) && (a.dad.ignored === true || a.dad.name === ''));
}

const frames = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))';
/** Everything the page can say about the rows, the badge and its paint in the CURRENT theme. */
const scan = `(() => { const cs = (el) => getComputedStyle(el), q = (s) => document.querySelector(s);
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
  const rowOf = (title) => [...document.querySelectorAll('#chat-rows .chat-row')].find((r) => r.querySelector('.chat-row-name').textContent === title);
  const side = (title) => { const row = rowOf(title), avatar = row.querySelector('.avatar'), badge = avatar.querySelector('[data-verified-badge]'), a = rect(avatar);
    const hit = document.elementFromPoint(a.right + 1, a.bottom + 1), seal = hit?.classList?.contains('verified-seal') === true;
    return { row: rect(row), avatar: a, text: rect(row.querySelector('.chat-row-text')), badge: badge ? rect(badge) : null, flag: avatar.dataset.verified ?? null,
      role: avatar.getAttribute('role'), hidden: avatar.getAttribute('aria-hidden'), label: avatar.getAttribute('aria-label'), overflow: cs(avatar).overflow, hit: { seal } }; };
  const mara = side('Mara Okafor'), dad = side('Dad'), badge = rowOf('Mara Okafor').querySelector('.avatar [data-verified-badge]');
  const sealNode = badge.querySelector('.verified-seal'), checkNode = badge.querySelector('.verified-check'), bb = sealNode.getBBox();
  return { theme: document.documentElement.dataset.theme, rows: { mara, dad },
    paint: { seal: { fill: cs(sealNode).fill, stroke: cs(sealNode).stroke, strokeWidth: cs(sealNode).strokeWidth, paintOrder: cs(sealNode).paintOrder },
      check: { fill: cs(checkNode).fill, stroke: cs(checkNode).stroke, strokeWidth: cs(checkNode).strokeWidth, cap: cs(checkNode).strokeLinecap, join: cs(checkNode).strokeLinejoin },
      stops: [...document.querySelectorAll('#verified-fade stop')].map((s) => cs(s).stopColor), bbox: { x: bb.x, y: bb.y, w: bb.width, h: bb.height } } }; })()`;
/** The same boxes with the badge marked then unmarked (the PRODUCTION mark()), restored at the end. */
const reflow = `(async () => { const rowOf = (title) => [...document.querySelectorAll('#chat-rows .chat-row')].find((r) => r.querySelector('.chat-row-name').textContent === title);
  const row = rowOf('Mara Okafor'), avatar = row.querySelector('.avatar');
  const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
  const take = () => ({ row: box(row), avatar: box(avatar), text: box(row.querySelector('.chat-row-text')), name: box(row.querySelector('.chat-row-name')), time: box(row.querySelector('.chat-row-time')) });
  const marked = take(); window.msgrVerifiedBadge.mark(avatar, false, 'Mara Okafor'); await ${frames}; const unmarked = take();
  window.msgrVerifiedBadge.mark(avatar, true, 'Mara Okafor'); await ${frames};
  return { marked, unmarked, restored: avatar.querySelector('[data-verified-badge]') !== null && avatar.dataset.verified === 'true' }; })()`;
/** The name-beside-badge boxes of the conversation header (Mara opened through ui.js). */
const header = `(() => { const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
  const host = document.getElementById('conversation-verified'), badge = host.querySelector('[data-verified-badge]'), name = document.getElementById('conversation-name');
  return { shown: getComputedStyle(host).display !== 'none' && host.getBoundingClientRect().width > 0, name: rect(name), badge: badge ? rect(badge) : null,
    nameLine: getComputedStyle(name).lineHeight }; })()`;
/** The contact profile's title with its controlled screen shown, measured, then put back. */
const profile = `(async () => { const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
  const details = document.getElementById('details'), panel = document.getElementById('contact-profile'), host = document.getElementById('contact-profile-verified'), name = document.getElementById('contact-profile-name');
  const was = { screen: details.dataset.screen ?? null, panel: panel.hidden, host: host.hidden, name: name.textContent };
  details.dataset.screen = 'profile'; panel.hidden = false; host.hidden = false; name.textContent = 'Mara Okafor'; await ${frames};
  const badge = host.querySelector('[data-verified-badge]'), out = { shown: getComputedStyle(host).display !== 'none' && host.getBoundingClientRect().width > 0, name: rect(name), badge: badge ? rect(badge) : null };
  if (was.screen === null) delete details.dataset.screen; else details.dataset.screen = was.screen;
  panel.hidden = was.panel; host.hidden = was.host; name.textContent = was.name; await ${frames}; return out; })()`;

export async function probeVerifiedBadge({ win, run, until, check, report, reportsDir }) {
  const wc = win.webContents, files = verifiedBadgeShots(report.platform, report.arch), measured = {};
  const row = (n) => `#chat-rows .chat-row:nth-child(${n})`;
  // Opens a chat by its row, through the production ui.js (its click handler writes the header from the row's data-*).
  const open = async (title) => { await run(`[...document.querySelectorAll('#chat-rows .chat-row')].find((r) => r.querySelector('.chat-row-name').textContent === ${JSON.stringify(title)}).click(); true`, `open ${title}`);
    await until(`document.getElementById('conversation-name').textContent === ${JSON.stringify(title)}`, `${title} open`); await run(frames, `${title} painted`); };
  // The window capture: BGRA on every platform Electron runs on (read from a calibration swatch, not assumed), one sample per page point.
  const capture = async (r) => { const x = Math.floor(r.x) - 8, y = Math.floor(r.y) - 8, rect = { x, y, width: Math.ceil(r.w) + 24, height: Math.ceil(r.h) + 24 };
    const bitmap = (await wc.capturePage(rect)).toBitmap(), scale = Math.sqrt(bitmap.length / 4 / (rect.width * rect.height)), w = Math.round(rect.width * scale);
    return { at: (cx, cy) => { const o = (Math.floor((cy - y) * scale) * w + Math.floor((cx - x) * scale)) * 4; return [bitmap[o], bitmap[o + 1], bitmap[o + 2]]; } }; };
  const before = await run("document.documentElement.getAttribute('data-theme')", 'theme before the verified-badge probe');
  const was = await run(`document.getElementById('conversation-name').textContent`, 'chat open before the verified-badge probe');
  await open('Mara Okafor');
  for (const [i, theme] of ['dark', 'light'].entries()) {
    await run(`(() => { document.documentElement.dataset.theme = '${theme}'; return ${frames}; })()`, `verified badge ${theme} theme painted`);
    const m = { ...(await run(scan, `verified badge ${theme} scan`)) };
    m.noReflow = await run(reflow, `verified badge ${theme} marked / unmarked`);
    m.header = await run(header, `verified badge ${theme} header`);
    m.profile = await run(profile, `verified badge ${theme} contact profile title`);
    // Pixels: a calibration swatch of a known asymmetric colour tells the capture's channel order, then the five samples.
    await run(`(() => { const s = document.createElement('div'); s.id = '__swatch'; s.style.cssText = 'position:fixed;left:40px;top:40px;width:8px;height:8px;background:rgb(200,100,50);z-index:99999'; document.body.append(s); return ${frames}; })()`, 'swatch painted');
    const swatch = await capture({ x: 40, y: 40, w: 8, h: 8 }), seen = swatch.at(42, 42);
    await run("document.getElementById('__swatch').remove(); true", 'swatch removed');
    const order = seen[0] === 50 && seen[2] === 200 ? 'bgra' : seen[0] === 200 && seen[2] === 50 ? 'rgba' : null;
    const px = (shot, cx, cy) => { const v = shot.at(cx, cy); return order === 'bgra' ? [v[2], v[1], v[0]] : v; };
    const { avatar, badge } = m.rows.mara, dadAvatar = m.rows.dad.avatar, s = badge.w / 24, bb = m.paint.bbox;
    const point = (ux, uy) => [badge.x + ux * s, badge.y + uy * s];
    const shot = await capture(avatar), dadShot = await capture(dadAvatar);
    // The ring: half a pixel outside the seal's left edge (x about 1.98 units at mid-height), over the avatar, inside the 1 px ring.
    const [sealAt, checkAt, ringAt] = [point(12, 5), point(10.6, 15.3), [badge.x + 1.98 * s - 0.5, badge.y + 12 * s]];
    const t = ((12 - bb.x) / bb.w + (5 - bb.y) / bb.h) / 2;
    m.pixels = { order, t, seal: px(shot, ...sealAt), check: px(shot, ...checkAt), ring: px(shot, ...ringAt), tint: px(shot, avatar.x + 8, avatar.y + 8),
      maraSpot: px(shot, avatar.right - 6, avatar.bottom - 6), dadSpot: px(dadShot, dadAvatar.right - 6, dadAvatar.bottom - 6), dadTint: px(dadShot, dadAvatar.x + 8, dadAvatar.y + 8) };
    measured[theme] = m;
    await writeEvidence(new URL(files[i], reportsDir), (await wc.capturePage()).toPNG());
  }
  // A group's header (Tenants Union says verified: the renderer must not show it).
  await open('Tenants Union');
  measured.group = await run(`(() => { const host = document.getElementById('conversation-verified'); return { hostShown: getComputedStyle(host).display !== 'none' && host.getBoundingClientRect().width > 0,
    flag: document.querySelector(${JSON.stringify(row(1))}).dataset.verified, badges: host.querySelectorAll('[data-verified-badge]').length }; })()`, 'group header');
  // The real accessibility tree.
  const dbg = wc.debugger;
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
    measured.ax = { mara: await ax(`${row(2)} .avatar`), dad: await ax(`${row(4)} .avatar`) };
  } finally { if (dbg.isAttached()) dbg.detach(); }
  report.measurements.verifiedBadge = measured; report.verifiedBadgeScreenshots = files;
  // Put the probe's state back: the chat that was open, the theme it started in.
  await open(was);
  await run(`(() => { const html = document.documentElement; ${before === null ? "html.removeAttribute('data-theme');" : `html.dataset.theme = ${JSON.stringify(before)};`} return ${frames}; })()`, 'theme restored after the verified-badge probe');
  const verdicts = Object.fromEntries(['dark', 'light'].map((theme) => [theme, verifiedBadgeVerdict(theme, measured[theme])]));
  const every = (key) => ['dark', 'light'].every((theme) => verdicts[theme][key] === true);
  check(verifiedBadgeChecks[0], every('placement') && every('reflow') && every('clip'), { verdicts, rows: { dark: measured.dark.rows, light: measured.light.rows } });
  check(verifiedBadgeChecks[1], every('paint') && every('pixels'), { verdicts, paint: { dark: measured.dark.paint, light: measured.light.paint }, pixels: { dark: measured.dark.pixels, light: measured.light.pixels } });
  check(verifiedBadgeChecks[2], every('header') && every('profile'), { header: { dark: measured.dark.header, light: measured.light.header }, profile: { dark: measured.dark.profile, light: measured.light.profile } });
  check(verifiedBadgeChecks[3], verifiedBadgeGroupVerdict(measured), measured.group);
  check(verifiedBadgeChecks[4], verifiedBadgeAxVerdict(measured), measured.ax);
}
