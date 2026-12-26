// Workspace layout evidence contract (MSGR-13.1-DESKTOP), shared by the Electron layout probe (test/layout/probe.mjs,
// `npm run layout`) and the gate (test/workspace-layout.test.mjs), the same split as test/probe/evidence.mjs: `npm run
// check` cannot boot Electron, so it verifies the RETAINED per-OS report the probe wrote, stamped with a digest over every
// source that decides the measured layout. Change one without re-running `npm run layout` and the gate goes red.
// No Electron import here: the gate runs under plain node.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { accentFadeCheck } from './accent-fade.mjs';
import { callCardCheck, callPlaceCheck } from './call-place.mjs';
import { callVideoChecks } from './call-video.mjs';
import { callWindowChecks } from './call-window.mjs';
import { linkWidthChecks } from './link-width.mjs';
import { myStoryChecks } from './my-story.mjs';
import { pressCheck, pressMotionCheck } from './press.mjs';
import { ariaDisabledPressCheck, disabledPressCheck, neutralFadeCheck, recvBubbleCheck, rowPressCheck } from './neutral-fade.mjs';
import { storyComposeChecks, storyGroupsChecks, storyListsChecks, storyTabsChecks } from './story-compose.mjs';
import { toastChecks } from './toasts.mjs';
import { shotsDotChecks } from './shots-dot.mjs';
import { verifiedBadgeChecks } from './verified-badge.mjs';
import { timeGapsChecks } from './time-gaps.mjs';
import { warnFadeCheck } from './warn-fade.mjs';
import { storyViewerChecks } from './stories-viewer.mjs';
import { viewOnceChecks } from './view-once.mjs';
import { appLockChecks } from './app-lock.mjs';
import { notificationSettingsChecks } from './notification-settings.mjs';
import { chatMuteChecks } from './chat-mute.mjs';
import { backgroundChecks } from './background.mjs';
import { shortcutChecks } from './shortcuts.mjs';
import { windowProtectionChecks } from './window-protection.mjs';

// MSGR-13.2-DESKTOP re-ran the probe with the chat list's row states (badges, Pinned label, draft preview) and chats.js;
// MSGR-13.3-DESKTOP with the typed search field, the in-chat search bar and the found-message highlight; MSGR-13.8-DESKTOP
// with the multi-chat columns measured at 1600 px (limit 4) and 1599 px (limit 3); MSGR-13.10-DESKTOP with the transcript
// position measured before/after composer growth, a resize, an image load and multi-chat relayout (test/layout/anchor.mjs);
// MSGR-13.4-DESKTOP with the chat-folder tab strip (the design's All | Work | Family | Unread pills) and folders.js;
// MSGR-13.6-DESKTOP with the message-request summary row as a button, the (closed) requests panel markup and requests.js;
// MSGR-14.1-DESKTOP with the real multi-line composer field (compose.js) measured at one line and grown;
// MSGR-11.132-DESKTOP with short Reply/React rows, hover-bridge pointer delivery and unaffected single-slot controls;
// MSGR-23.4-DESKTOP with the Stories column (360 px beside the rail, the 44 px Story settings button) opened through ui.js;
// MSGR-21.3-DESKTOP with a sent and a received row's entrance (the message-motion keyframes) in the anchor section;
// MSGR-11.77-DESKTOP with a 256-character folder pill and the open chat-row menu over the rows (two checks after the strip's);
// MSGR-11.59-DESKTOP with the link screen's 980 px content width measured before linking (test/layout/link-width.mjs);
// MSGR-27.16-DESKTOP with the monochrome accent and its fade: the fills measured as background-image, and the New message
// button, sent bubble and unread badge at rest in both themes with their screenshots (test/layout/accent-fade.mjs);
// MSGR-27.3-DESKTOP with the shared press style held by real mouse / Space / Enter input on six controls in both themes, the
// reduced-motion form and the held accent button's screenshots (test/layout/press.mjs);
// MSGR-23.20-DESKTOP with New story opened, typed into and closed by real input in the Stories view (test/layout/story-compose.mjs);
// MSGR-23.22-DESKTOP with a custom-list row and the New custom list dialog rendered by the production script from a controlled bridge and
// measured by real input (the same file, probeStoryLists);
// MSGR-6.11-DESKTOP with a group chat's incoming rows and their author line measured in both themes (text-size.mjs authorScan);
// MSGR-30.3-DESKTOP with the verified badge on a verified direct row's avatar, in the header and in the contact profile's title
// measured in both themes (boxes, computed paint, captured pixels, the real accessibility tree; test/layout/verified-badge.mjs).
// MSGR-33.8-DESKTOP with the screenshot dot on a flagged direct row's 44 px avatar (and the header's and a member's), measured in both
// themes (boxes, computed paint, captured pixels, the real accessibility tree; test/layout/shots-dot.mjs).
// MSGR-34.3-DESKTOP with the transcript's time gaps: the gaps between rows (12 px default and wide, 20 px above a separator) and the
// separator's computed style, measured in both themes over rows placed by the production time-gaps.js (test/layout/time-gaps.mjs).
// MSGR-23.19-DESKTOP with two text stories posted through New story by real input and the My story row's ring, plus badge, preview and
// click targets measured before and after, from a controlled bridge (test/layout/my-story.mjs).
// MSGR-27.10-DESKTOP with the folder delete confirmation's warn-fade Delete button and the folder menu's flat-warn Delete text measured
// in both themes with their screenshots (test/layout/warn-fade.mjs).
// MSGR-11.256-DESKTOP with the received bubble's recv fade (explicit and System under each OS scheme) and an aria-disabled voice action's
// recv-muted ink measured in both themes (test/layout/neutral-fade.mjs recvBubbleCheck);
// MSGR-15.9-DESKTOP with the header's Call control measured at the media-leg launcher's window size (test/layout/call-place.mjs).
// MSGR-15.11-DESKTOP with the call's own window: the production controller over the production factory (open / minimize / restore / close counted in real
// Electron), its warn-fade Leave and pressed Mute in both themes, its accessibility tree and the workspace's return banner (test/layout/call-window.mjs).
export const ticket = 'MSGR-15.9-DESKTOP';
export const repoRoot = new URL('../../', import.meta.url);
export const reportsDir = new URL('reports/', import.meta.url);
export const reportName = (platform, arch) => `${platform}-${arch}.json`;
export const shotName = (platform, arch, width) => `${platform}-${arch}-${width}.png`;
/** Window content widths measured: a true four-column workspace, the slide-over band and the stacked band; then the
 * multi-chat limit on both sides of its 1600 px breakpoint. */
