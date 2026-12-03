// MSGR-16.15-DESKTOP: the diagnostics contract record (contracts/msgr-16-15-desktop.yaml) checked against the production
// builders and the capability registry. Split out of test/diagnostics.test.mjs unchanged for the file-size gate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import * as diagnostics from '../dist/main/diagnostics.js';
import { capabilities } from '../dist/main/security.js';

const root = new URL('../', import.meta.url);
const fixturePath = 'test/fixtures/diagnostics/canaries.json';
const { canaries } = JSON.parse(await readFile(new URL(fixturePath, root), 'utf8'));
const markers = Object.entries(canaries).flatMap(([kind, c]) => c.markers.map((marker) => ({ kind, marker })));
/** Every canary marker found in `text` (the same matcher test/diagnostics.test.mjs uses). */
const leaks = (text) => markers.filter(({ marker }) => text.includes(marker)).map(({ kind, marker }) => `${kind}:${marker}`);

const contract = await readFile(new URL('contracts/msgr-16-15-desktop.yaml', root), 'utf8');
const listed = (name, indent = '    ') => [...(contract.match(new RegExp(`^${indent}${name}:\\n((?:${indent}- .*\\n)+)`, 'm'))?.[1] ?? '')
  .matchAll(/- (\S+)/g)].map((m) => m[1]);
