// MSGR-16.15-DESKTOP: the renderer consent toggle and its disclosure,
// split out of test/diagnostics.test.mjs unchanged for the size gate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as diagnostics from '../dist/main/diagnostics.js';

const root = new URL('../', import.meta.url);
const build = { appVersion: '0.1.0', platform: process.platform, arch: process.arch };

test('UI: the renderer toggle uses only the reviewed bridge channels and loads as a bundled script under the CSP', async () => {
  const script = await readFile(new URL('src/renderer/diagnostics.js', root), 'utf8');
  const used = [...script.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual([...new Set(used)], ['diagnostics.consent', 'diagnostics.setConsent']);
  assert.doesNotMatch(script, /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|innerHTML|outerHTML|eval|Function|import)\b/);
  const html = await readFile(new URL('src/renderer/index.html', root), 'utf8');
  assert.match(html, /<script src="\.\/diagnostics\.js"><\/script>/);
  // The bundled scripts are exactly this toggle, the MSGR-16.17-DESKTOP update UI, the MSGR-12.6-DESKTOP link
  // screen, the MSGR-12.9-DESKTOP Linked devices settings, the MSGR-12.10-DESKTOP linked-state footer and the
  // MSGR-12.12-DESKTOP delivery status, the MSGR-12.7-DESKTOP Conversations region and the authority-free
  // MSGR-13.1-DESKTOP workspace UI state, the MSGR-13.2-DESKTOP chat list and the MSGR-13.3-DESKTOP search, the
  // MSGR-13.8-DESKTOP columns, the MSGR-13.4-DESKTOP chat folders and the authority-free MSGR-13.10-DESKTOP transcript
  // position and the MSGR-13.6-DESKTOP message requests, the MSGR-14.1-DESKTOP composer and the MSGR-14.3-DESKTOP typing
  // indicator, the MSGR-14.11-DESKTOP image viewer and the bridge-free MSGR-14.4-DESKTOP quote picker, and the
  // MSGR-12.13-DESKTOP onboarding and the MSGR-14.12-DESKTOP inline GIF player and the MSGR-14.16-DESKTOP link preview, all external.
  assert.deepEqual([...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]).sort(),
    // MSGR-14.7-DESKTOP: the Delete for me confirm script.
    // MSGR-15.7-DESKTOP: the Block / Unblock script.
    // MSGR-16.12-DESKTOP: the Settings list, Appearance / Privacy, the generated license list and release notes and Help and About.
    // MSGR-16.5-DESKTOP: appearance.js, the per-device appearance.
    // MSGR-15.9-DESKTOP: the Call control and the call card (call.js, sorted after MSGR-15.14-DESKTOP's call-settings.js).
    ['<script src="./about.js" defer>', '<script src="./app-lock.js" defer>' /* MSGR-16.2-DESKTOP: the app-lock cover (sorted before appearance.js) */, '<script src="./appearance.js" defer>', '<script src="./background.js" defer>' /* MSGR-16.8-DESKTOP: the background switches (sorted between appearance.js and block.js) */, '<script src="./block.js" defer>', '<script src="./call-history.js" defer>', '<script src="./call-settings.js" defer>', '<script src="./call.js" defer>', '<script src="./chat-mute.js" defer>' /* MSGR-16.7-DESKTOP: chat notification mute (sorted before chats.js) */, '<script src="./chats.js" defer>', '<script src="./compose.js" defer>',
      // MSGR-18.3-DESKTOP: the contact profile in the details panel.
      '<script src="./contact-profile.js" defer>', '<script src="./conversation-video.js" defer>', '<script src="./delete.js" defer>', '<script src="./delivery.js" defer>', '<script src="./diagnostics.js">',
      // MSGR-14.28-DESKTOP: the authority-free emoji-only row tagging script.
      '<script src="./emoji-only.js" defer>',
      // MSGR-13.11-DESKTOP: the modal focus trap (sorted between emoji-only.js and folders.js; in the document it follows shortcuts.js).
      '<script src="./focus-trap.js" defer>', '<script src="./folders.js" defer>', '<script src="./footer.js" defer>',
      // MSGR-15.3-DESKTOP: New group and the details panel's group info.
      // MSGR-6.15-DESKTOP: the group photo (sorted before group-invite.js).
      '<script src="./gif.js" defer>', '<script src="./group-avatar.js" defer>', '<script src="./group-invite.js" defer>', '<script src="./groups-add.js" defer>', '<script src="./groups-members.js" defer>', '<script src="./groups.js" defer>', '<script src="./licenses.js" defer>', '<script src="./link.js" defer>', '<script src="./multichat.js" defer>',
      // MSGR-16.6-DESKTOP: Settings > Notifications' content radiogroup (sorted between multichat.js and onboarding.js).
      '<script src="./notification-settings.js" defer>', '<script src="./onboarding.js" defer>', '<script src="./pins.js" defer>',
      // MSGR-27.3-DESKTOP: the authority-free keyboard half of the shared press style (sorted before preview.js).
      '<script src="./press.js" defer>', '<script src="./preview.js" defer>',
      // MSGR-16.1-DESKTOP: the Settings > Privacy script; MSGR-15.1-DESKTOP: the own-profile editor (onboarding step 2 and Settings > Profile), sorted before profile.js.
      '<script src="./privacy.js" defer>', '<script src="./profile-edit.js" defer>', '<script src="./profile.js" defer>', '<script src="./quote.js" defer>', '<script src="./reactions.js" defer>', '<script src="./release-notes.js" defer>', '<script src="./requests.js" defer>', '<script src="./safety.js" defer>',
      // MSGR-33.11-DESKTOP: the screenshot requirement's locked-chat card, peer banner and switches (sorted between safety.js and search.js).
      '<script src="./screenshot-lock.js" defer>', '<script src="./search.js" defer>', '<script src="./settings-nav.js" defer>', '<script src="./settings-sections.js" defer>', '<script src="./settings.js" defer>',
      // MSGR-13.9-DESKTOP: the authority-free shortcut table and gate (sorted between settings.js and shots-dot.js).
      '<script src="./shortcuts.js" defer>',
      // MSGR-33.8-DESKTOP: the authority-free screenshot dot component (sorted between settings.js and sounds-settings.js).
      '<script src="./shots-dot.js" defer>',
      // MSGR-20.3-DESKTOP: the message sounds script; MSGR-20.6-DESKTOP: its Settings > Sounds checkbox (sorted before it).
      '<script src="./sounds-settings.js" defer>', '<script src="./sounds.js" defer>',
      // MSGR-23.4-DESKTOP: the Stories list and its Settings > Privacy switch.
      '<script src="./stories.js" defer>', '<script src="./story-compose.js" defer>', '<script src="./story-media.js" defer>', '<script src="./story-viewer.js" defer>', // MSGR-23.20-DESKTOP: New story (stories.post); MSGR-23.13-DESKTOP: the story viewer
      // MSGR-14.9-DESKTOP: the disappearing-message timer script.
      // MSGR-34.3-DESKTOP: the authority-free time-gap separator placement (sorted between sync.js and timer.js).
      '<script src="./sync.js" defer>', '<script src="./time-gaps.js" defer>', '<script src="./timer.js" defer>', '<script src="./toasts.js" defer>', '<script src="./transcript.js" defer>', '<script src="./typing.js" defer>', '<script src="./ui.js" defer>', '<script src="./update-offer.js" defer>', '<script src="./update.js" defer>',
      // MSGR-16.4-DESKTOP: Settings > Username.
      // MSGR-30.3-DESKTOP: the authority-free verified badge component (sorted between username.js and viewer.js).
      '<script src="./username.js" defer>', '<script src="./verified-badge.js" defer>', '<script src="./view-once.js" defer>' /* MSGR-14.14-DESKTOP */, '<script src="./viewer.js" defer>',
      // MSGR-14.24-DESKTOP: received voice-note playback controls.
      '<script src="./voice-record.js" defer>', '<script src="./voice.js" defer>'],
    'exactly the reviewed bundled scripts, including MSGR-19.3-DESKTOP toasts, all external');
  assert.doesNotMatch(html, /<script>|<script[^>]*>[^<]+<\/script>|\son[a-z]+=/);
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  for (const directive of ["default-src 'none'", "script-src 'self'", "connect-src 'none'", "base-uri 'none'", "form-action 'none'"]) {
    assert.ok(csp.split('; ').includes(directive), directive);
  }
  assert.ok(csp.split('; ').includes("media-src 'self' blob:"));
  assert.doesNotMatch(csp.replace(/(?:img|media)-src 'self' blob:/g, ''), /unsafe|https?:|\*|data:|blob:/);
});
test('UI: the consent disclosure names every kind of fact a crash record holds, and only those', async () => {
  const html = await readFile(new URL('src/renderer/index.html', root), 'utf8');
  const disclosure = html.match(/<section class="diagnostics"[^]*?<p>([^<]+)<\/p>/)[1];
  // crashRecord(): error type/code (errorName, errorCode), the gone process and its exit (processType, reason,
  // exitCode) and the build facts in extra (appVersion, platform, arch).
  assert.deepEqual(Object.keys(diagnostics.crashRecord('renderer.gone', {}, undefined, {})),
    ['ts', 'event', 'errorName', 'errorCode', 'processType', 'reason', 'exitCode', 'extra']);
  assert.deepEqual(Object.keys(diagnostics.crashExtra(build)), ['appVersion', 'platform', 'arch']);
  assert.doesNotMatch(disclosure, /only error types and codes/, 'the disclosure must not understate the record');
  for (const fact of ['error type and code', 'which part of the app stopped and how it exited', 'app version and platform',
    'never messages, names or files', 'never uploaded']) assert.ok(disclosure.includes(fact), fact);
});
