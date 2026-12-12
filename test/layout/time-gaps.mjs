// MSGR-34.3-DESKTOP: the transcript's time gaps and separator MEASURED in the production window at 1280 px, in both themes (no
// Electron import at module level: the gate, test/time-gaps-layout.test.mjs, reads the same verdict from the retained measurements).
// The rows are built in #transcript as search.js bubble() builds them (div.msg > div.msg-bubble incoming, div.msg-own outgoing, an
// attachment row with its .msg-file); each row's tier and the day label are the PRODUCTION dist/main/time-gaps.js timeGapRows() over
// the AC3 timeline at a fixed now, and they are placed by the PRODUCTION window.msgrTimeGaps.place(), so the shipped index.html,
// workspace.css, time-gaps.css and time-gaps.js are what is measured. (The probe window has no bridge, so search.js itself cannot run
// here: the end-to-end wiring is test/time-gaps-ui.test.mjs.) Per theme:
//   - gaps: next.top - previous.bottom between consecutive children: 12 px between rows a minute apart, 12 px after 25 minutes (the
//     `wide` tier: the ticket's 12 px, which IS the desktop default), 20 px from the row above to the separator of a pause (> 2 h) and
//     12 px from the separator to its message; #transcript's computed row-gap is 12 px, the value the base workspace.css gives it;
//   - separator: the first message of the conversation has one as the first child; computed text-align center, font-size 12 px,
//     font-weight 600, the muted colour of the theme, and its box is centred in the transcript's content box (align-self: center);
//   - role and aria-label: role separator, aria-label = the text = the production formatter's label.
// One retained screenshot per theme beside the report. Controlled state only; the transcript the probe left is restored afterwards.
import { writeEvidence } from '../evidence-dir.mjs';

export const timeGapsChecks = Object.freeze([
  'MSGR-34.3 AC3: the transcript\'s row gap is the default 12 px; rows 1 minute and 25 minutes apart sit 12 px apart, a pause (more than 2 h) puts 20 px above its separator and 12 px between the separator and its message, in both themes',
  'MSGR-34.3 AC3: every separator is centred text at 12 px, weight 600 in the muted colour of the theme, centred in the transcript, with role separator and an aria-label equal to its text; the first message has one as the first child']);
export const timeGapsShots = (platform, arch) => ['dark', 'light'].map((theme) => `${platform}-${arch}-time-gaps-${theme}.png`);
/** The tokens as Chromium computes them: --color-muted. */
export const timeGapsExpected = Object.freeze({ dark: { muted: 'rgb(155, 167, 166)' }, light: { muted: 'rgb(91, 102, 99)' } });
/** The AC3 timeline: a fixed now (2026-12-10 23:00 local) and four messages (an incoming text, an outgoing text a minute later, an incoming text 25 minutes
 *  after that, an outgoing attachment 3 h 4 min after that). The page rows are these, in order. */
export const timeGapsTimeline = (now = new Date(2026, 11, 10, 23, 0).getTime()) => {
  const t0 = new Date(2026, 11, 10, 13, 40).getTime(), minute = 60_000;
  return { now, rows: [{ kind: 'text', own: false, at: t0 }, { kind: 'text', own: true, at: t0 + minute }, { kind: 'text', own: false, at: t0 + 26 * minute },
    { kind: 'attachment', own: true, at: t0 + 26 * minute + 184 * minute }] };
};

const near = (a, b, tol) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;
/** One theme's measurement judged, clause by clause (all must hold). */
export function timeGapsVerdict(theme, m) {
  const want = timeGapsExpected[theme];
  if (!want || !m || m.theme !== theme || !Array.isArray(m.children)) return { ok: false };
  const kinds = m.children.map((c) => c.kind), gaps = m.gaps;
  const order = JSON.stringify(kinds) === JSON.stringify(['separator', 'row', 'row', 'row', 'separator', 'row']);
  const tiers = JSON.stringify(m.children.map((c) => c.gap ?? null)) === JSON.stringify([null, 'pause', null, 'wide', null, 'pause']);
  const rowGap = m.rowGap === '12px';
  const spacing = Array.isArray(gaps) && gaps.length === 5 && [12, 12, 12, 20, 12].every((g, i) => near(gaps[i], g, 0.5));
  const seps = m.children.filter((c) => c.kind === 'separator');
  const style = seps.length === 2 && seps.every((s) => s.style.textAlign === 'center' && s.style.fontSize === '12px' && s.style.fontWeight === '600' && s.style.color === want.muted
    && near(s.centre, m.contentCentre, 1));
  const named = seps.length === 2 && seps.every((s) => s.role === 'separator' && s.label !== '' && s.aria === s.label && s.noRef === true && s.elements === 0)
    && seps[0].label === m.labels[0] && seps[1].label === m.labels[1];
  return { ok: order && tiers && rowGap && spacing && style && named, order, tiers, rowGap, spacing, style, named };
}

const frames = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))';
/** Builds the rows, places them with the PRODUCTION window.msgrTimeGaps.place(), measures, restores the transcript. `answers` is the
 *  production timeGapRows() output keyed by ref (computed by the probe process, never by the page). */
