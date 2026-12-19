// TEST BUILD ONLY (MSGR-23.4): controller-owned pre-fix proof, following fixtures/backups/prefix-red.mjs.
// Exports a specified base INSIDE this worktree, overlays tests only, builds that base and retains its red output.
// No production source or contract is overlaid; no receipt is written unless the build succeeded and the tests failed.
// MSGR-23.20-DESKTOP: `node test/fixtures/stories/prefix-red.mjs <base> MSGR-23.20` runs the posting suites instead (the
// receive suites' overlay plus the post / compose fixtures) and retains retained/msgr-23-20-desktop-prefix-red.log.
// MSGR-23.22-DESKTOP: `node test/fixtures/stories/prefix-red.mjs <base> MSGR-23.22` runs the four custom-list suites (their fixtures
// and the stored-record golden overlaid) and retains retained/msgr-23-22-desktop-prefix-red.log ONLY when every acceptance test named
// below appears as a FAILING test of that run (a green run, a timeout, an import-only failure or an unrelated failure is not a
// reproduction: the receipt is not written, and the run exits non-zero naming what did not fail).
// MSGR-23.10-DESKTOP: `node test/fixtures/stories/prefix-red.mjs <base> MSGR-23.10` runs the four group-story suites (story-groups-post /
// story-groups / story-groups-ui / story-groups-contract) over their fixtures and retains retained/msgr-23-10-desktop-prefix-red.log under
// the same receipt rule. Left out of its required list, and why: the no-log guard (it passes on the base by construction, nothing logs, and
// proves itself with an in-test positive control) and the measured layout of the group row (it needs the post-fix renderer in Electron).
// MSGR-11.240-DESKTOP: `node test/fixtures/stories/prefix-red.mjs <base> MSGR-11.240` runs the two suites carrying N1 (sliding pool), N2 (a late
// null bundle dropped), N3 (the note cleared by an edit) and N4 (Font style's accessible name), under the same receipt rule, and retains
// retained/msgr-11-240-desktop-prefix-red.log. N5 (accent-fade's exemption) is proven by its own broken-candidate producer, because its
// defect is in the test itself (fixtures/tokens/broken-candidate-msgr-11-240.mjs); nit 6 is a decline with nothing to reproduce.
// MSGR-11.242-DESKTOP: `node test/fixtures/stories/prefix-red.mjs <base> MSGR-11.242` runs the custom-list UI suite carrying N1 (#story-list-note
// is an alert) under the same receipt rule and retains retained/msgr-11-242-desktop-prefix-red.log.
// MSGR-11.244-DESKTOP: `node test/fixtures/stories/prefix-red.mjs <base> MSGR-11.244` runs the three group-story suites carrying N1 (a group
// story's bundle waits bounded by firstFetchWaitMs), N2 (the group listing's reads, resolve() stopping at its match) and N3 (the renderer's
// row calls at most 8 at a time), under the same receipt rule, and retains retained/msgr-11-244-desktop-prefix-red.log. Left out of its
// required list, and why: N1's group-TEXT control and the N2 equivalence controls (names, revision, cap, dedupe, blank titles, pending /
// left / blocked) and N3's supersede check, which pass on the base by construction (they pin that nothing else changed).
// MSGR-11.252-DESKTOP: `node test/fixtures/stories/prefix-red.mjs <base> MSGR-11.252` runs the My story UI suite carrying N2 (the preview tile takes
// the story typography weight and leading) under the same receipt rule and retains retained/msgr-11-252-desktop-prefix-red.log. Left out of its
// required list, and why: the N1 control (nit 1 is a decline: the none state's dashed outline is MSGR-23.4's design of record, so it passes on the
// base by construction apart from its comment assertion, and the measured none-ring colour needs the post-fix renderer in Electron).
// MSGR-23.7-DESKTOP: `node test/fixtures/stories/prefix-red.mjs <base> MSGR-23.7` runs the five story reply / reaction suites (story-reply-contract /
// story-reply / story-reply-capability / story-reply-ui / story-reply-transcript-ui, over fixtures/stories/reply-harness.mjs, the shared message
// harness, the story UI harness and the retained iOS schema snapshot) and retains retained/msgr-23-7-desktop-prefix-red.log ONLY when each
// acceptance test named below appears as a FAILING test of that run (docs/content-schema.md and the contract record stay the base's, so the
// vector and record checks are red there too). Left out of its required list, and why: the no-log guard's positive controls and the
// "without a reply service" case, which pass on the base by construction (nothing there sends), the Android / iOS byte-parity checks (they
// compare the vectors the base lacks only through the first checks) and the measured layout (it needs the post-fix renderer in Electron).
// MSGR-11.275-DESKTOP: `node test/fixtures/stories/prefix-red.mjs <base> MSGR-11.275` runs the video-story nits suite and the playback host suite
// (test/story-video-nits.test.mjs, test/story-video-host.test.mjs, over fixtures/stories/{viewer,video-host,mp4,stories-ui,state}.mjs) under the
// same receipt rule and retains retained/msgr-11-275-desktop-prefix-red.log. Required: N1 (frame() checks revealAllowed), N2 (an aborted digest
// walk), N4 (the poster frame: the host's and the held renderer's) and N5 (a rejected frame ask stops the host; main's stop reaches the host for
// an expired ref). Left out of its required list, and why: N3 (a decline: its comment pin is red on the base only by construction, and the
// re-ask it also pins passes on the base) and the controls (a current mismatch is `decrypt`, a `protected` frame sends no stop), which pass on
// the base by construction.
// MSGR-11.274-DESKTOP: `node test/fixtures/stories/prefix-red.mjs <base> MSGR-11.274` runs the story viewer nits suite (test/story-viewer-nits.test.mjs,
// over fixtures/stories/{viewer,video-host,mp4,stories-ui,state}.mjs) under the same receipt rule and retains
// retained/msgr-11-274-desktop-prefix-red.log. Required: N1 (a not-found answer carrying anything is refused), N2 (a photo's bar and timer
// wait for its picture), N3 (an open More options menu holds the bars), N5 (a failed story shows the failure line alone) and N6 (row() HMACs
// each distinct row key once, memoized). Left out of its required list, and why: N4 (a decline: red on the base only by construction through its
// comment pin; the copies-identical check passes there) and the measured layout of the menu hold (test/layout/stories-viewer.mjs, re-derived by
// workspace-layout.test.mjs; it needs the post-fix renderer in Electron).
// MSGR-11.276-DESKTOP: `node test/fixtures/stories/prefix-red.mjs <base> MSGR-11.276` runs the story reply nits suite (test/story-reply-nits.test.mjs,
// over fixtures/stories/{reply-harness,stories-ui,viewer,video-host,state}.mjs, fixtures/search/search-ui.mjs, fixtures/chats/chats-ui.mjs and
// fixtures/attachments/harness.mjs) under the same receipt rule and retains retained/msgr-11-276-desktop-prefix-red.log. Required: N1 (storyLive asked
// once per distinct story), N2 (stories.view reads members() once), N3 (a story quote carries no role / aria-disabled / aria-label) and N4 (a reply
// settling keeps aria-busy while a reaction is in flight). Left out of its required list, and why: the controls (the outgoing-only window, the
// mirror order, the available / unavailable quotes inside N3, the answers inside N2), which pass on the base by construction.
// MSGR-23.21-DESKTOP: `node test/fixtures/stories/prefix-red.mjs <base> MSGR-23.21` runs the four photo / video story suites (story-media-pick /
// story-media-post / story-media-compose-ui / story-media-contract, over fixtures/stories/{pick-harness,post-harness,story-compose-ui,video-host}.mjs,
// fixtures/attachments/{harness,exif-fixtures}.mjs and the shared message harness) and retains retained/msgr-23-21-desktop-prefix-red.log ONLY when
// each acceptance test named below appears as a FAILING test of that run (by assertion or a thrown error, never an import: the suites read the new
// modules and exports through namespaces and the harnesses through optional imports). Left out of its required list, and why: R4 / R5 / R6 / R11
// and the cancelled-dialog / newer-pick / duplicate-id tests (named regressions and controls: most pass on the base by construction or fail only
// because the pick service is absent), and the measured segmented control (it needs the post-fix renderer in Electron, test/layout/story-compose.mjs).
// The fan-out behind AC3 and AC7 (one upload, one pointer to every device, the 409 correction) pre-exists from MSGR-23.20, so those two are red on the
// base only through the missing pick channel and caption, not through a fan-out defect.
// MSGR-11.279-DESKTOP: `node test/fixtures/stories/prefix-red.mjs <base> MSGR-11.279` runs the story media nits suite (test/story-media-nits.test.mjs, over
// fixtures/stories/{pick-harness,post-harness,story-compose-ui,video-host}.mjs and fixtures/attachments/{harness,exif-fixtures}.mjs) under the same receipt
// rule and retains retained/msgr-11-279-desktop-prefix-red.log. Required: N2 (Discard / a newer pick / the main.ts wiring zero the poster's held upload),
// N3 (load() posts an exact allocation as it is; a video pick holds one buffer), N4 (a pinned story pick holds none of the chat's two slots), N6 (the
// canvas is the tabs' role=tabpanel) and N7 (a group parked by Photo / Video comes back on Text). Left out of its required list, and why: N1 and N5
// (declines: their comment pins are red on the base only by construction, and their controls pass there), and the controls inside N2 / N7 (a landed post, a
// list, an explicit choice, a gone group, a reopened dialog), which pass on the base by construction.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const [base, ticket = 'MSGR-23.4'] = process.argv.slice(2);
if (!/^[0-9a-f]{7,40}$/.test(base ?? '') || !['MSGR-23.4', 'MSGR-23.20', 'MSGR-23.21', 'MSGR-23.22', 'MSGR-23.10', 'MSGR-23.7', 'MSGR-11.240', 'MSGR-11.242', 'MSGR-11.244', 'MSGR-11.252', 'MSGR-11.274', 'MSGR-11.275', 'MSGR-11.276', 'MSGR-11.279'].includes(ticket)) {
  process.stderr.write('usage: node test/fixtures/stories/prefix-red.mjs <base-commit> [MSGR-23.4 | MSGR-23.20 | MSGR-23.21 | MSGR-23.22 | MSGR-23.10 | MSGR-23.7 | MSGR-11.240 | MSGR-11.242 | MSGR-11.244 | MSGR-11.252 | MSGR-11.274 | MSGR-11.275 | MSGR-11.276 | MSGR-11.279]\n'); process.exit(2);
}
const posting = ticket === 'MSGR-23.20', listed = ticket === 'MSGR-23.22', grouped = ticket === 'MSGR-23.10', nits = ticket === 'MSGR-11.240', listNit = ticket === 'MSGR-11.242', groupNits = ticket === 'MSGR-11.244', myStoryNits = ticket === 'MSGR-11.252';
const replied = ticket === 'MSGR-23.7', videoNits = ticket === 'MSGR-11.275', viewerNits = ticket === 'MSGR-11.274';
const replyNits = ticket === 'MSGR-11.276', pickedMedia = ticket === 'MSGR-23.21';
const mediaNits = ticket === 'MSGR-11.279';
const custom = listed || grouped || nits || listNit || groupNits || myStoryNits || replied || videoNits || viewerNits || replyNits || pickedMedia || mediaNits;
const suites = mediaNits
  ? ['test/story-media-nits.test.mjs']
  : pickedMedia
  ? ['test/story-media-pick.test.mjs', 'test/story-media-post.test.mjs', 'test/story-media-compose-ui.test.mjs', 'test/story-media-contract.test.mjs']
  : replyNits
  ? ['test/story-reply-nits.test.mjs']
  : viewerNits
  ? ['test/story-viewer-nits.test.mjs']
  : videoNits
  ? ['test/story-video-nits.test.mjs', 'test/story-video-host.test.mjs']
  : replied
  ? ['test/story-reply-contract.test.mjs', 'test/story-reply.test.mjs', 'test/story-reply-capability.test.mjs', 'test/story-reply-ui.test.mjs', 'test/story-reply-transcript-ui.test.mjs']
  : myStoryNits
  ? ['test/my-story-ui.test.mjs']
  : groupNits
  ? ['test/story-groups-post.test.mjs', 'test/story-groups.test.mjs', 'test/story-groups-ui.test.mjs']
  : listNit
  ? ['test/story-lists-ui.test.mjs']
  : nits
  ? ['test/stories-post.test.mjs', 'test/story-compose-ui.test.mjs']
  : listed
  ? ['test/story-lists-post.test.mjs', 'test/story-lists.test.mjs', 'test/story-lists-ui.test.mjs', 'test/story-lists-contract.test.mjs']
  : grouped
    ? ['test/story-groups-post.test.mjs', 'test/story-groups.test.mjs', 'test/story-groups-ui.test.mjs', 'test/story-groups-contract.test.mjs']
    : posting
    ? ['test/stories-post.test.mjs', 'test/story-compose-ui.test.mjs', 'test/story-contract.test.mjs', 'test/stories-capability.test.mjs', 'test/stories-ui.test.mjs',
      'test/stories.test.mjs', 'test/architecture-record.test.mjs']
    : ['test/stories.test.mjs', 'test/stories-capability.test.mjs', 'test/stories-ui.test.mjs', 'test/story-contract.test.mjs', 'test/settings-nav-ui.test.mjs'];
