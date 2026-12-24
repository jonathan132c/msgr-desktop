'use strict';
// Sandboxed preload (MSGR-12.1-DESKTOP; diagnostics consent channels MSGR-16.15-DESKTOP). Sandboxed preloads cannot be ESM, hence CommonJS. It exposes ONE frozen
// request function, window.msgr.invoke, over the reviewed capability channels only; the main process re-validates every
// request (dispatchCapability in src/main/security.ts). test/capabilities.test.mjs pins this list to the registry;
// update.status and update.install are the signed-update capabilities (MSGR-16.17-DESKTOP); link.status and
// link.newCode are the device-link screen's (MSGR-12.6-DESKTOP); settings.devices and unlink.confirm are Settings >
// Linked devices (MSGR-12.9-DESKTOP); idle.status is the read-only idle-expiry view (MSGR-12.10-DESKTOP); delivery.status is
// the read-only connection state and pending-send count (MSGR-12.12-DESKTOP); sync.status and sync.conversation are the
// read-only phone-synced conversation list (MSGR-12.7-DESKTOP); sync.conversations returns that list in one bounded read
// (MSGR-11.126-DESKTOP); chats.status, chats.list, chats.contact and chats.start are
// the chat list rows and the New message picker (MSGR-13.2-DESKTOP); search.run, search.result, messages.open and
// messages.list are the read-only on-device search and the transcript a result opens (MSGR-13.3-DESKTOP); chats.layout and
// chats.setLayout restore and persist the multi-chat columns as opaque row refs (MSGR-13.8-DESKTOP); chats.folders,
// chats.folder, chats.folderCreate, chats.folderRename, chats.folderReorder, chats.folderDelete and chats.folderMove are the
// chat folder tabs and their writes over opaque folder/row refs (MSGR-13.4-DESKTOP); chats.folderUndo restores the latest
// deleted folder within five seconds, naming nothing (MSGR-13.5-DESKTOP); chats.requests, chats.request and
// chats.accept are the separate message-requests list and its Accept by opaque row ref (MSGR-13.6-DESKTOP); messages.send,
// drafts.get and drafts.set are the composer's send and the per-chat draft by opaque row ref (MSGR-14.1-DESKTOP);
// attachments.begin/append/send/pick/save/retry are the encrypted attachments by opaque refs (MSGR-14.10-DESKTOP).
// messages.openUrl asks the main process to open a message's link (by opaque refs + index, never a URL) in the OS default
// browser (MSGR-14.15-DESKTOP); messages.read marks the ACTIVE chat read by its opaque chat ref (MSGR-14.2-DESKTOP);
// typing.set and typing.status report the composer's typing and read whether someone is typing in a chat, by opaque row
// ref (MSGR-14.3-DESKTOP); attachments.thumbnail reads an image message's protected thumbnail pixels by opaque ref
// (MSGR-14.20-DESKTOP); attachments.image reads the image viewer's protected picture of an image message by the same
// opaque ref (MSGR-14.11-DESKTOP); messages.edit replaces the text of one of this account's own messages by opaque row +
// message refs (MSGR-14.6-DESKTOP); safety.status, safety.verify and safety.accept show a direct chat's safety number and
// QR, mark it verified and accept a changed one, by opaque row ref + the digits shown (MSGR-15.2-DESKTOP); onboarding.status,
// onboarding.username, onboarding.claim and onboarding.complete route launch for a linked account without a username and
// claim one for it, then finish onboarding (MSGR-12.13-DESKTOP); chats.pin and chats.delete are the chat row menu's Pin / Unpin
// and Delete (this device only), by opaque row ref (MSGR-13.7-DESKTOP); attachments.animation reads a GIF message's protected
// inline player frames by opaque ref (MSGR-14.12-DESKTOP); preview.generate, preview.cancel and preview.card are the composer's
// explicit Generate preview / Remove for a chat's draft by opaque row ref and a stored card's plain text by opaque refs, never a
// URL (MSGR-14.16-DESKTOP); messages.react reacts to (or un-reacts from) one live message by opaque row + message refs and the
// emoji (MSGR-14.5-DESKTOP); messages.pin pins / unpins one live message by opaque row + message refs and messages.pins reads a
// chat's pinned banner by its opaque row ref + index (MSGR-14.8-DESKTOP); chats.timer, chats.setTimer and
// settings.setDefaultTimer read and set a chat's disappearing-message timer by opaque row ref and the default for new chats,
// preset seconds only (MSGR-14.9-DESKTOP); chats.report reports a direct message request by its opaque row ref after the
// renderer's own confirm (MSGR-15.8-DESKTOP); messages.delete is Delete for me of one message by opaque row + message refs
// (MSGR-14.7-DESKTOP); username.status, username.check, username.change, username.copyLink and
// username.resetLink are Settings > Username: the account's username, its current opaque link and QR, a nickname check, the
// change of the newest reservation, Copy (the main process writes the clipboard) and Reset of the link (MSGR-16.4-DESKTOP);
// chats.blockStatus, chats.block and chats.unblock read and change whether a direct chat or request is blocked, by its opaque
// row ref after the renderer's own confirm (MSGR-15.7-DESKTOP); about.status and about.openLink are Settings > Help and About:
// this app's version and a fixed, named link (never a URL from here) opened in the OS default browser (MSGR-16.12-DESKTOP);
// backups.status is Settings > Secure backups: the phone-synced backup status, read-only (MSGR-16.9-DESKTOP);
// appearance.status and appearance.set read and persist this computer's System / Light / Dark choice, a mode word only,
// never synced (MSGR-16.5-DESKTOP); stories.status, stories.list and stories.setEnabled are the Stories rail entry's list
// rows by index and the local Settings > Privacy Stories switch (MSGR-23.4-DESKTOP); stories.post posts one text story to
// My story, answered by a state word and the main process's note (MSGR-23.20-DESKTOP); stories.customLists / customList /
// listCandidates / listCandidate / createList list and save the custom lists a story can go to by opaque per-launch refs, a list's
// own name and the main process's meta line only, never an aci or id (MSGR-23.22-DESKTOP).
// privacy.status and privacy.set read and change the Privacy screen's four synced settings by name + value (MSGR-16.1-DESKTOP).
// notify.next takes the next in-window reaction notification: title, body and an opaque row ref (MSGR-19.6-DESKTOP).
// notifications.status / notifications.set read and choose this computer's OS-notification content level from a closed list; the OS notification itself is main-process only (MSGR-16.6-DESKTOP).
// chats.mute / chats.setMute read and change one chat's notification mute and mentions-only by its opaque row ref and a closed preset name; main owns every word and the clock (MSGR-16.7-DESKTOP).
// background.status / background.set read and change two booleans, keep running in the tray / menu bar and start at login; the tray, the badge and the login item are main-process only (MSGR-16.8-DESKTOP).
// profiles.editView, profiles.pickPicture and profiles.editSave edit and publish this account's own profile: the prefill, the
// main-process picker's state word and the publish answer, never a key, path, URL or byte (MSGR-15.1-DESKTOP).
// groups.create, groups.info, groups.pickPicture and groups.edit create a group of picker contacts by opaque refs and show / edit a
// group chat's details by its row ref: state words and display strings only, never an aci, group id or key (MSGR-15.3-DESKTOP).
// groups.members, groups.setRole, groups.remove, groups.setPermission and groups.leave list a group's roster by opaque per-launch
// member refs, change a role, a member or a permission (re-checked in main: admins only) and leave the group (MSGR-15.4-DESKTOP).
// groups.disband disbands a group by its row ref (an admin only, re-checked in main from the stored roster; MSGR-33.5-DESKTOP).
// groups.addCandidates and groups.addMembers list the Add members dialog's people by opaque per-launch person refs and add the picked
// ones (re-checked in main against the stored roster: a caller who may not add is refused with no request; MSGR-15.6-DESKTOP).
// groups.invite, groups.inviteSet, groups.inviteApproval, groups.approve and groups.refuse show and change a group's invite link,
// admin approval and a pending joiner (admins only, re-checked in main), groups.join joins by a pasted link (MSGR-15.5-DESKTOP).
// call.status, call.place, call.accept, call.end, call.mute and call.peer place a voice call to a listed direct chat by its row ref,
// answer / end / mute the one current call and show its state and peer: never an aci, call id, SDP, ICE candidate or key (MSGR-15.9-DESKTOP);
// call.place and call.accept open the microphone, so invoke refuses them: only this preload's trusted listeners on #call-place /
// #call-accept reach their routes call:trusted-place / call:trusted-accept. MSGR-15.10-DESKTOP: #call-video places a VIDEO call the same
// way (call:trusted-place {ref, video: true}); call.camera and call.switchCamera (THIS call's camera: #call-camera, a row of #call-cameras)
// open the camera, so only call:trusted-camera / call:trusted-switch-camera reach them; call.videoArea only reports a rectangle.
// MSGR-15.11-DESKTOP: call.window {action: show | chat} is the main window banner's Return to call (and the call window's Back to chat); an
// ordinary bridge call that only shows / focuses a window, never a trusted one. The call's own window has its OWN preload (call-window.cjs).
// calls.devices, calls.device, calls.allow and calls.choose are Settings > Calls: the microphone, speaker and camera lists by opaque
// per-launch refs, the in-context permission ask and the user's explicit choice (never a device ID; MSGR-15.14-DESKTOP); calls.allow
// only right after the user's trusted Choose click, over the calls:trusted-allow route (below). viewOnce.open (MSGR-14.14-DESKTOP; it
// consumes the item) likewise leaves only over view-once:trusted-open, right after the user's trusted Open / Try again click
// (MSGR-11.287-DESKTOP, below); viewOnce.status stays an ordinary bridge call.
// screenshots.status and screenshots.set are a chat's "Require screenshot blocking" switch and its lock card / banner state by the chat's
// opaque row ref; every decision (the role of a group admin included) is re-checked in the main process (MSGR-33.11-DESKTOP).
// nicknames.status and nicknames.set read and save a direct contact's private nickname by its row ref; display strings and a state
// word only, never an aci or key; the nickname syncs to this account's own devices only (MSGR-18.6-DESKTOP).
// stories.open, stories.view, stories.markViewed, stories.media and stories.openLink are the story viewer: a row's stories by the
// list's opaque row ref, one story by an opaque story ref, its local viewed mark, a photo's protected pixels and its link opened
// in the default browser; never an aci, timestamp, pointer, key or URL (MSGR-23.13-DESKTOP). stories.reply and stories.react send ONE
// 1:1 text / reaction to a story's author by that opaque story ref, only on an explicit Enter / click (MSGR-23.7-DESKTOP). stories.video,
// stories.frame and stories.playback (MSGR-23.25-DESKTOP) play a video story: main decodes it in a private host and answers only a state
// word and the latest decoded frame (bounded RGBA bytes); no sealed byte or compressed plaintext crosses, and no new route or port exists.
const { contextBridge, ipcRenderer } = require('electron');
const channels = Object.freeze(['boundary.status', 'diagnostics.consent', 'diagnostics.setConsent',
  'update.status', 'update.install', 'link.status', 'link.newCode', 'settings.devices', 'unlink.confirm', 'idle.status',
  'delivery.status', 'sync.status', 'sync.conversation', 'sync.conversations', 'chats.status', 'chats.list', 'chats.contact', 'chats.start',
  'search.run', 'search.result', 'messages.open', 'messages.list',
  'chats.layout', 'chats.setLayout',
  'chats.folders', 'chats.folder', 'chats.folderCreate', 'chats.folderRename', 'chats.folderReorder', 'chats.folderDelete', 'chats.folderMove', 'chats.folderUndo',
  'chats.requests', 'chats.request', 'chats.accept', 'messages.send', 'drafts.get', 'drafts.set',
  'attachments.begin', 'attachments.append', 'attachments.send', 'attachments.pick', 'attachments.pickVideo', 'attachments.video', 'attachments.save', 'attachments.retry', 'attachments.thumbnail', 'attachments.image',
  'attachments.animation',
  'safety.status', 'safety.verify', 'safety.accept', 'messages.openUrl', 'messages.read', 'typing.set', 'typing.status', 'messages.edit',
  'onboarding.status', 'onboarding.username', 'onboarding.claim', 'onboarding.complete', 'chats.pin', 'chats.delete', 'chats.disbandAllowed', 'chats.disband',
  'preview.generate', 'preview.cancel', 'preview.card',
  'messages.react', 'messages.pin', 'messages.pins', 'chats.timer', 'chats.setTimer', 'settings.setDefaultTimer', 'chats.report', 'messages.delete',
  'username.status', 'username.check', 'username.change', 'username.copyLink', 'username.resetLink',
  'chats.blockStatus', 'chats.block', 'chats.unblock', 'about.status', 'about.openLink', 'backups.status',
  'appearance.status', 'appearance.set', 'voice.play', 'voice.pause', 'voice.setSpeed', 'voice.stop', 'voice.status',
  'voice.recordStatus', 'voice.recordList', 'voice.recordDevice', 'voice.recordChoose',
  'voice.recordStart', 'voice.recordStop', 'voice.recordCancel', 'voice.recordSend',
  'stories.status', 'stories.list', 'stories.setEnabled', 'stories.post', 'stories.postMedia', 'stories.ownMedia', 'stories.pickMedia', 'stories.mediaPreview', 'stories.dropMedia',
  'stories.customLists', 'stories.customList', 'stories.listCandidates', 'stories.listCandidate', 'stories.createList', 'stories.groupAudiences', 'stories.groupAudience',
  'privacy.status', 'privacy.set', 'notify.next', 'profiles.view',
  'profiles.editView', 'profiles.editSave', 'profiles.pickPicture',
  'groups.create', 'groups.info', 'groups.pickPicture', 'groups.edit',
  'groups.members', 'groups.setRole', 'groups.remove', 'groups.setPermission', 'groups.leave', 'groups.disband',
  'groups.addCandidates', 'groups.addMembers',
  'groups.invite', 'groups.inviteSet', 'groups.inviteApproval', 'groups.approve', 'groups.refuse', 'groups.join', 'groups.avatar',
  'call.status', 'call.place', 'call.accept', 'call.end', 'call.mute', 'call.peer', 'call.camera', 'call.switchCamera', 'call.videoArea', 'call.window',
  'call.shareList', 'call.shareSource', 'call.share', 'call.shareStop',
  'calls.devices', 'calls.device', 'calls.allow', 'calls.choose',
  'screenshots.status', 'screenshots.set',
  'nicknames.status', 'nicknames.set',
  'stories.open', 'stories.view', 'stories.markViewed', 'stories.media', 'stories.openLink', 'stories.video', 'stories.frame', 'stories.playback',
  'stories.reply', 'stories.react', 'callHistory.status', 'callHistory.row',
  'viewOnce.status', 'viewOnce.open', 'lock.status', 'lock.now', 'lock.unlock', 'lock.set',
  'notifications.status', 'notifications.set', 'background.status', 'background.set', 'chats.mute', 'chats.setMute']);