export const widths = Object.freeze([1280, 800, 600, 1600, 1599]);
export const contentHeight = 800;
/** "About 320 / about 300 px": the design's flex basis, so the gate allows +-16 px; the rail is fixed (+-1 px). */
/** MSGR-13.10-DESKTOP: a kept anchor may move at most 1 px (sub-pixel layout rounding). */
export const tolerance = Object.freeze({ rail: 1, column: 16, edge: 2, anchor: 1 });

export const layoutSources = Object.freeze(['src/main/security.ts', 'src/renderer/index.html', 'src/renderer/tokens.css', 'src/renderer/shell.css',
  'src/renderer/link.css', 'src/renderer/workspace.css', 'src/renderer/ui.js', 'src/renderer/sync.js', 'src/renderer/chats.js', 'src/renderer/search.js',
  'src/renderer/multichat.js', 'src/renderer/transcript.js', 'src/renderer/folders.js', 'src/renderer/requests.js', 'test/layout/evidence.mjs', 'test/layout/probe.mjs',
  'test/layout/anchor.mjs', 'src/renderer/compose.js', 'src/renderer/typing.js',
  // MSGR-14.11-DESKTOP: the image viewer script and its (closed) dialog markup the entrypoint now loads.
  'src/renderer/viewer.js', 'src/renderer/quote.js',
  // MSGR-15.2-DESKTOP: the safety-number script and its (hidden until a direct chat opens) details section.
  'src/renderer/safety.js',
  // MSGR-12.13-DESKTOP: the onboarding script and theme, and its section the entrypoint shows in the onboarding view.
  'src/renderer/onboarding.js', 'src/renderer/onboarding.css',
  // MSGR-14.12-DESKTOP: the inline GIF player script the entrypoint loads.
  'src/renderer/gif.js',
  // MSGR-14.16-DESKTOP: the link preview script and its (hidden until a draft holds an https link) composer chip.
  'src/renderer/preview.js', 'src/renderer/reactions.js',
  // MSGR-14.8-DESKTOP: the pin script the entrypoint loads (it fills and unhides the pinned banner row the probe measures).
  'src/renderer/pins.js',
  // MSGR-14.9-DESKTOP: the timer script, its (hidden until a direct chat opens) header button and menu, and Settings section.
  'src/renderer/timer.js',
  // MSGR-14.7-DESKTOP: the Delete for me script and its (closed) confirm dialog; every row's Delete action beside the bubble.
  'src/renderer/delete.js',
  // MSGR-16.4-DESKTOP: Settings > Username's script and theme file (the section is hidden outside Settings for an account with a username).
  'src/renderer/username.js', 'src/renderer/username.css',
  // MSGR-15.7-DESKTOP: the Block / Unblock script, its (hidden) details section and its (closed) confirm dialog.
  'src/renderer/block.js',
  // MSGR-16.12-DESKTOP: the Settings list, Appearance / Privacy, Help and About and their theme file (all hidden outside Settings).
  'src/renderer/settings-nav.js', 'src/renderer/settings-sections.js', 'src/renderer/about.js', 'src/renderer/settings.css',
  // MSGR-16.5-DESKTOP: the script restoring the shared theme in every window; the measured text-size scaling and the
  // Appearance previews' token colours (test/layout/text-size.mjs) and the token renderer that emits their mode-fixed names.
  'src/renderer/appearance.js', 'test/layout/text-size.mjs', 'design/tokens/validate.mjs',
  // MSGR-14.24-DESKTOP: the received voice-note playback controls script.
  'src/renderer/voice.js',
  // MSGR-19.3-DESKTOP: the in-app toast script, its theme file and the layout probe's toast measurement.
  'src/renderer/toasts.js', 'src/renderer/toasts.css', 'test/layout/toasts.mjs',
  // MSGR-23.4-DESKTOP: the Stories column's script (its styles live in workspace.css above).
  'src/renderer/stories.js',
  // MSGR-16.1-DESKTOP: the privacy script and the synced settings it shows in Settings > Privacy.
  'src/renderer/privacy.js',
  // MSGR-11.59-DESKTOP: the link screen width measurement.
  'test/layout/link-width.mjs',
  // MSGR-14.28-DESKTOP: the emoji-only rule the entrypoint loads before search.js (its rows measured by test/layout/text-size.mjs).
  'src/renderer/emoji-only.js', 'src/renderer/profile.js',
  // MSGR-27.16-DESKTOP: the accent-fade measurement and its screenshots.
  'test/layout/accent-fade.mjs',
  // MSGR-18.3-DESKTOP: the contact profile (the header control's layout, the details screen) and its theme file.
  'src/renderer/contact-profile.js', 'src/renderer/contact-profile.css',
  // MSGR-27.3-DESKTOP: the shared press style, its keyboard half and the press measurement.
  'src/renderer/press.css', 'src/renderer/press.js', 'test/layout/press.mjs',
  // MSGR-27.6-DESKTOP: the neutral fade, the row / card press and the disabled-button measurement.
  'test/layout/neutral-fade.mjs',
  // MSGR-23.20-DESKTOP: New story's script and theme file and the probe's measurement of it.
  'src/renderer/story-compose.js', 'src/renderer/story-compose.css', 'test/layout/story-compose.mjs',
  // MSGR-30.3-DESKTOP: the verified badge component and theme file, and the probe's measurement of it.
  'src/renderer/verified-badge.js', 'src/renderer/verified-badge.css', 'test/layout/verified-badge.mjs',
  // MSGR-33.8-DESKTOP: the screenshot dot component and theme file, and the probe's measurement of it.
  'src/renderer/shots-dot.js', 'src/renderer/shots-dot.css', 'test/layout/shots-dot.mjs',
  // MSGR-34.3-DESKTOP: the gap rule and its day formatter (the production module the probe feeds the page from), the placement script and
  // theme file, and the probe's measurement of them.
  'src/main/time-gaps.ts', 'src/main/calendar-days.ts', 'src/main/search-boundary.ts', 'src/renderer/time-gaps.js', 'src/renderer/time-gaps.css', 'test/layout/time-gaps.mjs',
  // MSGR-23.19-DESKTOP: the My story row's script and theme file and the probe's driven flow over them.
  'src/renderer/story-media.js', 'src/renderer/story-media.css', 'test/layout/my-story.mjs',
  // MSGR-27.10-DESKTOP: the warn-fade measurement and its screenshots.
  'test/layout/warn-fade.mjs',
  // MSGR-33.11-DESKTOP: the screenshot requirement's lock card / banner / switches (script and theme file; no measured layout probe yet: a named gap).
  'src/renderer/screenshot-lock.js', 'src/renderer/screenshot-lock.css',
  // MSGR-15.9-DESKTOP: the call script and theme (the header's #call-place) and its launcher-size measurement and visibility rule.
  'src/renderer/call.js', 'src/renderer/call.css', 'test/layout/call-place.mjs', 'test/call-media/evidence.mjs',
  // MSGR-15.10-DESKTOP: the video card's measurement and the private host page (its self view) the probe drags.
  'test/layout/call-video.mjs', 'src/renderer/call-media.html', 'src/renderer/call-media.js',
  // MSGR-15.11-DESKTOP: the call's own window (page, script, theme file, and the controller / factory the probe drives) and its measurement.
  'src/renderer/call-window.html', 'src/renderer/call-window.js', 'src/renderer/call-window.css', 'src/main/call-window.ts', 'src/main/call-window-electron.ts', 'test/layout/call-window.mjs',
  // MSGR-23.13-DESKTOP: the story viewer's script and its theme file (the viewer measured by test/layout/stories-viewer.mjs).
  'src/renderer/story-viewer.js', 'src/renderer/story-viewer.css', 'test/layout/stories-viewer.mjs',
  // MSGR-14.14-DESKTOP: the view-once viewer's script and theme file (its markup is index.html's) and the probe's measurement of it.
  'src/renderer/view-once.js', 'src/renderer/view-once.css', 'test/layout/view-once.mjs',
  // MSGR-16.2-DESKTOP: the app-lock cover's script and theme file (its markup is index.html's and call-window.html's), the production shortcut / signal it is driven by and the probe's measurement of it.
  'src/renderer/app-lock.js', 'src/renderer/app-lock.css', 'src/main/app-lock.ts', 'src/main/app-lock-compose.ts', 'test/layout/app-lock.mjs',
  // MSGR-16.6-DESKTOP: Settings > Notifications' script (its markup is index.html's, its radios the Privacy card's workspace.css vocabulary) and the probe's measurement of it.
  'src/renderer/notification-settings.js', 'test/layout/notification-settings.mjs',
  // MSGR-16.7-DESKTOP: the chat mute script and theme file (its Notifications row and menu markup are index.html's) and the probe's measurement of them.
  'src/renderer/chat-mute.js', 'src/renderer/chat-mute.css', 'test/layout/chat-mute.mjs',
  // MSGR-16.8-DESKTOP: the background card's script (its markup is index.html's, its switches the Privacy card's workspace.css vocabulary) and the probe's measurement of it.
  'src/renderer/background.js', 'test/layout/background.mjs',
  // MSGR-16.3-DESKTOP: the window protection policy and the screenshots.status answer the locked card / column note are painted from, and the probe's measurement of them
  // (the lock card and column note live in screenshot-lock.js / .css above, the call window's withheld note in call-window.html / .js / .css above).
  'src/main/window-protection.ts', 'src/main/screenshot-boundary.ts', 'test/layout/window-protection.mjs',
  // MSGR-13.9-DESKTOP: the shortcut table and gate, the main-process chord list, the menus and member menu they share a window with, and the probe's measurement of the rings and keys.
  'src/renderer/shortcuts.js', 'src/main/shortcut-keys.ts', 'src/renderer/groups-members.js', 'test/layout/shortcuts.mjs',
  // MSGR-13.11-DESKTOP: the modal focus trap and the ONE accessibility style file (focus ring, reduced-motion stop of the typing row's exit).
  'src/renderer/focus-trap.js', 'src/renderer/a11y.css', 'test/layout/a11y.mjs']);