const overlay = [...suites, ...(custom ? [] : ['test/fixtures/stories/state.mjs', 'test/fixtures/stories/stories-ui.mjs']), 'test/fixtures/settings/dom.mjs',
  'test/fixtures/settings/settings-ui.mjs', 'test/fixtures/messages/harness.mjs',
  ...(posting || custom ? ['test/fixtures/stories/post-harness.mjs', 'test/fixtures/stories/story-compose-ui.mjs'] : []),
  ...(listed || listNit ? ['test/fixtures/stories/list-harness.mjs', 'test/fixtures/stories/story-lists-v1.json'] : []),
  ...(replied ? ['test/fixtures/stories/reply-harness.mjs', 'test/fixtures/stories/stories-ui.mjs', 'test/fixtures/stories/viewer.mjs', 'test/fixtures/stories/ios-content-schema-23-6.md'] : []),
  ...(replyNits ? ['test/fixtures/stories/reply-harness.mjs', 'test/fixtures/search/search-ui.mjs', 'test/fixtures/chats/chats-ui.mjs'] : []),
  ...(pickedMedia || mediaNits ? ['test/fixtures/stories/pick-harness.mjs', 'test/fixtures/stories/video-host.mjs', 'test/fixtures/attachments/harness.mjs', 'test/fixtures/attachments/exif-fixtures.mjs'] : []),
  ...(videoNits || viewerNits || replyNits ? ['test/fixtures/stories/viewer.mjs', 'test/fixtures/stories/video-host.mjs', 'test/fixtures/stories/mp4.mjs', 'test/fixtures/stories/stories-ui.mjs',
    'test/fixtures/stories/state.mjs', 'test/fixtures/attachments/harness.mjs'] : [])];