// The microphone-opening channels are never on the generic bridge: voice.recordStart (MSGR-14.13-DESKTOP) and call.place /
// call.accept (MSGR-15.9-DESKTOP) are reached only through the preload-owned trusted listeners below.
// MSGR-15.10-DESKTOP: call.camera and call.switchCamera open the camera, so they are reached the same way (call:trusted-camera /
// call:trusted-switch-camera); call.videoArea only reports a rectangle and rides the ordinary bridge.
// MSGR-15.12-DESKTOP: call.shareList and call.share open screen capture (the OS consent, then the capture), so they too are off the generic bridge: the
// workspace window has no listener for them (only the call window's own preload sends call:trusted-share-list / call:trusted-share).
const trustedOnly = Object.freeze(['voice.recordStart', 'call.place', 'call.accept', 'call.camera', 'call.switchCamera', 'call.shareList', 'call.share']);
// calls.allow (the OS camera / microphone consent) leaves only on its private route, once, for the kind whose Choose button the
// user's own trusted click (seen here first, in the capture phase) pressed while its picker was closed, within a second of it.
let callsGesture = { kind: '', at: 0 };
// MSGR-11.287-DESKTOP: viewOnce.open (it consumes the item) leaves only on its private route, once, for the message whose Open button the
// user's own trusted click pressed in the active #transcript (a view-once message, by its opaque ref), or for the item last admitted when
// the click is the dialog's Try again, within a second of it. Seen in the SAME capture-phase listener below (the one click listener).
const noOpen = { ref: '', at: 0 };
let openGesture = noOpen, openedRef = '';
const openGestureOf = (event) => {
  const target = event.isTrusted ? event.target : null;
  if (target?.id === 'view-once-retry') return openedRef === '' ? noOpen : { ref: openedRef, at: Date.now() };
  if (target?.dataset?.action !== 'open') return noOpen;
  const transcript = document.getElementById('transcript');
  let message = target;
  while (message && message.parentNode !== transcript) message = message.parentNode;
  const ref = message?.dataset?.kind === 'viewOnce' ? message.dataset.messageRef : '';
  return transcript && message && /^[0-9a-f]{32}$/.test(ref || '') ? { ref, at: Date.now() } : noOpen;
};
document.addEventListener('click', (event) => {
  openGesture = openGestureOf(event);
  // Settings > Calls' Choose buttons, and (MSGR-15.10-DESKTOP) the call card's Choose camera (the in-context camera consent).
  const found = /^(?:calls-(microphone|speaker|camera)-choose|call-(camera)-choose)$/.exec(event.isTrusted ? event.target?.id ?? '' : '');
  const kind = found?.[1] ?? found?.[2] ?? '';
  callsGesture = kind && event.target.getAttribute('aria-expanded') !== 'true' ? { kind, at: Date.now() } : { kind: '', at: 0 };
}, true);
const allowCalls = (payload) => {
  const { kind, at } = callsGesture;
  callsGesture = { kind: '', at: 0 };
  return kind !== '' && payload?.kind === kind && Date.now() - at < 1000
    ? ipcRenderer.invoke('calls:trusted-allow', payload) : Promise.reject(new Error('capability refused'));
};
const openViewOnce = (payload) => {
  const { ref, at } = openGesture;
  openGesture = noOpen;
  if (ref === '' || payload?.messageRef !== ref || Date.now() - at >= 1000) return Promise.reject(new Error('capability refused'));
  openedRef = ref;
  return ipcRenderer.invoke('view-once:trusted-open', payload);
};
contextBridge.exposeInMainWorld('msgr', Object.freeze({ invoke: (channel, payload) => (channel === 'calls.allow' ? allowCalls(payload)
  : channel === 'viewOnce.open' ? openViewOnce(payload)
  : channels.includes(channel) && !trustedOnly.includes(channel)
    ? ipcRenderer.invoke(channel, payload) : Promise.reject(new Error('capability refused'))) }));