/** MSGR-22.5-DESKTOP: the chat row's typing state measured by text-size.mjs (rowTypingScan) in both active themes. */
export const rowTypingCheck = 'MSGR-22.5: a direct row\'s .row-typing measures the accent (#141A16 light / #F2F4F1 dark, MSGR-27.16) at 15 px weight 500, a baseline-aligned flex box (inline-flex, blockified as the bottom line\'s flex item) with a 3 px gap; its three 4 px accent dots run typing-bounce 1.2s ease-in-out infinite with 0 / .15s / .3s delays; MSGR-11.213: its dots wrapper pads 0 0 4px 0 (ChatListTyping.dc.html) while the transcript row\'s keeps 0 0 4px 1px';
/** MSGR-22.5-DESKTOP: the measured row typing state (text-size.mjs rowTypingScan, one per theme) judged; the probe and the gate use it.
 * MSGR-11.213-DESKTOP: also the dots wrapper's padding, the list row's without the transcript's 1 px left pad (which stays). */
export function rowTypingVerdict({ theme, typing, dots, pad }) {
  const accent = theme === 'light' ? 'rgb(20, 26, 22)' : 'rgb(242, 244, 241)';
  return pad?.row === '0px 0px 4px' && pad?.transcript === '0px 0px 4px 1px'
    && typing.color === accent && typing.size === 15 && typing.weight === '500' && typing.display === 'flex' && typing.align === 'baseline'
    && typing.gap === '3px' && dots.length === 3 && dots.every((d) => d.bg === accent && d.w === 4 && d.h === 4 && d.radius === '2px' && d.name === 'typing-bounce'
      && d.duration === '1.2s' && d.timing === 'ease-in-out' && d.count === 'infinite') && dots.map((d) => d.delay).join(' ') === '0s 0.15s 0.3s';
}
/** MSGR-6.11-DESKTOP: a group incoming row's author line, measured by text-size.mjs (authorScan) in both active themes. */
export const authorCheck = 'MSGR-6.11: a group row\'s .msg-author measures a visible box FIRST in the bubble, drawn above the quote, the file block and the text (order -3), at 13 px weight 600 in the --color-ink-blue token (#1F5F8B light / #9BD3F5 dark); a long name wraps inside the bubble';
export const authorEmojiCheck = 'MSGR-6.11: a 1-emoji group row keeps its text at twice the regular size under a 13 px author line, and a direct row draws no author line';
/** MSGR-6.11-DESKTOP: the group rows text-size.mjs measured (its authorScan, rows in its order: plain, quote + file, long name,
 * 1 emoji, direct) judged; the probe's checks and the gate (test/workspace-layout.test.mjs) both use it on the retained measurements. */