/** The acceptance tests that must FAIL on the base (each matched by the start of its name), from the ticket's testStrategy. */
const required = mediaNits ? ['MSGR-11.279 N2: Discard after a failed post', 'MSGR-11.279 N2: a newer pick', 'MSGR-11.279 N2: main.ts wires', 'MSGR-11.279 N3: load() posts an exact',
  'MSGR-11.279 N3: a video pick hands', 'MSGR-11.279 N4', 'MSGR-11.279 N6', 'MSGR-11.279 N7: a group selected on Text'] : pickedMedia ? [
  'MSGR-23.21 AC1: the header shows Text, Photo, Video tabs',
  'MSGR-23.21 AC1: stories.pickMedia opens the dialog in main',
  'MSGR-23.21 AC1: the OS dialog filters are Images',
  'MSGR-23.21 AC1: a ref staged through the chat',
  'MSGR-23.21 AC1: stories.mediaPreview asks protection FIRST',
  'MSGR-23.21 AC1: a trusted Choose click sends exactly ONE stories.pickMedia',
  'MSGR-23.21 AC1: the renderer holds no filesystem or network capability',
  'MSGR-23.21 AC1: the photo preview is wiped while the page is hidden',
  'MSGR-23.21 AC2: a picked GPS-EXIF JPEG is staged sanitized',
  'MSGR-23.21 AC2: a picked GPS-EXIF JPEG uploads with no location',
  'MSGR-23.21 AC2: a 31 s video answers tooLong',
  'MSGR-23.21 AC2: a 31 s video shows the main-process note',
  'MSGR-23.21 AC2: the probe\'s failure modes stay distinct',
  'MSGR-23.21 AC2: a photo past the image cap',
  'MSGR-23.21 AC3: a picked image to My story with three accepted recipients uploads once',
  'MSGR-23.21 AC4: Photo and Video with no picked media keep Post disabled',
  'MSGR-23.21 AC4: the caption accepts at most 200 characters',
  'MSGR-23.21 AC4: a caption of 201 code units is refused',
  'MSGR-23.21 AC4: a picked image or video, with or without a caption, asks Discard this story?',
  'MSGR-23.21 AC5: a relay refusal keeps the dialog',
  'MSGR-23.21 AC5: a relay refusal keeps the pending media and caption',
  'MSGR-23.21 AC5: the same pick with another caption is a NEW story',
  'MSGR-23.21 AC5: an UPLOAD failure and an ENVELOPE failure are distinct',
  'MSGR-23.21 AC5: a send stalled past storySendDeadlineMs fails',
  'MSGR-23.21 AC6: encodeMediaStory reproduces the story-photo-group vector byte for byte',
  'MSGR-23.21 AC6: encodeMediaStory throws on anything a receiver would drop whole',
  'MSGR-23.21 AC6: the contract records still declare the story send side',
  'MSGR-23.21 AC6: no log line carries attachment data',
  'MSGR-23.21 AC7: a 409 device mismatch refreshes Alice',
  'MSGR-23.21 AC7: a 410 stale device is re-sealed',
] : replyNits ? ['MSGR-11.276 N1', 'MSGR-11.276 N2', 'MSGR-11.276 N3', 'MSGR-11.276 N4'] : viewerNits ? ['MSGR-11.274 N1', 'MSGR-11.274 N2', 'MSGR-11.274 N3', 'MSGR-11.274 N5', 'MSGR-11.274 N6'] : videoNits ? ['MSGR-11.275 N1', 'MSGR-11.275 N2', 'MSGR-11.275 N4', 'MSGR-11.275 N5'] : replied ? [
  'MSGR-23.7 AC1: R focuses the Reply field',
  'MSGR-23.7 AC1: R, "Count me in" and Enter send exactly ONE text',
  'MSGR-23.7 AC1: the reply\'s sentSync stays inside the closed account-state text',
  'MSGR-23.7 AC1: Enter sends ONE stories.reply',
  'MSGR-23.7 AC2: the reply shows in Mara\'s 1:1 with the quote',
  'MSGR-23.7 AC2: a reply to a photo story quotes',
  'MSGR-23.7 AC2: a reply to a GROUP story',
  'MSGR-23.7 AC3: "React ❤️" sends one story reaction',
  'MSGR-23.7 AC3: "React 😂" sends one story reaction',
  'MSGR-23.7 AC3: "React 🔥" sends one story reaction',
  'MSGR-23.7 AC3: each trusted click on a React button',
  'MSGR-23.7 AC3: the author\'s device shows',
  'MSGR-23.7 AC3: a received story reaction draws',
  'MSGR-23.7 AC4: a received text with storyContext shows',
  'MSGR-23.7 AC4: a received reply draws',
  'MSGR-23.7 AC5: progress stops while the field has focus',
  'MSGR-23.7 AC5: the hint row reads',
  'MSGR-23.7 AC6: docs/content-schema.md carries both vectors',
  'MSGR-23.7 AC6: encodeText with a storyContext and encodeReaction with story',
  'MSGR-23.7 AC6: the contract record declares',
  'MSGR-23.7 AC7: the registry gains exactly stories.reply and stories.react',
  'MSGR-23.7 AC7: a reply and a reaction leave only as libsignal envelopes',
] : myStoryNits ? ['MSGR-11.252 N2'] : groupNits ? ['MSGR-11.244 N1', 'MSGR-11.244 N2', 'MSGR-11.244 N3'] : listNit ? ['MSGR-11.242 N1'] : nits ? ['MSGR-11.240 N1', 'MSGR-11.240 N2', 'MSGR-11.240 N3', 'MSGR-11.240 N4'] : grouped ? [
  'MSGR-23.10 AC1: Tenants Union selected posts ONE group send carrying its groupId and no 1:1 story envelope',
  'MSGR-23.10 AC1: a relay refusal fails with the note and keeps no pending 1:1 story',
  'MSGR-23.10 AC1: the send deadline fails the group post',
  'MSGR-23.10 AC1: a 409 corrects the group devices and re-sends once',
  'MSGR-23.10 AC2: the group row reads Tenants Union / Group story · 23 members',
  'MSGR-23.10 AC2 (renderer): Send to shows the Tenants Union row and posts to it',
  'MSGR-23.10 AC3: the contract record declares the group story send side',
  'MSGR-23.10 AC3: a group story document writes groupId last and round-trips to a member device',
] : listed ? [
  'MSGR-23.22 AC1: Close friends / Custom list · 2 people is listed and a post to it reaches only those two',
  'MSGR-23.22 AC1 (renderer): Send to shows Close friends / Custom list · 2 people and posts to it',
  'MSGR-23.22 AC2: the New custom list candidates are only accepted direct conversations',
  'MSGR-23.22 AC2: a trusted click on New custom list opens the dialog and its checkbox rows are exactly the main-process candidates',
  'MSGR-23.22 AC2: a member blocked after saving is not reached',
  'MSGR-23.22 AC2: a member whose chat became pending after saving is not reached',
  'MSGR-23.22 AC3: a saved list persists across a relaunch; the store bytes hold no plaintext name or aci',
  'MSGR-23.22 AC3: the renderer receives the list only through the main process',
  'MSGR-23.22 AC4: the custom-list stored format round-trips its producer and consumers',
  'MSGR-23.22 AC4: every off-schema variant fails closed',
  'MSGR-23.22 AC4: no log line carries a list name',
] : [];
const receipt = mediaNits ? 'retained/msgr-11-279-desktop-prefix-red.log' : pickedMedia ? 'retained/msgr-23-21-desktop-prefix-red.log' : replyNits ? 'retained/msgr-11-276-desktop-prefix-red.log' : viewerNits ? 'retained/msgr-11-274-desktop-prefix-red.log' : videoNits ?'retained/msgr-11-275-desktop-prefix-red.log' : replied ? 'retained/msgr-23-7-desktop-prefix-red.log' : myStoryNits ? 'retained/msgr-11-252-desktop-prefix-red.log' : groupNits ? 'retained/msgr-11-244-desktop-prefix-red.log' : listNit ?'retained/msgr-11-242-desktop-prefix-red.log' : nits ?'retained/msgr-11-240-desktop-prefix-red.log' : grouped ?'retained/msgr-23-10-desktop-prefix-red.log' : listed ? 'retained/msgr-23-22-desktop-prefix-red.log' : posting ? 'retained/msgr-23-20-desktop-prefix-red.log' : 'retained/prefix-red-stories.log';

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root, timeout: 60_000 });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work], { timeout: 60_000 });
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) {
    await mkdir(new URL('.', `file://${work}${file}`), { recursive: true });
    await cp(`${root}${file}`, `${work}${file}`);
  }
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8', timeout: 600_000 });
  if (build.status !== 0) throw new Error('pre-fix base build did not complete successfully');
  const run = spawnSync(process.execPath, ['--test', ...suites], { cwd: work, encoding: 'utf8', timeout: 600_000, maxBuffer: 256 * 1024 * 1024 });
  if (run.error || run.signal || run.status === null || run.status === 0) throw new Error('pre-fix proof did not produce a completed failing test run');
  if (custom) {
    // A failing test is a `not ok N - name` (TAP) or a `✖ name (Nms)` (spec) line; every required name must be one of them.
    const failing = [...`${run.stdout}\n${run.stderr}`.matchAll(/^\s*(?:not ok \d+ - |✖ )(.+?)(?: \(\d+(?:\.\d+)?ms\))?$/gm)].map((m) => m[1]);
    const missing = required.filter((prefix) => !failing.some((name) => name.startsWith(prefix)));
    if (missing.length > 0) throw new Error(`not a reproduction: these named acceptance tests did not fail on the base:\n  ${missing.join('\n  ')}`);
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = [`# ${ticket}-DESKTOP pre-fix red run.`,
    `# Base: ${base} (git archive); overlaid tests only: ${overlay.join(', ')}.`,
    `# Command: node --test ${suites.join(' ')} (exit ${run.status})`,
    ...(custom ? [`# Receipt rule: written only because the base build succeeded AND each of these ${required.length} named acceptance tests failed on it (assertion or refusal, not an import):`,
      ...required.map((name) => `#   ${name}`)] : []),
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(receipt, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/stories/${receipt}\n`);
} finally { await rm(work, { recursive: true, force: true }); }