test('contract: the record states the exact log-record and crash-extra fields the production builders emit', () => {
  assert.deepEqual(listed('logRecordFields', '  '), Object.keys(diagnostics.redactedRecord('consent.changed')));
  assert.deepEqual(listed('crashExtraFields', '  '), Object.keys(diagnostics.crashExtra({ appVersion: '1.2.3', platform: 'linux', arch: 'x64' })));
  assert.deepEqual(listed('crashRecordFields', '  '), Object.keys(diagnostics.crashRecord('renderer.gone', {}, undefined, {})));
  for (const flag of ['uploadToServer: false', 'memoryDumps: false', 'crashReporter: false']) assert.match(contract, new RegExp(`^  ${flag}$`, 'm'));
  assert.deepEqual(Object.keys(diagnostics.crashCollectionSettings({ optIn: true }, {})), ['uploadToServer', 'memoryDumps', 'crashReporter', 'extra']);
});
test('contract: the record lists the diagnostics capabilities, which with MSGR-12.1, MSGR-16.17 and MSGR-12.6 cover the whole registry', async () => {
  assert.match(contract, /^key: MSGR-16\.15-DESKTOP$/m);
  assert.deepEqual(listed('capabilities'), ['diagnostics.consent', 'diagnostics.setConsent']);
  assert.match(contract, /registrationApi: false\n/); assert.match(contract, /recoveryKeyApi: false\n/);
  assert.deepEqual(listed('fields'), Object.keys(capabilities['diagnostics.consent'].response));
  const base = await readFile(new URL('contracts/msgr-12-1-desktop.yaml', root), 'utf8');
  const baseList = [...base.match(/^  exposedSurface:\n    capabilities:\n((?:    - .*\n)+)/m)[1].matchAll(/- (\S+)/g)].map((m) => m[1]);
  const update = await readFile(new URL('contracts/msgr-16-17-desktop.yaml', root), 'utf8');
  const updateList = [...(update.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const link = await readFile(new URL('contracts/msgr-12-6-desktop.yaml', root), 'utf8');
  const linkList = [...(link.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const unlink = await readFile(new URL('contracts/msgr-12-9-desktop.yaml', root), 'utf8');
  const unlinkList = [...(unlink.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const idle = await readFile(new URL('contracts/msgr-12-10-desktop.yaml', root), 'utf8');
  const idleList = [...(idle.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const delivery = await readFile(new URL('contracts/msgr-12-12-desktop.yaml', root), 'utf8');
  const deliveryList = [...(delivery.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const sync = await readFile(new URL('contracts/msgr-12-7-desktop.yaml', root), 'utf8');
  const syncList = [...(sync.match(/^  capabilities:\n((?:  - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const collection = await readFile(new URL('contracts/msgr-11-126-desktop.yaml', root), 'utf8');
  const collectionList = [...(collection.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  assert.deepEqual(collectionList, ['sync.conversations']);
  const chats = await readFile(new URL('contracts/msgr-13-2-desktop.yaml', root), 'utf8');
  const chatsList = [...(chats.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const search = await readFile(new URL('contracts/msgr-13-3-desktop.yaml', root), 'utf8');
  const searchList = [...(search.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const layout = await readFile(new URL('contracts/msgr-13-8-desktop.yaml', root), 'utf8');
  const layoutList = [...(layout.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const folders = await readFile(new URL('contracts/msgr-13-4-desktop.yaml', root), 'utf8');
  const foldersList = [...(folders.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const folderUndo = await readFile(new URL('contracts/msgr-13-5-desktop.yaml', root), 'utf8');
  const folderUndoList = [...(folderUndo.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const requests = await readFile(new URL('contracts/msgr-13-6-desktop.yaml', root), 'utf8');
  const requestsList = [...(requests.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const messages = await readFile(new URL('contracts/msgr-14-1-desktop.yaml', root), 'utf8');
  const messagesList = [...(messages.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const attachments = await readFile(new URL('contracts/msgr-14-10-desktop.yaml', root), 'utf8');
  const attachmentsList = [...(attachments.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const thumbs = await readFile(new URL('contracts/msgr-14-20-desktop.yaml', root), 'utf8');
  const thumbsList = [...(thumbs.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const viewer = await readFile(new URL('contracts/msgr-14-11-desktop.yaml', root), 'utf8');
  const viewerList = [...(viewer.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const animation = await readFile(new URL('contracts/msgr-14-12-desktop.yaml', root), 'utf8');
  const animationList = [...(animation.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const links = await readFile(new URL('contracts/msgr-14-15-desktop.yaml', root), 'utf8');
  const linksList = [...(links.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const typing = await readFile(new URL('contracts/msgr-14-3-desktop.yaml', root), 'utf8');
  const typingList = [...(typing.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const receipts = await readFile(new URL('contracts/msgr-14-2-desktop.yaml', root), 'utf8');
  const receiptsList = [...(receipts.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const edit = await readFile(new URL('contracts/msgr-14-6-desktop.yaml', root), 'utf8');
  const editList = [...(edit.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const safety = await readFile(new URL('contracts/msgr-15-2-desktop.yaml', root), 'utf8');
  const safetyList = [...(safety.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const onboarding = await readFile(new URL('contracts/msgr-12-13-desktop.yaml', root), 'utf8');
  const onboardingList = [...(onboarding.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const actions = await readFile(new URL('contracts/msgr-13-7-desktop.yaml', root), 'utf8');
  const actionsList = [...(actions.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const preview = await readFile(new URL('contracts/msgr-14-16-desktop.yaml', root), 'utf8');
  const previewList = [...(preview.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const reactions = await readFile(new URL('contracts/msgr-14-5-desktop.yaml', root), 'utf8');
  const reactionsList = [...(reactions.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const pins = await readFile(new URL('contracts/msgr-14-8-desktop.yaml', root), 'utf8');
  const pinsList = [...(pins.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const timers = await readFile(new URL('contracts/msgr-14-9-desktop.yaml', root), 'utf8');
  const timersList = [...(timers.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const report = await readFile(new URL('contracts/msgr-15-8-desktop.yaml', root), 'utf8');
  const reportList = [...(report.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const deletes = await readFile(new URL('contracts/msgr-14-7-desktop.yaml', root), 'utf8');
  const deleteList = [...(deletes.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const username = await readFile(new URL('contracts/msgr-16-4-desktop.yaml', root), 'utf8');
  const usernameList = [...(username.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const block = await readFile(new URL('contracts/msgr-15-7-desktop.yaml', root), 'utf8');
  const blockList = [...(block.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  // MSGR-16.12-DESKTOP: Settings > Help and About.
  const about = await readFile(new URL('contracts/msgr-16-12-desktop.yaml', root), 'utf8');
  const aboutList = [...(about.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  // MSGR-16.9-DESKTOP: Settings > Secure backups (read-only).
  const backups = await readFile(new URL('contracts/msgr-16-9-desktop.yaml', root), 'utf8');
  const backupsList = [...(backups.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  // MSGR-16.5-DESKTOP: the per-device appearance.
  const appearance = await readFile(new URL('contracts/msgr-16-5-desktop.yaml', root), 'utf8');
  const appearanceList = [...(appearance.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  // MSGR-14.24-DESKTOP: received voice-note playback.
  const voice = await readFile(new URL('contracts/msgr-14-24-desktop.yaml', root), 'utf8');
  const voiceList = [...(voice.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const recording = await readFile(new URL('contracts/msgr-14-13-desktop.yaml', root), 'utf8');
  const recordList = [...(recording.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  // MSGR-23.4-DESKTOP: the Stories list and its local switch.
  const stories = await readFile(new URL('contracts/msgr-23-4-desktop.yaml', root), 'utf8');
  const storiesList = [...(stories.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  // MSGR-16.1-DESKTOP: the Privacy screen.
  const privacy = await readFile(new URL('contracts/msgr-16-1-desktop.yaml', root), 'utf8');
  const privacyList = [...(privacy.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  // MSGR-19.6-DESKTOP: the in-window reaction notification feed.
  const notify = await readFile(new URL('contracts/msgr-19-6-desktop.yaml', root), 'utf8');
  const notifyList = [...(notify.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  const profiles = await readFile(new URL('contracts/msgr-15-18-desktop.yaml', root), 'utf8');
  const profilesList = [...(profiles.match(/^  capabilities:\n((?:  - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  // MSGR-18.3-DESKTOP: the contact profile's read-only Username row, just before chats.status.
  const contact = await readFile(new URL('contracts/msgr-18-3-desktop.yaml', root), 'utf8');
  const contactList = [...(contact.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  // MSGR-15.1-DESKTOP: the own-profile editor's three channels.
  const profileEdit = await readFile(new URL('contracts/msgr-15-1-desktop.yaml', root), 'utf8');
  const profileEditList = [...(profileEdit.match(/^  capabilities:\n((?:  - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  assert.deepEqual(profileEditList, ['profiles.editView', 'profiles.editSave', 'profiles.pickPicture']);
  // MSGR-15.3-DESKTOP: creating a group and a group chat's info / edit.
  const groups = await readFile(new URL('contracts/msgr-15-3-desktop.yaml', root), 'utf8');
  const groupsList = [...(groups.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
  assert.deepEqual(groupsList, ['groups.create', 'groups.info', 'groups.pickPicture', 'groups.edit']);
  assert.deepEqual([...baseList, ...listed('capabilities'), ...updateList, ...linkList, ...unlinkList, ...idleList, ...deliveryList, ...syncList, ...collectionList,
    ...contactList, ...chatsList, ...searchList, ...layoutList, ...foldersList, ...folderUndoList, ...requestsList, ...messagesList, ...attachmentsList, ...thumbsList, ...viewerList, ...animationList, ...safetyList, ...linksList, ...receiptsList,
    ...typingList, ...editList, ...onboardingList, ...actionsList, ...previewList, ...reactionsList, ...pinsList, ...timersList, ...reportList, ...deleteList, ...usernameList,
    ...blockList, ...aboutList, ...backupsList, ...appearanceList, ...voiceList, ...recordList, ...storiesList, ...privacyList, ...notifyList, ...profilesList, ...profileEditList, ...groupsList], Object.keys(capabilities));
  assert.match(contract, /uploadToServer: false\n/); assert.match(contract, /defaultOptIn: false\n/);
});
test('contract: the canary fixture digest is pinned so the proof inputs cannot drift silently', async () => {
  const digest = createHash('sha256').update(await readFile(new URL(fixturePath, root))).digest('hex');
  assert.match(contract, new RegExp(`path: ${fixturePath.replaceAll('.', '\\.')}\\n\\s+sha256: ${digest}\\n`));
  assert.deepEqual(leaks(contract), []);
});