export function authorVerdict({ rows, tokens }) {
  const [plain, attached, long, emoji, direct] = rows, group = [plain, attached, long, emoji], sub = 0.5;
  const above = (a, b) => a !== null && b !== null && a.bottom <= b.top + sub;
  return {
    visible: group.every((r) => r.author !== null && r.author.w > 0 && r.author.h > 0 && r.author.top >= r.bubble.top && r.author.bottom <= r.bubble.bottom),
    order: group.every((r) => r.style.order === '-3') && above(plain.author, plain.body) && above(attached.author, attached.quote)
      && above(attached.quote, attached.file) && above(attached.file, attached.body),
    style: group.every((r) => r.style.size === 13 && r.style.weight === '600' && r.style.color === tokens['color-ink-blue']),
    wrap: long.style.wrap === 'anywhere' && long.style.inside && long.author.right <= long.bubble.right + sub && long.author.h >= 2 * plain.author.h,
    emoji: emoji.tag === '1' && emoji.bodySize === 2 * plain.bodySize && emoji.style.size === 13 && above(emoji.author, emoji.body),
    direct: direct.author === null && direct.bodySize === plain.bodySize,
  };
}
/** MSGR-16.5-DESKTOP: the two Chromium default text sizes (webPreferences defaultFontSize) the text-size check compares. */
export const textSizes = Object.freeze([16, 24]);
/** MSGR-13.4-DESKTOP: the design of record's sample user folders, placed between the fixed All and Unread tabs. */
export const fixtureFolders = Object.freeze(['Work', 'Family']);
/** MSGR-11.77-DESKTOP: a user folder name at chat-folders.ts maxFolderName (256 characters), for the one-line pill check. */
export const longFolderName = 'Long folder name '.repeat(16).slice(0, 256);

