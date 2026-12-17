// MSGR-23.10-DESKTOP (tests named MSGR-23.10 AC3): the contract record of the group story SEND side against the shared
// docs/content-schema.md vectors, the codec's group document (groupId LAST), its production round trip to a member's real libsignal
// device and into the receive rule (stories.ts accept), the registry / preload / launch-probe agreement of the two new channels, and
// that the new modules hold no logger. Production dispatcher / real encrypted store / real libsignal peers: fixtures/stories/post-harness.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { envelopeTypes } from '../dist/main/delivery-codec.js';
import * as codec from '../dist/main/messages-codec.js';
import { capabilities } from '../dist/main/security.js';
import { pad, unpad } from '../dist/main/sync-codec.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { launchSources } from './probe/evidence.mjs';
import { bob, groupId, groupPost, movingDay } from './fixtures/stories/post-harness.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const vectorsOf = (doc) => new Map([...doc.matchAll(/```json vector=(\S+)([^\n]*)\n([^\n]*)\n```/g)].map((m) => [m[1], { attrs: m[2].trim(), line: m[3] }]));
const schema = vectorsOf(await read('docs/content-schema.md'));
const record = async () => parseYamlSubset((await read('contracts/msgr-23-10-desktop.yaml')).replace(/^exposes: \[\]$/m, '').replace(/^storedFormats: none$/m, ''));
const text = { body: 'Rally at noon', background: '#3E6B14', font: 'display' };
const emitted = (opts) => JSON.parse(unpad(codec.encodeStory(1, text, opts)).toString('utf8'));

test('MSGR-23.10 AC3: the contract record declares the group story send side', async () => {
  const mine = await record(), src = await read('contracts/msgr-23-10-desktop.yaml');
  assert.equal(mine.key, 'MSGR-23.10-DESKTOP'); assert.match(src, /^exposes: \[\]$/m); assert.match(src, /^storedFormats: none$/m);
  assert.deepEqual([mine.exposedSurface.registrationApi, mine.exposedSurface.recoveryKeyApi], [false, false]);
  // The two channels: the registry's slice right after stories.createList, and the preload's allow-list, say the same.
  const names = Object.keys(capabilities), at = names.indexOf('stories.createList');
  assert.deepEqual(mine.exposedSurface.capabilities, ['stories.groupAudiences', 'stories.groupAudience']);
  assert.deepEqual(names.slice(at + 1, at + 3), mine.exposedSurface.capabilities);
  assert.match(await read('src/preload/preload.cjs'), /'stories\.createList', 'stories\.groupAudiences', 'stories\.groupAudience',/);
  // The send side is declared against the shared vectors; no vector is added or edited by this ticket.
  const [envelope, kind] = mine.dependsOn;
  assert.deepEqual(envelope.requires.wire.type.enum, [...envelopeTypes]); assert.equal(kind.name, 'content-document-story');
  assert.deepEqual(kind.requires.fields, Object.keys(codec.storyWire));
  assert.deepEqual(kind.requires.vectors, ['story-text', 'story-photo-group']);
  assert.deepEqual([...schema.keys()].filter((name) => name.startsWith('story-')), ['story-text', 'story-photo-group', 'story-text-and-attachment', 'story-http-link',
    // MSGR-23.7-DESKTOP's msgr-ios MSGR-23.6-IOS reply / reaction vectors, added after this ticket (story-reply-contract.test.mjs pins them).
    'story-reply', 'story-reaction'], 'docs/content-schema.md gains no story vector of this ticket');
  assert.equal(mine.sendSide.vector, 'story-text'); assert.equal(mine.sendSide.groupVector, 'story-photo-group');
  // The declared order is the order encodeStory emits, every optional field present, groupId last.
  const order = Object.keys(emitted({ caption: 'c', link: 'https://example.org', groupId }));
  assert.deepEqual(mine.sendSide.fieldOrder, order); assert.equal(order.at(-1), 'groupId');
  assert.match(mine.sendSide.encoding, /groupId LAST, after caption and link/);
  assert.match(mine.sendSide.wire, /ONE PUT \/v1\/groups\/<groupId>\/messages/); assert.match(mine.sendSide.wire, /envelope type story/);
  assert.match(mine.sendSide.wire, /never type story/, 'the hand-offs are not stories');
  assert.match(mine.sendSide.correction, /correctGroupDevices/);
  assert.match(mine.sendSide.producer, /story-lane\.ts sealGroup/);
  assert.ok(mine.sendSide.consumers.some((c) => /stories\.ts accept/.test(c)) && mine.sendSide.consumers.some((c) => /msgr-android/.test(c)));
  assert.match(mine.prerequisites.namedGaps, /no published text \+ groupId vector/); assert.match(mine.prerequisites.deferredObservations, /NOT established here: a live phone receiving a desktop group story/);
  assert.match(mine.postAudience, /group- \+ 32-hex/);
  // The earlier records stay: 23.20's own send side is unchanged and still the groupId-less vector.
  const base = parseYamlSubset(await read('contracts/msgr-23-20-desktop.yaml'));
  assert.equal(base.sendSide.vector, 'story-text'); assert.deepEqual(base.exposedSurface.capabilities, ['stories.post']);
});

