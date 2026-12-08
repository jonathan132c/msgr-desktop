// MSGR-27.16-DESKTOP: the accent fade MEASURED in the production window at 1280 px, in both themes: the New message button,
// the sent bubble and an unread badge AT REST (no hover, no press, no entrance animation), each one's computed
// background-image against --color-accent-fade resolved in the same document and pinned to the ticket's values, its text
// against on-accent and the bubble's meta against on-accent-muted. Retains one screenshot per theme (the ticket's AC7) beside
// the report. Controlled state only: this window has no bridge, so New message's linked-state enable (chats.js) is written
// as controlled state, as the probe writes the linked signal. No Electron import here: the gate reads the verdict too.
import { writeEvidence } from '../evidence-dir.mjs';

export const accentFadeCheck = 'MSGR-27.16: at rest in both themes the New message button, the sent bubble and an unread badge paint the 135-degree accent fade (accent-1 to accent-2) with on-accent text and on-accent-muted bubble meta';
export const accentFadeShots = (platform, arch) => ['dark', 'light'].map((theme) => `${platform}-${arch}-accent-fade-${theme}.png`);
/** The ticket's values as Chromium computes them: dark #FFFFFF -> #CDD3CF with #0F1315 text, light #2E3539 -> #0B0F11 with #FFFFFF. */
export const accentFadeExpected = Object.freeze({
  dark: { image: 'linear-gradient(135deg, rgb(255, 255, 255) 0%, rgb(205, 211, 207) 100%)', ink: 'rgb(15, 19, 21)', meta: 'rgb(74, 83, 88)' },
  light: { image: 'linear-gradient(135deg, rgb(46, 53, 57) 0%, rgb(11, 15, 17) 100%)', ink: 'rgb(255, 255, 255)', meta: 'rgb(201, 207, 203)' } });

/** One theme's measurement judged; the probe's check and the gate (test/workspace-layout.test.mjs) both use it. */
export function accentFadeVerdict(theme, m) {
  const want = accentFadeExpected[theme];
  return Boolean(want && m && m.fade === want.image && m.onAccent === want.ink && m.onAccentMuted === want.meta
    && [m.newMessage, m.bubble, m.badge].every((s) => s && s.shown && !s.disabled && s.image === want.image && s.ink === want.ink)
    && m.bubble.meta === want.meta);
}

const measure = `(() => { const cs = (el) => getComputedStyle(el), probe = document.createElement('span'); document.body.append(probe);
  probe.style.backgroundImage = 'var(--color-accent-fade)'; probe.style.color = 'var(--color-on-accent)';
  const fade = cs(probe).backgroundImage, onAccent = cs(probe).color;
  probe.style.color = 'var(--color-on-accent-muted)'; const onAccentMuted = cs(probe).color; probe.remove();
  const surface = (el) => { const r = el.getBoundingClientRect(), s = cs(el);
    return { shown: s.display !== 'none' && r.width > 0 && r.height > 0, disabled: el.disabled === true, image: s.backgroundImage, ink: s.color,
      w: Math.round(r.width), h: Math.round(r.height), animation: s.animationName }; };
  const bubble = document.querySelector('#transcript .msg-own'), badge = [...document.querySelectorAll('#chat-rows .chat-row-badge')].find((b) => !b.hidden);
  return { theme: document.documentElement.dataset.theme, fade, onAccent, onAccentMuted, newMessage: surface(document.getElementById('new-message')),
    bubble: { ...surface(bubble), meta: cs(bubble.querySelector('.msg-meta')).color }, badge: surface(badge) }; })()`;

export async function probeAccentFade({ win, run, check, report, reportsDir }) {
  const before = await run("document.documentElement.getAttribute('data-theme')", 'theme before the accent-fade shots');
  const disabled = await run("(() => { const b = document.getElementById('new-message'), was = b.disabled; b.disabled = false; return was; })()",
    'New message enabled (the linked state chats.js writes)');
  const files = accentFadeShots(report.platform, report.arch), measured = {};
  for (const [i, theme] of ['dark', 'light'].entries()) {
    // The capture waits for two frames painted after the theme switch, or it can repeat the previous theme's frame.
    await run(`(() => { document.documentElement.dataset.theme = '${theme}';
      return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))); })()`, `accent-fade ${theme} theme painted`);
    measured[theme] = await run(measure, `accent-fade ${theme} computed paint`);
    const image = await win.webContents.capturePage(); await writeEvidence(new URL(files[i], reportsDir), image.toPNG());
  }
  report.measurements.accentFade = measured; report.accentFadeScreenshots = files;
  await run(`(() => { const html = document.documentElement; document.getElementById('new-message').disabled = ${disabled === true}; ${before === null ? "html.removeAttribute('data-theme');" : `html.dataset.theme = ${JSON.stringify(before)};`}
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))); })()`, 'theme restored after the accent-fade shots');
  check(accentFadeCheck, ['dark', 'light'].every((theme) => accentFadeVerdict(theme, measured[theme])), measured);
}