/** MSGR-14.28-DESKTOP: the emoji-only rows text-size.mjs measured (its emojiScan, rows in its order) judged; the probe's checks
 * and the gate (test/workspace-layout.test.mjs) both use it on the retained measurements. */
export function emojiOnlyVerdict({ rows, tokens }) {
  const [ownEmoji, recvEmoji, own, recv, three, mixed] = rows, none = 'rgba(0, 0, 0, 0)';
  return {
    size: ownEmoji.size === 2 * own.size && recvEmoji.size === 2 * recv.size && three.size === recv.size && mixed.size === own.size && own.size === recv.size,
    bubbles: ownEmoji.tag === '1' && recvEmoji.tag === '2' && three.tag === null && mixed.tag === null && ownEmoji.bg === none && recvEmoji.bg === none
      && own.bg === tokens['color-accent-fade'] && mixed.bg === tokens['color-accent-fade'] && recv.bg === tokens['color-recv-fade'] && three.bg === tokens['color-recv-fade'],
    // MSGR-27.15: a received bubble's time is recv-muted (on the recv fade); a bubble-less emoji-only row keeps the page muted.
    meta: ownEmoji.color === tokens['color-text'] && ownEmoji.meta === tokens['color-muted'] && recvEmoji.meta === tokens['color-muted']
      && own.meta === tokens['color-on-accent-muted'] && recv.meta === tokens['color-recv-muted'] && three.meta === tokens['color-recv-muted'] && ownEmoji.metaSize === own.metaSize,
  };
}