test('MSGR-23.10 AC3: a group story document writes groupId last, a groupId-less one stays the story-text vector byte for byte', async () => {
  // Unchanged: the story-text vector without a groupId.
  const vector = schema.get('story-text');
  assert.deepEqual(codec.encodeStory(1767225600000, text, { caption: 'See you there', link: 'https://example.org/rally' }), pad(Buffer.from(vector.line, 'utf8')));
  assert.deepEqual(codec.encodeStory(1, text), codec.encodeStory(1, text, { groupId: null }), 'a null groupId is no groupId');
  // The group form: groupId after caption and link, as msgr-android StoryJson.putStory and the story-photo-group vector order them.
  const photo = JSON.parse(schema.get('story-photo-group').line), keys = Object.keys(photo);
  assert.ok(keys.indexOf('caption') < keys.indexOf('groupId') && keys.at(-1) === 'groupId', 'the shared vector itself ends caption, groupId');
  const withGroup = codec.encodeStory(1767225600000, text, { caption: 'See you there', link: 'https://example.org/rally', groupId });
  assert.equal(unpad(withGroup).toString('utf8'), `${schema.get('story-text').line.slice(0, -1)},"groupId":"${groupId}"}`);
  assert.deepEqual(Object.keys(emitted({ groupId })), ['v', 'kind', 'timestamp', 'text', 'groupId']);
  assert.equal(withGroup.length % 160, 0, 'padded to the content schema block');
  assert.deepEqual(codec.decodePeerDocument(withGroup), { kind: 'story', timestamp: 1767225600000, text, attachment: null, caption: 'See you there',
    link: 'https://example.org/rally', groupId });
  // Anything that is not a lowercase uuid (the synced and relay group id) is never written.
  for (const bad of ['5E1B8A3C-0D2F-4B6A-9C7E-1F2A3B4C5D6E', 'tenants-union', '', 7, {}, `${groupId}x`]) assert.throws(() => codec.encodeStory(1, text, { groupId: bad }), /story refused/, String(bad));
});

test('MSGR-23.10 AC3: a group story document writes groupId last and round-trips to a member device', async () => {
  const t = await groupPost({ extraMembers: 2 });
  try {
    const [row] = await t.groupRows(), at = t.f.h.clock.now;
    assert.equal((await t.postTo(row.ref)).state, 'posted');
    // Sender to member: Bob's real libsignal device decrypts the group batch to the story with that groupId, groupId last.
    const { texts } = await t.f.groupReads(t.f.device(bob));
    assert.equal(texts.length, 1);
    assert.equal(Object.keys(JSON.parse(texts[0])).at(-1), 'groupId');
    const doc = codec.decodePeerDocument(pad(Buffer.from(texts[0], 'utf8')));
    assert.deepEqual([doc.kind, doc.groupId, doc.timestamp, doc.text.body], ['story', groupId, at, movingDay.text]);
    // The receive rule re-run on the new bytes: stored from an active member under THIS group's envelope, refused under another's.
    const other = '99999999-9999-4999-8999-999999999999';
    assert.notEqual(await t.f.stories.accept(bob, { ...doc, timestamp: doc.timestamp + 1, groupId: other }, groupId), null, 'a doc naming another group under this envelope is refused');
    assert.equal(await t.f.stories.accept(bob, doc, groupId), null, 'the posted document is admitted');
  } finally { await t.f.cleanup(); }
});

test('MSGR-23.10 AC3: main.ts composes the group audiences, the poster takes the REQUIRED groups port, the launch probe covers the new modules, and none holds a logger', async () => {
  const main = await read('src/main/main.ts');
  assert.match(main, /import \{ createStoryGroups \} from '\.\/story-groups\.js';/); assert.match(main, /import \{ storyGroupsBoundary \} from '\.\/story-groups-boundary\.js';/);
  assert.match(main, /storyGroups = createStoryGroups\(\{ store: \(\) => openStore, ownAci, members: \(\) => chats\.members\(\) \}\);/);
  assert.match(main, /const storyPoster = createStoryPoster\([^\n]*lists: \(\) => storyLists, groups: \(\) => storyGroups,/);
  assert.match(main, /\.\.\.storyGroupsBoundary\(\(\) => \(link\.context\(\)\.state === 'ready-for-initial-sync' \? storyGroups : null\)\)/);
  assert.match(await read('src/main/stories-post.ts'), /\n  groups\(\): StoryGroups \| null;/, 'the port is required, not optional');
  for (const file of ['src/main/story-groups.ts', 'src/main/story-groups-boundary.ts', 'src/main/story-lane.ts']) {
    assert.ok(launchSources.includes(file), `${file} must invalidate retained security evidence when changed`);
    const source = (await read(file)).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.doesNotMatch(source, /console\.|createDiagnosticLog|process\.std/, `${file} holds no logger`);
  }
  // The size gate the lane keeps: the story lane moved out of messages.ts, which and main.ts stay within it.
  for (const [file, max] of [['src/main/messages.ts', 700], ['src/main/main.ts', 700], ['src/main/security.ts', 700]]) {
    assert.ok((await read(file)).split('\n').length - 1 <= max, `${file} stays within ${max} lines`);
  }
});