const measure = (rows, answers) => `(async () => { const t = document.getElementById('transcript'), saved = [...t.childNodes];
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  const rows = ${JSON.stringify(rows)}, answers = ${JSON.stringify(answers)};
  const nodes = rows.map((r, i) => { const body = [el('span', '', r.text), el('span', 'msg-meta', r.meta)]; if (r.kind === 'attachment') body.splice(1, 0, el('span', 'msg-file', 'plan.pdf \\u00b7 120 KB'));
    let node; if (r.own) { node = el('div', 'msg-own'); node.append(...body); } else { node = el('div', 'msg'); const box = el('div', 'msg-bubble'); box.append(...body); node.append(box); }
    node.dataset.messageRef = r.ref; return node; });
  const ordered = window.msgrTimeGaps.place(nodes, answers, t); t.replaceChildren(...ordered);
  await ${frames};
  const cs = (e) => getComputedStyle(e), rect = (e) => e.getBoundingClientRect(), tr = rect(t), tcs = cs(t);
  const left = tr.left + t.clientLeft + parseFloat(tcs.paddingLeft), width = t.clientWidth - parseFloat(tcs.paddingLeft) - parseFloat(tcs.paddingRight);
  const kids = [...t.children];
  const children = kids.map((n) => { const sep = n.className === 'msg-separator', r = rect(n), s = cs(n);
    return { kind: sep ? 'separator' : 'row', gap: n.dataset.gap ?? null, top: r.top, bottom: r.bottom, left: r.left, width: r.width, label: sep ? n.textContent : null,
      aria: sep ? n.getAttribute('aria-label') : null, role: sep ? n.getAttribute('role') : null, noRef: sep ? n.dataset.messageRef === undefined && n.dataset.kind === undefined : null,
      elements: sep ? n.children.length : null, centre: r.left + r.width / 2,
      style: sep ? { textAlign: s.textAlign, fontSize: s.fontSize, fontWeight: s.fontWeight, color: s.color } : null }; });
  const out = { theme: document.documentElement.dataset.theme, rowGap: tcs.rowGap, contentCentre: left + width / 2, children,
    gaps: children.slice(1).map((c, i) => c.top - children[i].bottom), box: { top: tr.top, left: tr.left, width: tr.width, height: tr.height } };
  return out; })()`;
const restore = `(async () => { const t = document.getElementById('transcript'); t.replaceChildren(...(window.__timeGapsSaved ?? [])); delete window.__timeGapsSaved; await ${frames}; return true; })()`;

export async function probeTimeGaps({ win, run, until, check, report, reportsDir }) {
  // Dynamic imports keep this module free of any module-level Electron or dist dependency (the gate imports it too).
  const { timeGapRows, dayTimeLabel } = await import('../../dist/main/time-gaps.js');
  const wc = win.webContents, files = timeGapsShots(report.platform, report.arch), measured = {};
  const { now, rows } = timeGapsTimeline();
  const answers = timeGapRows(rows, null, now).map((a, i) => ({ messageRef: `${(i + 1).toString(16).padStart(32, '0')}`, gapAbove: a.gapAbove, dayLabel: a.dayLabel }));
  const pageRows = rows.map((r, i) => ({ ...r, ref: answers[i].messageRef, text: r.own ? 'Yes, I will print twenty copies.' : 'Can you bring the sign-in sheet?', meta: '13:44' }));
  const labels = answers.filter((a) => a.dayLabel !== '').map((a) => a.dayLabel);
  const before = await run("document.documentElement.getAttribute('data-theme')", 'theme before the time-gaps probe');
  const was = await run(`document.getElementById('conversation-name').textContent`, 'chat open before the time-gaps probe');
  // Opens a chat by its row through the production ui.js (its click handler writes the header from the row's data-*).
  const open = async (title) => { await run(`[...document.querySelectorAll('#chat-rows .chat-row')].find((r) => r.querySelector('.chat-row-name').textContent === ${JSON.stringify(title)}).click(); true`, `open ${title}`);
    await until(`document.getElementById('conversation-name').textContent === ${JSON.stringify(title)}`, `${title} open`); await run(frames, `${title} painted`); };
  await open('Mara Okafor');
  await run("window.__timeGapsSaved = [...document.getElementById('transcript').childNodes]; true", 'transcript saved');
  for (const [i, theme] of ['dark', 'light'].entries()) {
    await run(`(() => { document.documentElement.dataset.theme = '${theme}'; return ${frames}; })()`, `time gaps ${theme} theme painted`);
    measured[theme] = { ...(await run(measure(pageRows, answers), `time gaps ${theme} rows placed and measured`)), labels };
    await writeEvidence(new URL(files[i], reportsDir), (await wc.capturePage()).toPNG());
  }
  await run(restore, 'transcript restored after the time-gaps probe');
  await open(was); // the chat that was open (its pinned banner and header are what the later width sections measure)
  await run(`(() => { const html = document.documentElement; ${before === null ? "html.removeAttribute('data-theme');" : `html.dataset.theme = ${JSON.stringify(before)};`} return ${frames}; })()`, 'theme restored after the time-gaps probe');
  report.measurements.timeGaps = { ...measured, now, expectedLabels: labels, formatter: rows.map((r) => dayTimeLabel(r.at, now)) };
  report.timeGapsScreenshots = files;
  const verdicts = Object.fromEntries(['dark', 'light'].map((theme) => [theme, timeGapsVerdict(theme, measured[theme])]));
  const every = (keys) => ['dark', 'light'].every((theme) => keys.every((k) => verdicts[theme][k] === true));
  check(timeGapsChecks[0], every(['order', 'tiers', 'rowGap', 'spacing']), { verdicts, gaps: { dark: measured.dark.gaps, light: measured.light.gaps }, rowGap: measured.dark.rowGap });
  check(timeGapsChecks[1], every(['style', 'named']), { verdicts, separators: { dark: measured.dark.children.filter((c) => c.kind === 'separator'), light: measured.light.children.filter((c) => c.kind === 'separator') } });
}