// A trusted primary-button press or Enter / Space on `control` itself, then its trusted click: `run` (the voice listener's rule).
function trustedActivation(control, run) {
  let pressed = '';
  document.addEventListener('pointerdown', (event) => {
    pressed = event.isTrusted && event.button === 0 && event.composedPath()[0] === control ? 'pointer' : '';
  }, true);
  document.addEventListener('pointerup', (event) => {
    if (pressed === 'pointer') pressed = event.isTrusted && event.composedPath()[0] === control ? 'click' : '';
  }, true);
  document.addEventListener('keydown', (event) => {
    pressed = event.isTrusted && event.target === control && (event.key === 'Enter' || event.key === ' ') ? 'click' : '';
  }, true);
  document.addEventListener('pointercancel', () => { pressed = ''; }, true);
  control.addEventListener('blur', () => { pressed = ''; });
  control.addEventListener('click', (event) => {
    if (!event.isTrusted || pressed !== 'click') return;
    pressed = '';
    if (control.hidden || control.disabled || document.hidden) return;
    run();
  }, true);
}

// MSGR-15.9-DESKTOP: call:trusted-place / call:trusted-accept are reachable only from these listeners; call.js refreshes on
// the `call-trusted` event each dispatches once the main process answered. Place: the workspace's selected DIRECT row only
// (call.js selectedDirect's rule). Accept: while the call card shows (an incoming call shows in any view).
function bindCalls() {
  const place = document.getElementById('call-place'), accept = document.getElementById('call-accept');
  const panel = document.getElementById('call-panel'), rows = document.getElementById('chat-rows');
  if (!place || !accept || !panel || !rows) return;
  const answered = (control) => () => control.dispatchEvent(new Event('call-trusted'));
  // Call and Video call: the workspace's selected DIRECT row; each sends ONE route, `video` telling which (MSGR-15.10-DESKTOP).
  const placeFrom = (control, video) => () => {
    if (document.body.dataset.view !== 'workspace') return;
    const selected = Array.from(rows.children).find((row) => row.getAttribute('aria-selected') === 'true');
    const ref = selected?.dataset.ref;
    if (selected?.dataset.kind !== 'direct' || !/^[0-9a-f]{32}$/.test(ref || '')) return;
    void ipcRenderer.invoke('call:trusted-place', { ref, video }).then(answered(control), answered(control));
  };
  trustedActivation(place, placeFrom(place, false));
  const placeVideo = document.getElementById('call-video');
  if (placeVideo) trustedActivation(placeVideo, placeFrom(placeVideo, true));
  trustedActivation(accept, () => {
    if (panel.hidden) return;
    void ipcRenderer.invoke('call:trusted-accept', {}).then(answered(accept), answered(accept));
  });
  // MSGR-15.10-DESKTOP: THIS call's camera: the toggle and a row of the call card's camera list; one route each, one trusted press.
  const camera = document.getElementById('call-camera'), cameras = document.getElementById('call-cameras');
  if (camera) trustedActivation(camera, () => {
    if (panel.hidden) return;
    void ipcRenderer.invoke('call:trusted-camera', { on: camera.dataset.camera !== 'on' }).then(answered(camera), answered(camera));
  });
  if (cameras) {
    const pick = (event) => {
      const row = event.target?.closest?.('.call-camera-option');
      const ref = row?.dataset.ref;
      if (!event.isTrusted || !row || !cameras.contains(row) || !/^[0-9a-f]{32}$/.test(ref || '') || panel.hidden || document.hidden) return;
      void ipcRenderer.invoke('call:trusted-switch-camera', { ref }).then(answered(cameras), answered(cameras));
    };
    cameras.addEventListener('click', pick, true);
    cameras.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') pick(event); }, true);
  }
}

