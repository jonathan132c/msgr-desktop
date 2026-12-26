import test from 'node:test';
import assert from 'node:assert/strict';
import { windowPreferences, mayNavigate, mayRequest, windowOpenAction, permissionDecision } from '../dist/main/security.js';
test('renderer keeps the Chromium sandbox and has no Node or webview surface', () => {
  const p = windowPreferences();
  assert.equal(p.sandbox, true); assert.equal(p.contextIsolation, true);
  assert.equal(p.nodeIntegration, false); assert.equal(p.webSecurity, true);
  assert.equal(p.allowRunningInsecureContent, false); assert.equal(p.webviewTag, false);
});
test('navigation cannot leave the exact bundled entrypoint', () => {
  const entry = 'file:///app/dist/renderer/index.html';
  assert.equal(mayNavigate(entry, entry), true);
  for (const url of ['https://example.com', 'javascript:alert(1)', 'file:///etc/passwd', entry + '?remote=1']) {
    assert.equal(mayNavigate(url, entry), false);
  }
});
test('webPreferences carry no preload or extra key beyond the pinned set', () => {
  assert.deepEqual(Object.keys(windowPreferences()).sort(),
    ['allowRunningInsecureContent', 'contextIsolation', 'nodeIntegration', 'sandbox', 'webSecurity', 'webviewTag']);
});
test('the request filter admits only bundled renderer file: loads and devtools: loads', () => {
  const root = 'file:///app/dist/renderer/';
  for (const url of [root + 'index.html', root + 'shell.css', 'devtools://devtools/bundled/inspector.html']) assert.equal(mayRequest(url, root), true, url);
  for (const url of ['https://example.com', 'http://localhost:3000', 'ws://example.com', 'wss://example.com',
    'blob:file:///x', 'data:text/html,x', 'chrome://gpu', 'FILE-not-a-scheme://x', '']) assert.equal(mayRequest(url, root), false, url);
});
test('MSGR-20.3 the bundled sound files pass the request filter; remote audio and files outside the renderer stay denied', () => {
  const root = 'file:///app/dist/renderer/';
  for (const file of ['notification.wav', 'message_incoming.mp3', 'message_outgoing.wav']) {
    assert.equal(mayRequest(root + 'sounds/' + file, root), true, file);
    for (const url of ['https://example.com/sounds/' + file, 'file:///app/dist/sounds/' + file,
      root + 'sounds/../../' + file, 'file:///app/dist/renderer-evil/sounds/' + file]) {
      assert.equal(mayRequest(url, root), false, url);
    }
  }
});
test('the request filter refuses every file: read outside the bundled renderer directory', () => {
  const root = 'file:///app/dist/renderer/';
  for (const url of ['file:///etc/hosts', 'file:///C:/Windows/System32/drivers/etc/hosts', 'file:///app/dist/main/main.js',
    'file:///app/dist/preload/preload.cjs', 'file:///app/dist/renderer-evil/index.html', 'file:///app/dist/renderer',
    root + '../main/main.js', root + '%2e%2e/main/main.js', root + '.%2E/main/main.js', root + '..%2fmain%2fmain.js',
    root + '..%5Cmain%5Cmain.js', root + '..\\main\\main.js', 'file://evil-host/app/dist/renderer/index.html',
    'file:/app/dist/main/main.js']) assert.equal(mayRequest(url, root), false, url);
});
test('the request filter fails closed on a malformed renderer root', () => {
  for (const root of ['', 'file:///app/dist/renderer', 'https://example.com/', 'file://host/app/']) {
    assert.equal(mayRequest('file:///app/dist/renderer/index.html', root), false, root);
  }
});
test('the renderer CSP admits bundled scripts and local media only and the page loads exactly the reviewed scripts listed below, no inline script', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1];
  // Bundled sounds and in-memory video blobs are the only allowed media sources.
  assert.equal(csp, "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'none'; base-uri 'none'; form-action 'none'");
  // update.js (MSGR-16.17-DESKTOP), link.js (MSGR-12.6-DESKTOP), settings.js (MSGR-12.9-DESKTOP), footer.js
  // (MSGR-12.10-DESKTOP), delivery.js (MSGR-12.12-DESKTOP), sync.js (MSGR-12.7-DESKTOP), the authority-free workspace
  // UI state ui.js (MSGR-13.1-DESKTOP), the chat list chats.js (MSGR-13.2-DESKTOP), on-device search search.js
  // (MSGR-13.3-DESKTOP), the multi-chat columns multichat.js (MSGR-13.8-DESKTOP), the chat folders folders.js
  // (MSGR-13.4-DESKTOP), the authority-free transcript position transcript.js (MSGR-13.10-DESKTOP), the message requests
  // requests.js (MSGR-13.6-DESKTOP), the composer compose.js (MSGR-14.1-DESKTOP), the typing indicator typing.js
  // (MSGR-14.3-DESKTOP), the authority-free quoted-reply picker quote.js (MSGR-14.4-DESKTOP), the image viewer viewer.js
  // (MSGR-14.11-DESKTOP), the inline GIF player gif.js (MSGR-14.12-DESKTOP) and diagnostics.js (MSGR-16.15-DESKTOP), all external
  // and empty-bodied, nothing else.
  assert.deepEqual([...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].map((m) => [m[1].trim(), m[2]]),
    // MSGR-11.67-DESKTOP: update-offer.js, the authority-free offer rules update.js and delivery.js share, before both.
    // MSGR-14.28-DESKTOP: emoji-only.js, the authority-free emoji-only rule search.js asks, right after it (before search.js).
    // MSGR-30.3-DESKTOP: verified-badge.js, the authority-free verified badge chats.js, groups.js and the name hosts use, right after it.
    // MSGR-34.3-DESKTOP: time-gaps.js, the authority-free separator placement search.js asks, right after emoji-only.js (before search.js).
    [['src="./update-offer.js" defer', ''], ['src="./emoji-only.js" defer', ''], ['src="./time-gaps.js" defer', ''], ['src="./verified-badge.js" defer', ''],
      // MSGR-33.8-DESKTOP: shots-dot.js, the authority-free screenshot dot, right after the badge it defers to (before chats.js).
      ['src="./shots-dot.js" defer', ''],
      // MSGR-13.9-DESKTOP: shortcuts.js, the authority-free shortcut table and gate (no bridge), right after shots-dot.js (before chats.js and quote.js).
      ['src="./shortcuts.js" defer', ''],
      // MSGR-13.11-DESKTOP: focus-trap.js, the modal focus trap (a window-level bubble keydown listener, so it runs after every owner's own Tab handling whatever the order; no bridge, no storage), right after shortcuts.js.
      ['src="./focus-trap.js" defer', ''], ['src="./update.js" defer', ''],['src="./link.js" defer', ''], ['src="./settings.js" defer', ''], ['src="./footer.js" defer', ''],
      // MSGR-12.13-DESKTOP: onboarding.js right after sync.js (ui.js observes the #onboarding route it writes, whatever the order).
      ['src="./delivery.js" defer', ''], ['src="./sync.js" defer', ''], ['src="./onboarding.js" defer', ''], ['src="./chats.js" defer', ''], ['src="./ui.js" defer', ''],
      ['src="./search.js" defer', ''], ['src="./conversation-video.js" defer', ''], ['src="./multichat.js" defer', ''], ['src="./folders.js" defer', ''], ['src="./transcript.js" defer', ''],
      ['src="./requests.js" defer', ''], ['src="./compose.js" defer', ''], ['src="./typing.js" defer', ''], ['src="./quote.js" defer', ''], ['src="./viewer.js" defer', ''],
      // MSGR-14.16-DESKTOP: the link preview script, last of the head scripts (after compose.js, whose data-sends it observes).
      ['src="./gif.js" defer', ''], ['src="./preview.js" defer', ''],
      // MSGR-14.5-DESKTOP: the reaction script, after quote.js and compose.js (their right-click menus decide first).
      ['src="./reactions.js" defer', ''],
      // MSGR-14.8-DESKTOP: the pin script, after it (its menu items follow quote.js's / compose.js's menus).
      ['src="./pins.js" defer', ''],
      // MSGR-14.7-DESKTOP: the Delete for me confirm script, after the pin script, last of the head scripts (it only reacts to the rows search.js renders).
      ['src="./delete.js" defer', ''],
      // MSGR-19.3-DESKTOP: the in-app toast script, after delete.js (it presents what search.js reads; no authority beyond messages.send).
      ['src="./toasts.js" defer', ''], ['src="./voice-record.js" defer', ''], ['src="./call-history.js" defer', ''], /* MSGR-15.15-DESKTOP: the Calls column; it asks search.js (earlier) to open a call's conversation */
      // MSGR-27.3-DESKTOP: the authority-free keyboard half of the shared press style (window capture listeners only; order-free).
      ['src="./press.js" defer', ''], ['src="./diagnostics.js"', ''],
      // MSGR-15.2-DESKTOP: the safety-number script, deferred, so it still runs after every head script (its row listener follows ui.js's).
      ['src="./safety.js" defer', ''],
      // MSGR-14.9-DESKTOP: the timer script, deferred after it (its row listener follows ui.js's).
      ['src="./timer.js" defer', ''],
      // MSGR-16.4-DESKTOP: Settings > Username, deferred last (it owns only the #username section).
      ['src="./username.js" defer', ''],
      // MSGR-15.7-DESKTOP: Block / Unblock, deferred after it (its row listener follows ui.js's; it owns #block and #block-confirm).
      ['src="./block.js" defer', ''],
      // MSGR-18.3-DESKTOP: the contact profile, deferred after block.js (its header listener follows ui.js's; it reads the
      // signals safety.js / timer.js / block.js write).
      ['src="./contact-profile.js" defer', ''],
      // MSGR-20.3-DESKTOP: the authority-free message sounds, deferred after block.js (it only observes signals the earlier scripts write).
      ['src="./sounds.js" defer', ''],
      // MSGR-20.6-DESKTOP: the Message sounds checkbox, right after sounds.js (its one authority: this window's msgr-sounds storage key).
      ['src="./sounds-settings.js" defer', ''],
      // MSGR-16.12-DESKTOP: the authority-free Settings list, Appearance / Privacy, the build-generated license list and Help and
      // About (licenses.js and the build-generated release-notes.js before about.js, which reports a list that did not render
      // and withdraws notes for another version).
      ['src="./settings-nav.js" defer', ''], ['src="./settings-sections.js" defer', ''],
      // MSGR-23.4-DESKTOP: the Stories list and the Privacy Stories switch, after the Settings list (it hands Story settings to it).
      // MSGR-23.20-DESKTOP: New story right after it (its openers are the Stories column's My story card and New story button). MSGR-23.13-DESKTOP: the story viewer after story-media.js.
      ['src="./stories.js" defer', ''], ['src="./story-compose.js" defer', ''], ['src="./story-media.js" defer', ''], ['src="./story-viewer.js" defer', ''], ['src="./licenses.js" defer', ''], ['src="./release-notes.js" defer', ''],
      ['src="./about.js" defer', ''],
      // MSGR-16.1-DESKTOP: the privacy script (Settings > Privacy), before the appearance script.
      ['src="./privacy.js" defer', ''],
      // MSGR-16.5-DESKTOP: the per-device appearance (the one appearance bridge holder), deferred (it only listens on <html>).
      ['src="./appearance.js" defer', ''],
      // MSGR-14.24-DESKTOP: the received voice-note controls, deferred last (it owns only the transcript's voice controls).
      ['src="./voice.js" defer', ''],
      // MSGR-16.6-DESKTOP: Settings > Notifications' content radiogroup (its one authority: notifications.status / set), right after voice.js
      // (MSGR-16.1's pin keeps about.js, privacy.js, appearance.js and voice.js adjacent).
      ['src="./notification-settings.js" defer', ''],
      // MSGR-16.8-DESKTOP: the background switches (its one authority: background.status / set), right after the content radiogroup it sits beside.
      ['src="./background.js" defer', ''],
      // MSGR-16.7-DESKTOP: the chat notification mute (its one authority: chats.mute / chats.setMute over the frozen bridge), after the row-menu scripts (folders.js) whose menu and rows it reads.
      ['src="./chat-mute.js" defer', ''], ['src="./profile.js" defer', ''],
      // MSGR-6.15-DESKTOP: the group photo (groups.avatar over the avatars profile.js also paints), deferred right after profile.js.
      ['src="./group-avatar.js" defer', ''],
      // MSGR-15.1-DESKTOP: the own-profile editor (onboarding step 2, Settings > Profile), deferred last.
      ['src="./profile-edit.js" defer', ''],
      // MSGR-15.3-DESKTOP: New group and the details panel's group info, deferred last (its row listener follows ui.js's).
      ['src="./groups.js" defer', ''],
      // MSGR-15.4-DESKTOP: the group's members, permissions and Leave group, deferred right after groups.js.
      ['src="./groups-members.js" defer', ''],
      // MSGR-15.6-DESKTOP: the Add members dialog, deferred right after groups-members.js (whose roster read it listens to).
      ['src="./groups-add.js" defer', ''],
      // MSGR-15.5-DESKTOP: the invite link row / panel and Join with link, deferred after groups-add.js.
      ['src="./group-invite.js" defer', ''],
      // MSGR-15.9-DESKTOP: the Call control and the call card (its row observer follows ui.js's selection).
      ['src="./call.js" defer', ''],
      // MSGR-15.14-DESKTOP: Settings > Calls' device pickers, deferred last (it owns only the #calls section).
      ['src="./call-settings.js" defer', ''],
      // MSGR-33.11-DESKTOP: the screenshot requirement's locked-chat card, peer banner and two switches, deferred last (it asks the chat selected by ui.js's rows).
      ['src="./screenshot-lock.js" defer', ''],
      // MSGR-14.14-DESKTOP: the view-once viewer, deferred last (its only authority: viewOnce.status / viewOnce.open over the frozen bridge; it reacts to the tiles search.js renders).
      ['src="./view-once.js" defer', ''],
      // MSGR-16.2-DESKTOP: the app-lock cover and the Settings "This computer" card, deferred last (its only authority: lock.status / lock.now / lock.unlock / lock.set over the frozen bridge; main decides every word).
      ['src="./app-lock.js" defer', '']]);
  assert.doesNotMatch(html, /\son[a-z]+=/i, 'no inline event handlers');
  assert.doesNotMatch(html, /\sstyle=/i, 'no inline style: style-src stays \'self\'');
  assert.doesNotMatch(html, /https?:\/\/|\/\/fonts\.|@import/i, 'no remote stylesheet, font or script');
  for (const script of ['update.js', 'link.js', 'diagnostics.js', 'ui.js', 'chats.js', 'transcript.js', 'folders.js', 'compose.js', 'quote.js', 'view-once.js', 'onboarding.js', 'gif.js', 'settings-nav.js', 'settings-sections.js', 'about.js', 'voice.js', 'voice-record.js', 'sounds.js', 'sounds-settings.js', 'profile.js', 'group-avatar.js', 'profile-edit.js', 'groups.js', 'groups-members.js', 'groups-add.js', 'group-invite.js', 'contact-profile.js', 'story-compose.js', 'story-media.js', 'story-viewer.js', 'call.js', 'call-history.js', 'call-media.js', 'press.js', 'call-settings.js', 'screenshot-lock.js', 'app-lock.js', 'background.js', 'focus-trap.js']) {
    const ui = await readFile(new URL(`../src/renderer/${script}`, import.meta.url), 'utf8');
    assert.doesNotMatch(ui, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket/, script);
    assert.match(ui, /^'use strict';\n/, script); assert.match(ui, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, `${script} wrapped: adds no global`);
  }
  // MSGR-11.67-DESKTOP: update-offer.js adds exactly ONE frozen, non-writable global and holds no authority.
  const offerSource = await readFile(new URL('../src/renderer/update-offer.js', import.meta.url), 'utf8');
  assert.doesNotMatch(offerSource, /innerHTML|outerHTML|insertAdjacentHTML|document\.|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket|msgr\.invoke|Storage/);
  const vm = await import('node:vm');
  const sandbox = { window: {} };
  vm.runInNewContext(offerSource, sandbox);
  assert.deepEqual(Object.getOwnPropertyNames(sandbox.window), ['msgrUpdateOffer']);
  const offerProp = Object.getOwnPropertyDescriptor(sandbox.window, 'msgrUpdateOffer');
  assert.equal(offerProp.writable, false); assert.equal(offerProp.configurable, false); assert.ok(Object.isFrozen(offerProp.value));
  // Both update surfaces read the shared rules instead of carrying their own copy of the reasons, offer and Install rule.
  for (const script of ['update.js', 'delivery.js']) {
    const ui = await readFile(new URL(`../src/renderer/${script}`, import.meta.url), 'utf8');
    assert.match(ui, /const offer = window\.msgrUpdateOffer;/, script);
    assert.doesNotMatch(ui, /const reasons =|signature verification|state === 'installing'|state !== 'ready'/, `${script} keeps no copy of the offer rules`);
  }
});
test('the link capabilities (MSGR-12.6-DESKTOP) take no input and return no secret through the dispatcher', async () => {
  const { capabilities, dispatchCapability } = await import('../dist/main/security.js');
  const entry = 'file:///app/dist/renderer/index.html';
  for (const channel of ['link.status', 'link.newCode']) {
    assert.deepEqual(Object.keys(capabilities[channel].request), [], channel);
    // A handler that tried to leak an identity key or password is cut off by the reviewed response schema.
    for (const leak of [{ identityKeyPair: 'AA==' }, { password: 'p' }, { linkCode: 'c' }]) {
      await assert.rejects(dispatchCapability({ [channel]: () => ({ schemaVersion: 1, state: 'waiting', reason: '', qr: '', ...leak }) },
        { senderUrl: entry, entrypoint: entry, channel, payload: {} }), /capability refused/, `${channel} ${Object.keys(leak)[0]}`);
    }
  }
});
test('the provisioning network calls are main-process only: the renderer keeps connect-src none and the filter refuses wss', () => {
  const root = 'file:///app/dist/renderer/';
  for (const url of ['wss://chat.example/v1/provisioning/address', 'https://chat.example/v1/devices/link']) assert.equal(mayRequest(url, root), false, url);
  for (const url of [root + 'link.js', root + 'link.css']) assert.equal(mayRequest(url, root), true, url);
});
test('every window.open is denied and every permission request/check is refused', () => {
  assert.deepEqual(windowOpenAction(), { action: 'deny' });
  assert.equal(permissionDecision(), false);
});