export async function layoutDigest(root = repoRoot) {
  const hash = createHash('sha256');
  for (const file of layoutSources) {
    const text = (await readFile(new URL(file, root), 'utf8')).replace(/\r\n/g, '\n');
    hash.update(`${file}\0${text.length}\0${text}\0`);
  }
  return hash.digest('hex');
}

/** Controlled chat rows: the design of record's seven sample chats (design/msgr/Desktop.dc.html), as row data, plus the
 * MSGR-13.2-DESKTOP row states the design has no artboard for (unread / @ badges), on the rows whose preview implies them. */
export const fixtureRows = Object.freeze([
  { title: 'Tenants Union', initials: 'TU', tint: 'orange', kind: 'group', time: '13:40', preview: 'Ines: @Rowan can you bring the sign-in sheet?',
    verified: 'true', timer: '248 members · disappears after 4 weeks', call: 'Join call · 12', pinned: 'Pinned: General meeting, Thursday 7 pm, lobby', pinnedCount: '1 of 3',
    unread: '12', mention: true },
  // MSGR-30.3-DESKTOP: Mara is the verified DIRECT contact (the badge on her avatar and beside her name when opened); Tenants Union
  // above stays verified-flagged, a GROUP, to prove a group never wears it.
  { title: 'Mara Okafor', initials: 'MO', tint: 'green', kind: 'direct', time: '14:06', preview: 'Call me when you’re free', unread: '1', verified: 'true' },
  { title: 'Note to Self', initials: 'NS', tint: '', kind: 'direct', time: 'Pinned', preview: 'Boarding pass.pdf' },
  { title: 'Dad', initials: 'DK', tint: 'blue', kind: 'direct', time: '11:15', preview: 'Voice message · 0:42' },
  // MSGR-33.8-DESKTOP: Jonas Reyes is the flagged DIRECT contact (the dot on his avatar); Family, a GROUP, is flagged too, to prove a group never wears it.
  { title: 'Family', initials: 'FA', tint: 'purple', kind: 'group', time: 'Yesterday', preview: 'Sofia sent 6 photos', shots: 'true' },
  { title: 'Jonas Reyes', initials: 'JR', tint: '', kind: 'direct', time: 'Yesterday', preview: 'Missed voice call', shots: 'true' },
  { title: 'Priya Lal', initials: 'PL', tint: '', kind: 'direct', time: 'Mon', preview: 'Draft: I can cover Thursday if' }]);
/** Controlled transcript and details content from the same artboard. */
export const fixtureTranscript = Object.freeze({ system: 'Ines Vidal added Priya Lal',
  incoming: { initials: 'IV', author: 'Ines Vidal · Treasurer', mention: '@Rowan', text: ' can you bring the sign-in sheet?', time: '13:40' },
  own: { text: 'Yes, I\'ll print twenty copies.', meta: '13:44 · Delivered' } });
export const fixtureDetails = Object.freeze({ about: 'Building updates and meeting notes',
  rows: [['Notifications', 'Mentions only'], ['Who can send', 'All members'], ['Invite link', 'Approval on']] });

