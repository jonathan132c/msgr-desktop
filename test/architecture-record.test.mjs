import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { assertOwnedOnce } from './capability-pin.mjs';

const record = await readFile(new URL('../docs/adr/0001-electron-architecture.md', import.meta.url), 'utf8');
const section = (heading) => {
  const start = record.indexOf(`## ${heading}`);
  assert.notEqual(start, -1, `missing section: ${heading}`);
  const next = record.indexOf('\n## ', start + 3);
  return record.slice(start, next === -1 ? undefined : next);
};

test('the record cites the MSGR-10.1-XREPO decision and states Electron as chosen', () => {
  assert.match(record, /MSGR-10\.1-XREPO/); assert.match(record, /MSGR-12\.1-DESKTOP/);
  assert.match(section('Decision'), /Electron is chosen/);
});
test('the record names the Tauri and native alternatives with why each was rejected', () => {
  const alternatives = section('Alternatives considered');
  assert.match(alternatives, /Tauri/); assert.match(alternatives, /[Nn]ative per-OS/); assert.match(alternatives, /[Rr]ejected/);
});
test('the record names every OS floor', () => {
  const floors = section('OS floors');
  for (const floor of [/macOS 13\+/, /Windows 10/, /Windows 11/, /Debian/, /Ubuntu/, /x64/]) assert.match(floors, floor);
});
test('the record states the AGPL implications', () => {
  assert.match(section('License'), /AGPL-3\.0-only/);
});
test('the record defines the native protocol/storage module boundary outside the renderer', () => {
  const boundary = section('Native module boundary');
  for (const fact of [/native module/, /never in the renderer/, /validateCapabilityRequest/, /fail closed/]) assert.match(boundary, fact);
});
test('the 400 MB budget is recorded as unresolved, never as met', () => {
  const budget = section('Memory budget');
  assert.match(budget, /400 MB/); assert.match(budget, /UNRESOLVED/);
  assert.doesNotMatch(budget, /\b(is met|was met|meets the budget|verified under)\b/i);
});
test('the record states no standalone registration or recovery-key API is exposed', () => {
  const surface = section('Exposed surface');
  assert.match(surface, /no standalone registration/); assert.match(surface, /no recovery-key API/);
  assert.match(surface, /boundary\.status/);
});