// This IPC route is reachable only from the isolated preload's listener on the shipped control.
document.addEventListener('DOMContentLoaded', () => {
  bindCalls();
  const record = document.getElementById('voice-record-start');
  const controls = document.getElementById('voice-record');
  const rows = document.getElementById('chat-rows');
  if (!record || !controls || !rows) return;
  let pressed = '';
  document.addEventListener('pointerdown', (event) => {
    pressed = event.isTrusted && event.button === 0 && event.composedPath()[0] === record ? 'pointer' : '';
  }, true);
  document.addEventListener('pointerup', (event) => {
    if (pressed === 'pointer') pressed = event.isTrusted && event.composedPath()[0] === record ? 'click' : '';
  }, true);
  document.addEventListener('keydown', (event) => {
    pressed = event.isTrusted && event.target === record && (event.key === 'Enter' || event.key === ' ') ? 'click' : '';
  }, true);
  document.addEventListener('pointercancel', () => { pressed = ''; }, true);
  record.addEventListener('blur', () => { pressed = ''; });
  record.addEventListener('click', (event) => {
    if (!event.isTrusted || pressed !== 'click') return;
    pressed = '';
    if (record.hidden || record.disabled || controls.hidden || document.hidden ||
        document.body.dataset.view !== 'workspace' || document.getElementById('block')?.dataset.state === 'blocked') return;
    const selected = Array.from(rows.children).find((row) => row.getAttribute('aria-selected') === 'true');
    const chatRef = selected?.dataset.ref;
    if (selected?.dataset.kind !== 'direct' || !/^[a-f0-9]{32}$/.test(chatRef)) return;
    const refresh = () => record.dispatchEvent(new Event('voice-record-status'));
    const request = ipcRenderer.invoke('voice-record:trusted-start', { chatRef });
    record.dispatchEvent(new Event('voice-record-request'));
    void request.then(refresh, refresh);
  }, true);
}, { once: true });