/** MSGR-13.10-DESKTOP: the controlled transcript the anchor checks scroll: 40 messages, alternating incoming/own, in three
 * lengths (one line, two lines, several lines at 800 px) so a narrower column really re-wraps them. Sample content only. */
const anchorLines = ['Okay', 'Can you bring the sign-in sheet to the lobby before the meeting starts?',
  'Yes, I will print twenty copies tonight and leave them at the front desk with the agenda, the treasurer\'s report and the list of repairs we still owe the building.'];
export const anchorTranscript = Object.freeze(Array.from({ length: 40 }, (_, i) => Object.freeze({ own: i % 2 === 1, text: anchorLines[i % 3],
  time: `13:${String(i).padStart(2, '0')}` })));
/** The image the probe writes into dist/renderer (build output) and loads above the viewport. */
export const anchorImage = Object.freeze({ file: 'msgr-13-10-anchor.png', width: 120, height: 160 });

export const railLabels =Object.freeze(['Chats', 'Calls', 'Stories', 'Switch to light mode', 'Settings', 'Your profile']);

/** Every check a layout report must carry, in order; each must pass. */
export const requiredChecks = Object.freeze([
  'canary: production entrypoint loaded in the production-sandboxed window',
  'before linking, the rail and the workspace are not rendered (link screen only)',
  ...linkWidthChecks,
  'MSGR-12.13: linked with the onboarding route undecided, the link screen stays and onboarding is not rendered',
  'MSGR-12.13: the onboarding route shows only the username step: no rail, workspace or link screen',
  'MSGR-12.13: the username step is the design\'s column: 4 px progress ticks, the 56 px / 16 px-radius field, a disabled 52 px / 18 px-radius Continue, no Skip',
  'the Conversations region showing (linked) opens the workspace view',
  '1280: the rail is 72 px',
  '1280: the chat list is about 320 px',
  '1280: the details column is about 300 px',
  '1280: the conversation takes the remaining width',
  '1280: the four regions are disjoint columns in order',
  '1280: every chat row keeps its 64 px height and its badges, time and preview inside the row and the list',
  '1280: the chat-list search field is the 44 px, 14 px-radius field inside the list, above the rows',
  '1280: the folder tabs are 36 px, 18 px-radius pills 8 px apart above the rows: All first and selected on the accent, Unread last, the others outlined',
  '1280: MSGR-11.77 a 256-character folder pill is one 36 px line inside the strip, its name cut by an ellipsis',
  '1280: MSGR-11.77 the open chat-row menu covers the top rows and moves none of them',
  '1280: the details toggle collapses the details and returns their width to the conversation',
  '1280: the details toggle restores the details column',
  '1280: the chat header exposes avatar, name, verified state, timer, call and search',
  '1280: MSGR-27.22 the header actions sit 3 px apart and keep their 44 px click targets and 20 px icons',
  '1280: header, pinned banner, transcript and composer keep their order, composer at the bottom',
  '1280: MSGR-11.110 the whole pinned surface is a >=44 px button; glyph, text, count and both padded edges hit it',
  'MSGR-11.110 the always-present polite pin live region is visually clipped by the shared rule',
  '1280: the composer is the design\'s 48 px, 16 px-radius field and Send, and grows with its lines (at most 144 px) with Send on its bottom line',
  'rail controls carry accessible labels',
  'details controls carry accessible labels',
  'rail and details controls resolve to the shared tokens',
  'Stories is not rendered while disabled and renders with its label when enabled',
  'MSGR-23.4: Stories shows the 360 px column beside the rail (1 px raised border) with the 44 px, 15 px-radius Story settings button in its head, the 28 px bold title and the 16 px-radius My story card; the workspace is not rendered; the entry is current on the accent',
  'MSGR-23.4: Stories rows measure 64 px with 14 px radii and 48 px avatars; New and Viewed rings resolve to 2.5 px accent and 2 px line-strong, Viewed opacity .8 and My story 2 px dashed',
  'MSGR-23.4: story avatar backgrounds and text resolve to every shared tint pair in dark and light themes, including My story',
  ...storyComposeChecks,
  ...storyListsChecks,
  ...storyGroupsChecks,
  ...storyTabsChecks,
  ...myStoryChecks,
  ...storyViewerChecks,
  'the theme toggle switches the shared tokens to light and back',
  accentFadeCheck,
  'MSGR-11.132: short incoming and own rows contain Reply and React at full control height with unchanged spacing',
  'MSGR-11.132: React receives pointer movement and activation through the hover bridge beside an idle next row',
  'MSGR-11.132: idle hidden row actions do not intercept pointer targets',
  'MSGR-11.132: rows without Reply or React keep their height and first or second action slot',
  pressCheck,
  pressMotionCheck,
  neutralFadeCheck,
  recvBubbleCheck,
  rowPressCheck,
  disabledPressCheck,
  ariaDisabledPressCheck,
  warnFadeCheck,
  ...verifiedBadgeChecks,
  ...shotsDotChecks,
  ...timeGapsChecks,
  ...viewOnceChecks,
  ...appLockChecks,
  ...notificationSettingsChecks,
  ...chatMuteChecks,
  ...backgroundChecks,
  ...shortcutChecks,
  ...windowProtectionChecks,
  '800: crossing below 900 px closes the details by default',
  '800: open details overlay the conversation as a slide-over',
  '800: opening and closing the slide-over never reflows the conversation',
  '800: header, pinned banner, transcript and composer keep their order, composer at the bottom',
  '800: MSGR-11.110 the whole pinned surface is a >=44 px button; glyph, text, count and both padded edges hit it',
  '600: only the conversation shows, full width beside the rail',
  '600: header, pinned banner, transcript and composer keep their order, composer at the bottom',
  '600: MSGR-11.110 the whole pinned surface is a >=44 px button; glyph, text, count and both padded edges hit it',
  '600: Back with the details open returns to the list uncovered',
  '600: opening a chat moves focus into the conversation (Back)',
  '600: Back shows only the list, full width beside the rail',
  '600: Back keeps the selected chat selected',
  '600: re-entering shows the same conversation',
  '1600: every +N is its own labelled button on its row\'s corner, outside the row button, and the pointer reaches both',
  '1600: Multi opens 4 chat columns side by side, each at least 320 px wide',
  '1600: only the active column carries the 3 px accent line and the filled number',
  '1600: at the limit of 4 every +N badge hides and the hint explains',
  '1599: below 1600 px the limit is 3: the rightmost non-active column closes and the active chat stays',
  '1599: each of the 3 columns is at least 320 px wide and the active one keeps its accent line',
  '1599: at the limit of 3 every +N badge stays hidden and the hint explains',
  'anchor: at the bottom the newest message shows, the bubbles are 12 px apart and the browser\'s own anchoring is off',
  'MSGR-21.3: a sent and a received row play their entrances (send-in, recv-in and row-grow, or the reduced-motion fade) in the production window',
  'MSGR-21.3: through a sent and a received row\'s entrance the newest stays in view and the bubbles stay 12 px apart',
  'anchor: at the bottom, composer growth keeps the newest message in view',
  'anchor: scrolled up, composer growth keeps the same message at the same offset and the 12 px spacing',
  'anchor: a 1280 -> 800 px resize re-wraps the messages and keeps the same message at the same offset with the 12 px spacing',
  'anchor: an image loading above the viewport grows its message and keeps the same message at the same offset',
  'anchor: opening a multi-chat column keeps the moved chat\'s message at the same offset and the 12 px spacing in its column',
  'anchor: two columns scroll independently: scrolling one leaves the other\'s position and anchor unchanged',
  'anchor: a column handed back keeps its own position and anchor',
  'anchor: closing a multi-chat column widens the active one and keeps its message at the same offset and the 12 px spacing',
  ...toastChecks,
  callPlaceCheck,
  callCardCheck,
  ...callVideoChecks,
  ...callWindowChecks,
  'MSGR-16.5 AC2: raising the default text size 16 -> 24 px scales every text-bearing element\'s type by exactly 1.5, none stays fixed, and the shown Settings headings render taller in proportion',
  'MSGR-16.5 AC2: the Appearance previews paint the shared tokens\' light and dark bg / accent in either active theme',
  'MSGR-14.28: a sent 1-emoji and a received 2-emoji row measure twice the regular rows\' text size with no bubble background; 3 emoji and emoji + text stay regular bubbles',
  'MSGR-14.28: the bubble-less own row keeps its time and delivery state visible: text and meta in the regular text / muted colours, the meta at its regular size',
  rowTypingCheck,
  authorCheck,
  authorEmojiCheck,
]);