// The MSGR-10.1-XREPO decision output hand-off: the board contract record carries every decided item.
const contract = await readFile(new URL('../contracts/msgr-12-1-desktop.yaml', import.meta.url), 'utf8');
const { capabilities } = await import('../dist/main/security.js');
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const block = (name) => {
  const match = contract.match(new RegExp(`^([ ]*)${name}:\\n((?:\\1[ -].*\\n)+)`, 'm'));
  assert.ok(match, `contract is missing block: ${name}`);
  return match[2];
};
const items = (name) => [...block(name).matchAll(/^\s*- (\S.*)$/gm)].map((m) => m[1]);
test('the contract record is this ticket\'s hand-off of the MSGR-10.1-XREPO decision and cites this ADR', () => {
  assert.match(contract, /^key: MSGR-12\.1-DESKTOP$/m); assert.match(section('Decision output hand-off'), /contracts\/msgr-12-1-desktop\.yaml/);
  const decision = block('decision');
  for (const fact of [/decisionSource: MSGR-10\.1-XREPO\n/, /record: docs\/adr\/0001-electron-architecture\.md\n/,
    /status: accepted\n/, /chosen: Electron\n/]) assert.match(decision, fact);
});
test('the contract record names the Tauri and native alternatives as rejected', () => {
  const alternatives = block('alternatives');
  for (const option of ['Tauri', 'native per-OS apps']) assert.match(alternatives, new RegExp(`option: ${option}\\n\\s+outcome: rejected\\n`));
});
test('the contract record carries every OS floor the ADR names', () => {
  assert.deepEqual(items('osFloors'), ['macOS 13+', 'Windows 10', 'Windows 11', 'Debian/Ubuntu x64']);
});
test('the contract record carries the AGPL license and its implications, matching package.json', () => {
  const license = block('license');
  assert.match(license, new RegExp(`spdx: ${pkg.license.replace(/[.]/g, '\\.')}\\n`)); assert.match(license, /implications: .*AGPL/);
});
test('the contract record carries the native module boundary with no protocol keys in the renderer', () => {
  const boundary = block('nativeModuleBoundary');
  for (const fact of [/never in the renderer/, /seam: src\/main\/native-boundary\.ts\n/, /rendererBridge: window\.msgr\.invoke\n/,
    /fail closed/, /protocolKeysInRenderer: false\n/]) assert.match(boundary, fact);
});
test('the contract record carries the 400 MB budget as unresolved', () => {
  const budget = block('memoryBudget');
  assert.match(budget, /400 MB/); assert.match(budget, /status: unresolved\n/);
});
test('the contract record exposes exactly the registry capabilities and no registration or recovery-key API', async () => {
  // Each capability is owned by exactly one ticket's contract record: MSGR-12.1-DESKTOP's here, plus those the
  // private-diagnostics record (MSGR-16.15-DESKTOP), the signed-update record (MSGR-16.17-DESKTOP) and the device-link
  // record (MSGR-12.6-DESKTOP) add. Together they must be the whole registry, with no overlap.
  // A record in the lane's published (yaml.safe_dump) form indents a list at its key's level, so items may sit at
  // the key's indent or two deeper (msgr-12-7-desktop.yaml is byte-identical to its published copy).
  // Every record read here joins `ownedLists`, so the coverage check at the end names no feature (no shared line to append to).
  const ownedLists = [items('capabilities')];
  const owned = async (file, indent = '  ') => {
    const text = await readFile(new URL(`../contracts/${file}`, import.meta.url), 'utf8');
    const list = [...(text.match(new RegExp(`^${indent}capabilities:\\n((?:${indent}(?:  )?- .*\\n)+)`, 'm'))?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
    ownedLists.push(list);
    return list;
  };
  const diagnosticsOwned = await owned('msgr-16-15-desktop.yaml', '    ');
  assert.deepEqual(diagnosticsOwned, ['diagnostics.consent', 'diagnostics.setConsent']);
  const updateOwned = await owned('msgr-16-17-desktop.yaml'), linkOwned = await owned('msgr-12-6-desktop.yaml');
  assert.deepEqual(updateOwned, ['update.status', 'update.install']);
  assert.deepEqual(linkOwned, ['link.status', 'link.newCode'], 'MSGR-12.6-DESKTOP owns the link screen capabilities');
  const unlinkOwned = await owned('msgr-12-9-desktop.yaml');
  assert.deepEqual(unlinkOwned, ['settings.devices', 'unlink.confirm'], 'MSGR-12.9-DESKTOP owns the Linked devices capabilities');
  const idleOwned = await owned('msgr-12-10-desktop.yaml');
  assert.deepEqual(idleOwned, ['idle.status'], 'MSGR-12.10-DESKTOP owns the idle-expiry view');
  const deliveryOwned = await owned('msgr-12-12-desktop.yaml');
  assert.deepEqual(deliveryOwned, ['delivery.status'], 'MSGR-12.12-DESKTOP owns the delivery status view');
  const syncOwned = await owned('msgr-12-7-desktop.yaml');
  assert.deepEqual(syncOwned, ['sync.status', 'sync.conversation'], 'MSGR-12.7-DESKTOP owns the synced conversation list view');
  const collectionOwned = await owned('msgr-11-126-desktop.yaml');
  assert.deepEqual(collectionOwned, ['sync.conversations'], 'MSGR-11.126-DESKTOP alone owns the collection capability');
  assert.match(section('Exposed surface'), /MSGR-11\.126-DESKTOP.*sync\.conversations/);
  const chatsOwned = await owned('msgr-13-2-desktop.yaml');
  assert.deepEqual(chatsOwned, ['chats.status', 'chats.list', 'chats.contact', 'chats.start'], 'MSGR-13.2-DESKTOP owns the chat list and New message');
  const searchOwned = await owned('msgr-13-3-desktop.yaml');
  assert.deepEqual(searchOwned, ['search.run', 'search.result', 'messages.open', 'messages.list'], 'MSGR-13.3-DESKTOP owns on-device search');
  const layoutOwned = await owned('msgr-13-8-desktop.yaml');
  assert.deepEqual(layoutOwned, ['chats.layout', 'chats.setLayout'], 'MSGR-13.8-DESKTOP owns the multi-chat layout');
  const foldersOwned = await owned('msgr-13-4-desktop.yaml');
  assert.deepEqual(foldersOwned, ['chats.folders', 'chats.folder', 'chats.folderCreate', 'chats.folderRename', 'chats.folderReorder', 'chats.folderDelete',
    'chats.folderMove'], 'MSGR-13.4-DESKTOP owns the chat folders');
  const folderUndoOwned = await owned('msgr-13-5-desktop.yaml');
  assert.deepEqual(folderUndoOwned, ['chats.folderUndo'], 'MSGR-13.5-DESKTOP owns the folder delete\'s Undo');
  const requestsOwned = await owned('msgr-13-6-desktop.yaml');
  assert.deepEqual(requestsOwned, ['chats.requests', 'chats.request', 'chats.accept'], 'MSGR-13.6-DESKTOP owns the message requests');
  const messagesOwned = await owned('msgr-14-1-desktop.yaml');
  assert.deepEqual(messagesOwned, ['messages.send', 'drafts.get', 'drafts.set'], 'MSGR-14.1-DESKTOP owns the composer');
  const attachmentsOwned = await owned('msgr-14-10-desktop.yaml');
  assert.deepEqual(attachmentsOwned, ['attachments.begin', 'attachments.append', 'attachments.send', 'attachments.pick', 'attachments.save', 'attachments.retry'],
    'MSGR-14.10-DESKTOP owns the attachments');
  const conversationVideoOwned = await owned('conversation-video-capabilities.yaml');
  assert.deepEqual(conversationVideoOwned, ['attachments.pickVideo', 'attachments.video']);
  const thumbsOwned = await owned('msgr-14-20-desktop.yaml');
  assert.deepEqual(thumbsOwned, ['attachments.thumbnail'], 'MSGR-14.20-DESKTOP owns the protected image thumbnail');
  const viewerOwned = await owned('msgr-14-11-desktop.yaml');
  assert.deepEqual(viewerOwned, ['attachments.image'], 'MSGR-14.11-DESKTOP owns the protected image viewer picture');
  const animationOwned = await owned('msgr-14-12-desktop.yaml');
  assert.deepEqual(animationOwned, ['attachments.animation'], 'MSGR-14.12-DESKTOP owns the protected inline GIF player frames');
  const linksOwned = await owned('msgr-14-15-desktop.yaml');
  assert.deepEqual(linksOwned, ['messages.openUrl'], 'MSGR-14.15-DESKTOP owns opening message links');
  const typingOwned = await owned('msgr-14-3-desktop.yaml');
  assert.deepEqual(typingOwned, ['typing.set', 'typing.status'], 'MSGR-14.3-DESKTOP owns the typing indicators');
  const receiptsOwned = await owned('msgr-14-2-desktop.yaml');
  assert.deepEqual(receiptsOwned, ['messages.read'], 'MSGR-14.2-DESKTOP owns marking the active chat read');
  const editOwned = await owned('msgr-14-6-desktop.yaml');
  assert.deepEqual(editOwned, ['messages.edit'], 'MSGR-14.6-DESKTOP owns editing an own message');
  const safetyOwned = await owned('msgr-15-2-desktop.yaml');
  assert.deepEqual(safetyOwned, ['safety.status', 'safety.verify', 'safety.accept'], 'MSGR-15.2-DESKTOP owns the safety number');
  const onboardingOwned = await owned('msgr-12-13-desktop.yaml');
  assert.deepEqual(onboardingOwned, ['onboarding.status', 'onboarding.username', 'onboarding.claim', 'onboarding.complete'], 'MSGR-12.13-DESKTOP owns onboarding');
  const actionsOwned = await owned('msgr-13-7-desktop.yaml');
  assert.deepEqual(actionsOwned, ['chats.pin', 'chats.delete', 'chats.disbandAllowed', 'chats.disband'], 'MSGR-13.7-DESKTOP owns the chat row menu\'s pin and local delete');
  const previewOwned = await owned('msgr-14-16-desktop.yaml');
  assert.deepEqual(previewOwned, ['preview.generate', 'preview.cancel', 'preview.card'], 'MSGR-14.16-DESKTOP owns the private link previews');
  const reactionsOwned = await owned('msgr-14-5-desktop.yaml');
  assert.deepEqual(reactionsOwned, ['messages.react'], 'MSGR-14.5-DESKTOP owns reacting to a message');
  const pinsOwned = await owned('msgr-14-8-desktop.yaml');
  assert.deepEqual(pinsOwned, ['messages.pin', 'messages.pins'], 'MSGR-14.8-DESKTOP owns pinning a message and the pinned banner');
  const timersOwned = await owned('msgr-14-9-desktop.yaml');
  assert.deepEqual(timersOwned, ['chats.timer', 'chats.setTimer', 'settings.setDefaultTimer'], 'MSGR-14.9-DESKTOP owns the disappearing-message timers');
  const reportOwned = await owned('msgr-15-8-desktop.yaml');
  assert.deepEqual(reportOwned, ['chats.report'], 'MSGR-15.8-DESKTOP owns Report on a message request');
  const deleteOwned = await owned('msgr-14-7-desktop.yaml');
  assert.deepEqual(deleteOwned, ['messages.delete'], 'MSGR-14.7-DESKTOP owns Delete for me');
  const callHistoryOwned = await owned('msgr-15-15-desktop.yaml');
  assert.deepEqual(callHistoryOwned, ['callHistory.status', 'callHistory.row'], 'MSGR-15.15-DESKTOP owns the call history');
  const usernameOwned = await owned('msgr-16-4-desktop.yaml');
  const voiceOwned = await owned('msgr-14-24-desktop.yaml');
  assert.deepEqual(voiceOwned, ['voice.play', 'voice.pause', 'voice.setSpeed', 'voice.stop', 'voice.status']);
  const recordingOwned = await owned('msgr-14-13-desktop.yaml');
  assert.deepEqual(recordingOwned, ['voice.recordStatus', 'voice.recordList', 'voice.recordDevice', 'voice.recordChoose',
    'voice.recordStart', 'voice.recordStop', 'voice.recordCancel', 'voice.recordSend']);
  assert.deepEqual(usernameOwned, ['username.status', 'username.check', 'username.change', 'username.copyLink', 'username.resetLink'], 'MSGR-16.4-DESKTOP owns Settings > Username');
  const blockOwned = await owned('msgr-15-7-desktop.yaml');
  assert.deepEqual(blockOwned, ['chats.blockStatus', 'chats.block', 'chats.unblock'], 'MSGR-15.7-DESKTOP owns Block / Unblock');
  const aboutOwned = await owned('msgr-16-12-desktop.yaml');
  assert.deepEqual(aboutOwned, ['about.status', 'about.openLink'], 'MSGR-16.12-DESKTOP owns Settings > Help and About');
  const backupsOwned = await owned('msgr-16-9-desktop.yaml');
  assert.deepEqual(backupsOwned, ['backups.status'], 'MSGR-16.9-DESKTOP owns Settings > Secure backups (read-only)');
  const appearanceOwned = await owned('msgr-16-5-desktop.yaml');
  assert.deepEqual(appearanceOwned, ['appearance.status', 'appearance.set'], 'MSGR-16.5-DESKTOP owns the per-device appearance');
  const storiesOwned = await owned('msgr-23-4-desktop.yaml');
  assert.deepEqual(storiesOwned, ['stories.status', 'stories.list', 'stories.setEnabled'], 'MSGR-23.4-DESKTOP owns the Stories list and its local switch');
  const storyPostOwned = await owned('msgr-23-20-desktop.yaml');
  assert.deepEqual(storyPostOwned, ['stories.post'], 'MSGR-23.20-DESKTOP owns posting a text story to My story');
  const storyMediaOwned = await owned('story-media-capabilities.yaml');
  assert.deepEqual(storyMediaOwned, ['stories.postMedia', 'stories.ownMedia']);
  const storyListsOwned = await owned('msgr-23-22-desktop.yaml');
  assert.deepEqual(storyListsOwned, ['stories.customLists', 'stories.customList', 'stories.listCandidates', 'stories.listCandidate', 'stories.createList'], 'MSGR-23.22-DESKTOP owns the story custom lists');
  const storyGroupsOwned = await owned('msgr-23-10-desktop.yaml');
  assert.deepEqual(storyGroupsOwned, ['stories.groupAudiences', 'stories.groupAudience'], 'MSGR-23.10-DESKTOP owns the story group audiences');
  const privacyOwned = await owned('msgr-16-1-desktop.yaml');
  assert.deepEqual(privacyOwned, ['privacy.status', 'privacy.set'], 'MSGR-16.1-DESKTOP owns the Privacy screen');
  const notifyOwned = await owned('msgr-19-6-desktop.yaml');
  assert.deepEqual(notifyOwned, ['notify.next'], 'MSGR-19.6-DESKTOP owns the in-window reaction notification feed');
  const profilesOwned = await owned('msgr-15-18-desktop.yaml');
  assert.deepEqual(profilesOwned, ['profiles.view']);
  const profileEditOwned = await owned('msgr-15-1-desktop.yaml');
  assert.deepEqual(profileEditOwned, ['profiles.editView', 'profiles.editSave', 'profiles.pickPicture'], 'MSGR-15.1-DESKTOP owns editing and publishing the own profile');
  const groupsOwned = await owned('msgr-15-3-desktop.yaml');
  assert.deepEqual(groupsOwned, ['groups.create', 'groups.info', 'groups.pickPicture', 'groups.edit'], 'MSGR-15.3-DESKTOP owns creating a group and editing its info');
  const groupMembersOwned = await owned('msgr-15-4-desktop.yaml');
  assert.deepEqual(groupMembersOwned, ['groups.members', 'groups.setRole', 'groups.remove', 'groups.setPermission', 'groups.leave'], 'MSGR-15.4-DESKTOP owns members, roles, permissions and leave');
  const groupDisbandOwned = await owned('msgr-33-5-desktop.yaml');
  assert.deepEqual(groupDisbandOwned, ['groups.disband'], 'MSGR-33.5-DESKTOP owns disbanding a group');
  const groupAddOwned = await owned('msgr-15-6-desktop.yaml');
  assert.deepEqual(groupAddOwned, ['groups.addCandidates', 'groups.addMembers'], 'MSGR-15.6-DESKTOP owns Add members (and widens groups.members, owned by 15.4, with `add`)');
  const groupInviteOwned = await owned('msgr-15-5-desktop.yaml');
  assert.deepEqual(groupInviteOwned, ['groups.invite', 'groups.inviteSet', 'groups.inviteApproval', 'groups.approve', 'groups.refuse', 'groups.join'], 'MSGR-15.5-DESKTOP owns invite links, approval and joining by link');
  assert.deepEqual(await owned('msgr-6-15-desktop.yaml'), ['groups.avatar'], 'MSGR-6.15-DESKTOP owns showing a group photo');
  const callsOwned = await owned('msgr-15-14-desktop.yaml'); const shotsOwned = await owned('msgr-33-11-desktop.yaml'); assert.deepEqual(shotsOwned, ['screenshots.status', 'screenshots.set'], 'MSGR-33.11-DESKTOP owns the screenshot requirement switch and lock card');
  assert.deepEqual(callsOwned, ['calls.devices', 'calls.device', 'calls.allow', 'calls.choose'], 'MSGR-15.14-DESKTOP owns the Settings > Calls device pickers');
  const storyViewerOwned = await owned('msgr-23-13-desktop.yaml');
  assert.deepEqual(storyViewerOwned, ['stories.open', 'stories.view', 'stories.markViewed', 'stories.media', 'stories.openLink'], 'MSGR-23.13-DESKTOP owns the story viewer');
  assert.deepEqual(await owned('msgr-23-7-desktop.yaml'), ['stories.reply', 'stories.react'], 'MSGR-23.7-DESKTOP owns replying to and reacting to a story');
  assert.deepEqual(await owned('msgr-23-25-desktop.yaml'), ['stories.video', 'stories.frame', 'stories.playback'], 'MSGR-23.25-DESKTOP owns a video story\'s private playback');
  assert.deepEqual(await owned('msgr-23-21-desktop.yaml'), ['stories.pickMedia', 'stories.mediaPreview', 'stories.dropMedia'], 'MSGR-23.21-DESKTOP owns picking a story photo / video in the main process');
  assert.deepEqual(await owned('msgr-18-6-desktop.yaml'), ['nicknames.status', 'nicknames.set'], 'MSGR-18.6-DESKTOP owns a contact\'s private nickname');
  assert.deepEqual(await owned('msgr-14-14-desktop.yaml'), ['viewOnce.status', 'viewOnce.open'], 'MSGR-14.14-DESKTOP owns the protected view-once viewer');
  assert.deepEqual(await owned('msgr-16-2-desktop.yaml'), ['lock.status', 'lock.now', 'lock.unlock', 'lock.set'], 'MSGR-16.2-DESKTOP owns the app lock (cover, Lock now, unlock through the OS, the idle setting)');
  assert.deepEqual(await owned('msgr-16-6-desktop.yaml'), ['notifications.status', 'notifications.set'], 'MSGR-16.6-DESKTOP owns Settings > Notifications\' content level (the OS notifications themselves are main-process only)');
  assert.deepEqual(await owned('msgr-16-8-desktop.yaml'), ['background.status', 'background.set'], 'MSGR-16.8-DESKTOP owns the keep-running-in-the-tray and start-at-login switches (the tray, badge and login item themselves are main-process only)');
  assert.deepEqual(await owned('msgr-16-7-desktop.yaml'), ['chats.mute', 'chats.setMute'], 'MSGR-16.7-DESKTOP owns a chat\'s notification mute and mentions-only (and widens chats.list, owned by 13.2, with `notify`)');
  const callOwned = await owned('msgr-15-9-desktop.yaml');
  assert.deepEqual(callOwned, ['call.status', 'call.place', 'call.accept', 'call.end', 'call.mute', 'call.peer'], 'MSGR-15.9-DESKTOP owns the voice calls');
  const videoOwned = await owned('msgr-15-10-desktop.yaml');
  assert.deepEqual(videoOwned, ['call.camera', 'call.switchCamera', 'call.videoArea'], 'MSGR-15.10-DESKTOP owns the camera controls and the video area (and widens call.status / call.place, owned by 15.9)');
  assert.deepEqual(await owned('msgr-15-11-desktop.yaml'), ['call.window'], 'MSGR-15.11-DESKTOP owns the call window\'s Return to call / Back to chat (and widens call.status, owned by 15.9, with `window`)');
  assert.deepEqual(await owned('msgr-15-12-desktop.yaml'), ['call.shareList', 'call.shareSource', 'call.share', 'call.shareStop'], 'MSGR-15.12-DESKTOP owns the call\'s screen share (and widens call.status with `share` / `shareLabel`)');
  assertOwnedOnce(capabilities, ownedLists);
  assert.match(block('exposedSurface'), /registrationApi: false\n/); assert.match(block('exposedSurface'), /recoveryKeyApi: false\n/);
  assert.deepEqual(items('fields'), Object.keys(capabilities['boundary.status'].response));
  for (const field of Object.keys(capabilities['boundary.status'].response)) {
    assert.match(contract, new RegExp(`\\n      ${field}:\\n        name: ${field}\\n        nullable: false\\n        optional: false\\n`));
  }
});
