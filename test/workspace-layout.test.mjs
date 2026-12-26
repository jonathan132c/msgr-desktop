// Gate side of the workspace layout evidence (MSGR-13.1-DESKTOP): `npm run check` cannot boot Electron, so it verifies
// the RETAINED report `npm run layout` (test/layout/probe.mjs) measured in the production-sandboxed window. A report
// counts only if every required check passed AND its source digest matches the code being gated; the gate also
// re-derives the story's proportions from the retained measurements instead of trusting the pass flags alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { authorVerdict, layoutDigest, reportName, reportsDir as reportsBase, repoRoot, requiredChecks, rowTypingVerdict, shotName, ticket, tolerance, widths } from './layout/evidence.mjs';
import { toastShots } from './layout/toasts.mjs';
import { storyComposeVerdict, storyGroupsVerdict, storyListsVerdict, storyTabsVerdict } from './layout/story-compose.mjs';
import { myStoryVerdict } from './layout/my-story.mjs';
import { callVideoHeight, callVideoSceneOk, callVideoWidths, selfRingOk, selfViewOk } from './layout/call-video.mjs';
import { digestDir } from './evidence-dir.mjs';
import { accentFadeExpected, accentFadeShots, accentFadeVerdict } from './layout/accent-fade.mjs';
import { callPlaceVisible, windowSize as callWindow } from './call-media/evidence.mjs';
import { callCardVerdict } from './layout/call-place.mjs';
import { disabledCaseVerdict, disabledVerdict, neutralFadeExpected, neutralFadeShots, neutralFadeVerdict, rowPressCaseVerdict, rowPressCases, rowPressShots, rowPressVerdict,
  settingsRowPressShots } from './layout/neutral-fade.mjs';
import { pressCaseVerdict, pressCases, pressExpected, pressInputs, pressMotionVerdict, pressShots, pressVerdict } from './layout/press.mjs';
import { shotsDotAxVerdict, shotsDotExpected, shotsDotShots, shotsDotVerdict } from './layout/shots-dot.mjs';
import { warnFadeExpected, warnFadeShots, warnFadeVerdict } from './layout/warn-fade.mjs';
import { a11yChecks } from './layout/a11y.mjs';
import { verifiedBadgeAxVerdict, verifiedBadgeExpected, verifiedBadgeGroupVerdict, verifiedBadgeShots, verifiedBadgeVerdict } from './layout/verified-badge.mjs';

const pkg = JSON.parse(await readFile(new URL('package.json', repoRoot), 'utf8'));
// Only the current layout digest's <digest16>/ directory counts: a report for any other sources is simply not read.
const digest = await layoutDigest(), reportsDir = digestDir(reportsBase, digest);
const names = (await readdir(reportsDir).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, report: JSON.parse(await readFile(new URL(name, reportsDir), 'utf8')) })));
const near = (value, want, tol) => typeof value === 'number' && Math.abs(value - want) <= tol;

test('at least one retained workspace layout report exists', () => {
  assert.ok(reports.length > 0, 'no report under test/layout/reports/ for the current layout sources: re-run `npm run layout` on a host with a window server after changing them');
});
test('MSGR-11.272 N2 / N3 callCardVerdict fails each regression it is meant to catch, so the retained measurement pins something', () => {
  const warn = 'linear-gradient(135deg, rgb(222, 45, 53) 0%, rgb(176, 24, 32) 100%)', neutral = 'linear-gradient(135deg, rgb(40, 48, 54) 0%, rgb(25, 31, 34) 100%)';
  const good = { mute: { rest: { width: 150, content: 'none', bg: neutral, color: 'rgb(1, 2, 3)' }, pressed: { width: 170, content: '"✓" / ""', bg: 'x', color: 'y' },
    text: 'Mute microphone', ax: { rest: 'Mute microphone', pressed: 'Mute microphone' } },
  end: { inCall: { bg: warn, color: 'rgb(255, 255, 255)' }, ringing: { bg: warn, color: 'rgb(255, 255, 255)' }, ended: { bg: neutral, color: 'rgb(1, 2, 3)' } } };
  assert.equal(callCardVerdict(good).ok, true);
  assert.equal(callCardVerdict({ ...good, mute: { ...good.mute, pressed: { ...good.mute.pressed, content: 'none' } } }).glyph, false, 'no glyph');
  assert.equal(callCardVerdict({ ...good, mute: { ...good.mute, ax: { rest: 'Mute microphone', pressed: '✓ Mute microphone' } } }).name, false, 'the glyph leaked into the name');
  assert.equal(callCardVerdict({ ...good, end: { ...good.end, ended: good.end.inCall } }).neutral, false, 'Close still the warn fade');
  assert.equal(callCardVerdict({ ...good, end: { ...good.end, inCall: { ...good.end.inCall, bg: neutral } } }).warn, false, 'End lost its warn fade');
  assert.equal(callCardVerdict(undefined).ok, false);
});
test('MSGR-11.282 N5e selfRingOk fails each regression it exists to catch, so the retained measurement pins something', () => {
  const ring = [236, 238, 240], sentinel = [200, 60, 160];
  const good = { tile: { x: 0, y: 0, width: 104, height: 139 }, focusVisible: true, ring, width: 2, sentinel, samples: { left: [236, 238, 240], top: [237, 238, 240], control: [201, 61, 160] } };
  assert.equal(selfRingOk(good), true);
  assert.equal(selfRingOk({ ...good, samples: { ...good.samples, left: sentinel } }), false, 'the ring painted UNDER the video: its sample is the video');
  assert.equal(selfRingOk({ ...good, samples: { ...good.samples, top: sentinel } }), false, 'the top edge is the video too');
  assert.equal(selfRingOk({ ...good, focusVisible: false }), false, 'not keyboard focused');
  assert.equal(selfRingOk({ ...good, samples: { ...good.samples, control: [0, 0, 0] } }), false, 'the stream never painted: the control sample is not the video');
  assert.equal(selfRingOk({ ...good, width: 3 }), false, 'a hardcoded or drifted width');
  assert.equal(selfRingOk({ ...good, tile: { ...good.tile, x: -2 } }), false, 'the tile (and its ring) clipped by the page edge');
  assert.equal(selfRingOk({ ...good, ring: sentinel }), false, 'a ring colour that cannot be told from the video');
  assert.equal(selfRingOk(undefined), false);
});
for (const { name, report } of reports) {
  test(`${name}: a passing layout run of the pinned Electron for this ticket`, () => {
    assert.equal(report.ticket, ticket); assert.equal(name, reportName(report.platform, report.arch));
    assert.equal(report.electron, pkg.devDependencies.electron); assert.equal(report.result, 'pass');
  });
  test(`${name}: every required layout check ran and passed`, () => {
    // MSGR-13.11-DESKTOP: test/layout/a11y.mjs's checks run last in the probe (probe.mjs probeA11y), after every requiredChecks entry.
    assert.deepEqual(report.checks.map((c) => c.name), [...requiredChecks, ...a11yChecks]);
    assert.deepEqual(report.checks.filter((c) => c.pass !== true).map((c) => c.name), []);
  });
  test(`MSGR-15.9 ${name}: #call-place re-derived visible from its measurement at the launcher's window size`, () => {
    const m = report.measurements.callPlace;
    assert.ok(callPlaceVisible(m), 'rendered, a non-zero box inside the viewport, hit at its centre');
    assert.deepEqual(m.viewport, { ...callWindow }, 'measured at the launcher\'s window size');
    assert.equal(m.text, 'Call');
  });
  test(`MSGR-15.10 AC1 ${name}: the video card's area clears every control at each width, re-derived from the measured rectangles`, () => {
    const scenes = report.measurements.callVideo;
    assert.deepEqual(scenes.map((s) => s.width), [...callVideoWidths]);
    for (const s of scenes) {
      assert.ok(callVideoSceneOk(s), `${s.width}: area, controls, reported rectangle, camera list and self view fit`);
      assert.deepEqual(s.viewport, { width: s.width, height: callVideoHeight });
      assert.equal(s.list.checked, 'Camera B', 'the checked row is this call\'s own camera');
    }
  });
  test(`MSGR-15.10 AC1 ${name}: the self view moved to every corner and past the edges by real input and stayed inside the video area`, () => {
    const m = report.measurements.selfView;
    assert.ok(selfViewOk(m), 'every stop moved, stayed inside the page and reached the corner it was dragged to');
    const [first, ...rest] = m.stops;
    assert.notDeepEqual(first.rect, m.start, 'a measured delta, not element presence');
    assert.ok(rest.some((s) => s.rect.x !== first.rect.x) && rest.some((s) => s.rect.y !== first.rect.y));
    assert.equal(m.keys.nudge, 16);
    assert.deepEqual(m.page, { width: Math.round(report.measurements.callVideo[0].area.width), height: Math.round(report.measurements.callVideo[0].area.height) });
  });
  test(`MSGR-11.282 N5f ${name}: the measured self view ring (inside the page, in the text colour, over a playing video) re-derived from the retained report`, () => {
    const m = report.measurements.selfRing;
    assert.ok(selfRingOk(m), JSON.stringify(m));
  });
  test(`MSGR-11.272 N2 / N3 ${name}: the pressed Mute's check glyph and the ended Close's neutral fade re-derived from the measured call card`, () => {
    const m = report.measurements.callCard, verdict = callCardVerdict(m);
    assert.deepEqual(verdict, { glyph: true, widens: true, name: true, warn: true, neutral: true, ok: true }, JSON.stringify(m));
    assert.deepEqual([m.mute.ax.rest, m.mute.ax.pressed], ['Mute microphone', 'Mute microphone'], 'the glyph never reaches the accessible name');
    assert.equal(m.end.ended.bg, m.mute.rest.bg, 'the ended Close is the resting neutral fade');
  });
  test(`MSGR-23.4 ${name}: Stories column and controls match the measured artboard dimensions`, () => {
    const m = report.measurements.stories;
    assert.equal(m.list.w, 360); assert.ok(near(m.list.x, m.rail.right, tolerance.rail));
    assert.deepEqual(m.listLine, ['1px', m.listLine[2], m.listLine[2]]);
    assert.deepEqual([m.button.w, m.button.h, m.buttonRadius], [44, 44, '15px']);
    assert.deepEqual([m.title.size, m.title.weight, m.mine.radius], ['28px', '700', '16px']);
    assert.deepEqual(m.rows.map((r) => r.section), ['new', 'viewed']);
    for (const r of m.rows) {
      assert.deepEqual([r.box.h, r.radius, r.avatar.w, r.avatar.h], [64, '14px', 48, 48]);
      assert.ok(near(parseFloat(r.ring), r.section === 'new' ? 2.5 : 2, 0.5), 'Chromium quantizes fractional borders to device pixels');
      assert.equal(r.ink[0], r.ink[1]); assert.equal(r.opacity, r.section === 'viewed' ? '0.8' : '1');
    }
    assert.deepEqual(m.myRing, { width: '2px', style: 'dashed' });
  });
  test(`MSGR-23.4 ${name}: story avatars preserve each shared tint pair and My story is green in both themes`, () => {
    const { avatarTints } = report.measurements.stories;
    assert.deepEqual(avatarTints.map((m) => m.theme), ['dark', 'light']);
    for (const m of avatarTints) {
      assert.deepEqual(m.avatars.map((a) => a.tint), ['neutral', 'orange', 'green', 'blue', 'purple']);
      for (const a of [...m.avatars, m.mine]) {
        assert.equal(a.bg[0], a.bg[1], `${m.theme}/${a.tint ?? 'My story'} background`);
        assert.equal(a.ink[0], a.ink[1], `${m.theme}/${a.tint ?? 'My story'} text`);
      }
      const green = m.avatars.find((a) => a.tint === 'green');
      assert.deepEqual(m.mine, { bg: green.bg, ink: green.ink });
    }
  });
  // MSGR-23.20-DESKTOP AC2 / AC3 / AC6: re-derived from the retained measurement, never the pass flags alone.
  test(`MSGR-23.20 ${name}: New story is a centred 390 px dialog over the rgba(0,0,0,.5) scrim, its canvas measured Ocean, its controls at the artboard's sizes, capped at 700 characters`, () => {
    const m = report.measurements.storyCompose;
    assert.ok(m, 'the report measured New story');
    assert.deepEqual(storyComposeVerdict(m), [true, true, true]);
    assert.equal(m.panel.w, 390); assert.equal(m.scrimBg, 'rgba(0, 0, 0, 0.5)'); assert.deepEqual([m.scrim.w, m.scrim.h], [m.viewport.w, m.viewport.h]);
    assert.ok(Math.abs(m.panel.x - (m.viewport.w - m.panel.right)) <= 1, 'centred horizontally');
    assert.equal(m.canvas.bg, 'rgb(31, 95, 139)', 'the canvas is #1F5F8B'); assert.equal(m.canvas.box.h, 440);
    assert.deepEqual([m.compose.w, m.compose.h, m.compose.y], [44, 44, m.settings.y], 'New story is 44 px beside Story settings');
    assert.equal(m.maxChars, 700, '701 typed, 700 kept');
  });
  // MSGR-23.22-DESKTOP AC1 / AC2: the custom-list row and the New custom list dialog, re-derived from the retained measurement, never the pass flags alone.
  test(`MSGR-23.22 ${name}: the Close friends row, New custom list and the people dialog are measured at the Send to row's and the contact list's values, and Escape closes them in order`, () => {
    const m = report.measurements.storyLists;
    assert.ok(m, 'the report measured the custom lists');
    assert.deepEqual(storyListsVerdict(m), [true, true, true]);
    assert.ok(m.row.box.h >= 48 && m.newRow.box.h >= 48, 'both rows are at least 48 px');
    assert.deepEqual([m.row.line, m.row.lineStyle, m.row.lineColor === m.colors.line, m.newRow.lineColor === m.colors.line], ['1px', 'solid', true, true]);
    assert.deepEqual([m.row.title.size, m.row.title.weight, m.row.sub.size, m.row.sub.color === m.colors.muted], ['15px', '600', '12px', true]);
    assert.deepEqual([m.row.radio.w, m.row.radio.h, m.row.radio.border, m.selected.radioBorder === m.colors.accent, m.selected.dotImage === m.colors.fade], [20, 20, '2px', true, true]);
    assert.deepEqual(m.dialog.rows.map((r) => [r.box.h, r.radius, r.check.w, r.check.radius, r.check.border]), [[56, '14px', 22, '7px', '2px'], [56, '14px', 22, '7px', '2px']]);
    assert.equal(m.dialog.rows[0].check.image, m.colors.fade, 'a checked box takes the accent fade'); assert.equal(m.dialog.field.h, 44);
    assert.ok(m.listClosedByEscape && m.focusOnNew && m.storyClosedByEscape);
  });
  // MSGR-23.10-DESKTOP AC2: the group row's MEASURED height, border and text, re-derived from the retained measurement (never the pass flags alone).
  test(`MSGR-23.10 ${name}: the Tenants Union row is at least 48 px with the Send to row's 1 px line and text sizes, reads "Group story · 23 members" and is selected by a real click`, () => {
    const m = report.measurements.storyLists, g = m?.groupRow;
    assert.ok(g, 'the report measured the group row');
    assert.deepEqual(storyGroupsVerdict(m), [true]);
    assert.ok(g.box.h >= 48, `a row of at least 48 px (measured ${g.box.h})`);
    assert.deepEqual([g.line, g.lineStyle, g.lineColor === m.colors.line], ['1px', 'solid', true]);
    assert.deepEqual([g.title.size, g.title.weight, g.sub.size, g.sub.color === m.colors.muted], ['15px', '600', '12px', true]);
    assert.deepEqual([g.radio.w, g.radio.h, g.radio.border], [20, 20, '2px']);
    assert.deepEqual([g.name, g.meta, m.groupCount, g.afterList], ['Tenants Union', 'Group story · 23 members', 1, true]);
    assert.deepEqual([m.groupSelected.radioBorder === m.colors.accent, m.groupSelected.dotImage === m.colors.fade, m.groupSelected.mine, m.groupSelected.listChecked], [true, true, 'false', 'false']);
  });
  // MSGR-23.21-DESKTOP AC1: the header's segmented control MEASURED (separate from the fake-DOM presence proof), re-derived from the retained measurement.
  test(`MSGR-23.21 ${name}: the Text / Photo / Video tablist measures 3 px padding, a 14 px radius and 14 px 600 type on the surface; the selected tab sits on the raised surface (11 px radius), and a real click on Photo moves it`, () => {
    const m = report.measurements.storyTabs;
    assert.ok(m, 'the report measured the tabs');
    assert.deepEqual(storyTabsVerdict(m), [true, true]);
    assert.deepEqual([m.tablist.radius, m.tablist.padding, m.tablist.size, m.tablist.weight, m.tablist.bg === m.colors.surface], ['14px', '3px', '14px', '600', true]);
    assert.deepEqual(m.tabs.map((t) => [t.text, t.radius, t.padding, t.bg === m.colors.raised]), [['Text', '11px', '8px 16px', true], ['Photo', '11px', '8px 16px', false], ['Video', '11px', '8px 16px', false]]);
    assert.notEqual(m.colors.surface, m.colors.raised, 'the two surfaces are distinguishable, so the selected background really moved');
    assert.deepEqual(m.afterPhoto.tabs.map((t) => t.bg === m.colors.raised), [false, true, false]);
    assert.ok(m.closedByEscape && m.focusOnNew);
  });
  // MSGR-23.19-DESKTOP AC1-AC4: the driven post-then-row flow, re-derived from the retained measurement (never the pass flags alone).
  test(`MSGR-23.19 ${name}: before a post the row has the dashed ring and the bottom-left plus; two posts make it active with the newest preview; the image opens the first story, the rest of the row New story`, () => {
    const m = report.measurements.myStory;
    assert.ok(m, 'the report drove the My story flow');
    assert.deepEqual(myStoryVerdict(m), [true, true, true, true, true]);
    assert.deepEqual([m.none.state, m.none.ring.width, m.none.ring.style, m.none.plus.box.w, m.none.plus.box.h, m.none.thumbnail], ['none', '2px', 'dashed', 24, 24, 0]);
    // MSGR-11.252: the none row draws the line-strong placeholder, never the accent story ring; the preview tile has the viewer tile's weight and 1.15 leading.
    assert.deepEqual([m.none.ring.color === m.colors.lineStrong, m.none.ring.color !== m.colors.accent, m.active.tile.weight, m.active.tile.weight === m.viewer.stageWeight], [true, true, '700', true]);
    assert.ok(Math.abs(parseFloat(m.active.tile.leading) / parseFloat(m.active.tile.size) - 1.15) <= 0.02, 'the preview leading is --sc-text-leading');
    assert.ok(Math.abs(m.none.plus.box.x - (m.none.avatar.x - 4)) <= 1 && Math.abs(m.none.plus.box.bottom - (m.none.avatar.bottom + 4)) <= 1, 'the plus sits at the image\'s bottom-left');
    assert.deepEqual(m.posts.map((p) => p.audience), ['my-story', 'my-story'], 'two posts through New story');
    assert.deepEqual([m.active.state, m.active.ring.style, m.active.ring.color === m.colors.accent, m.active.plus.shown, m.active.tile.text], ['active', 'solid', true, false, 'Second story']);
    assert.deepEqual([m.viewer.hitAvatar, m.viewer.first, m.viewer.second, m.viewer.composeOpened], [true, 'First story', 'Second story', false]);
    assert.deepEqual([m.outside.hitAvatar, m.outside.composeOpen, m.outside.viewerOpen], [false, true, false]);
  });
  // MSGR-23.13-DESKTOP AC7 / AC8 / AC9 / AC5: the story viewer re-derived from the retained measurements, not the pass flags.
  test(`MSGR-23.13 ${name}: the story viewer measures the artboard's stage, flanks, Close, bars, header, caption and focus ring`, () => {
    const { text, photo, running, keyboard, reduced } = report.measurements.storyViewer;
    assert.deepEqual([text.stage.w, text.stage.h, text.radius], [400, 700, '24px']);
    assert.ok(near(text.stage.x - text.prev.right, 28, 1) && near(text.next.x - text.stage.right, 28, 1), 'Previous / Next 28 px from the stage');
    assert.deepEqual([text.prev.w, text.prev.h, text.next.w, text.next.h, text.close.w, text.close.h, text.closeRadius], [48, 48, 48, 48, 44, 44, '15px']);
    assert.deepEqual(running.bars.map((b) => b.h), [3, 3, 3]);
    assert.deepEqual([running.bars[0].x - running.stage.x, running.bars[1].x - running.bars[0].right, running.bars[0].y - running.stage.y], [12, 4, 12]);
    assert.deepEqual([running.avatar.w, running.avatarRadius, running.run.duration], [34, '12px', '5s']);
    assert.deepEqual(running.controls.map((c) => [c.name, c.box.w, c.box.h]), [['Pause', 40, 40], ['Mute', 40, 40], ['More options', 40, 40]]);
    assert.deepEqual([photo.caption.size, photo.caption.opacity, photo.picture.fit, photo.picture.box.w, photo.picture.box.h], ['14px', '0.7', 'contain', 400, 700]);
    assert.deepEqual(text.hints, ['← → previous / next', 'Space pause', 'M mute', 'R reply', 'Esc close']); // MSGR-23.7-DESKTOP: the "R reply" chip
    assert.deepEqual(keyboard.map((k) => k.id), ['story-pause', 'story-mute', 'story-more', 'story-view-link', 'story-reply', 'React ❤️', 'React 😂', 'React 🔥', 'story-next', 'story-close']);
    assert.ok(keyboard.every((k) => k.focus && k.outline !== 'none' && parseFloat(k.width) > 0), 'a visible focus ring on every control');
    assert.deepEqual([reduced.run.name, reduced.run.transform], ['none', 'matrix(0.5, 0, 0, 1, 0, 0)']);
  });
  // MSGR-23.7-DESKTOP AC5: the Reply field, React buttons and held progress re-derived from the retained measurements, not the pass flags.
  test(`MSGR-23.7 ${name}: the Reply field and React buttons measure the artboard's values; R focuses the field with no r typed and its focus holds the bar`, () => {
    const { text, photo, held } = report.measurements.storyViewer, bar = text.reply, end = (b) => b.x + b.w, bottom = (b) => b.y + b.h;
    assert.deepEqual([bar.field.h, bar.radius, bar.border, bar.size, bar.placeholder], [44, '22px', '1px solid rgba(255, 255, 255, 0.35)', '14px', 'Reply to Mara…']);
    assert.deepEqual(bar.buttons.map((b) => [b.box.w, b.box.h, b.radius, b.fill, b.size, b.name]), ['❤️', '😂', '🔥'].map((e) => [40, 40, '20px', 'rgba(255, 255, 255, 0.12)', '18px', `React ${e}`]));
    assert.ok(near(bottom(text.stage) - bottom(bar.bar), 14, 1) && near(bar.bar.x - text.stage.x, 12, 1) && near(end(text.stage) - end(bar.bar), 12, 1), 'bottom 14 px, sides 12 px');
    assert.ok(near(bar.buttons[0].box.x - end(bar.field), 8, 1) && near(bar.buttons[1].box.x - end(bar.buttons[0].box), 8, 1) && near(bar.buttons[2].box.x - end(bar.buttons[1].box), 8, 1), '8 px gaps');
    assert.ok(bottom(photo.caption.box) <= photo.reply.bar.y, 'a photo caption stands above the bar');
    assert.deepEqual([held.heldBefore.active, held.heldBefore.value, held.heldBefore.held, held.heldAfter.held, held.released.held], ['story-reply', '', 'true', 'true', ''], 'real R focused the field and typed no r');
    assert.equal(held.heldAfter.transform, held.heldBefore.transform, 'the held bar did not move across 1.5 s');
    assert.notEqual(held.released.transform, held.heldBefore.transform, 'the released bar runs again');
  });
  // MSGR-11.274-DESKTOP N3: an open More options menu holds the measured bar, re-derived from the retained measurements, not the pass flag.
  test(`MSGR-11.274 N3 ${name}: an open More options menu holds the measured bar; a real Esc lets it run again`, () => {
    const { heldBefore, heldAfter, released } = report.measurements.storyViewer.menu;
    assert.deepEqual([heldBefore.expanded, heldBefore.held, heldAfter.held, released.expanded, released.held], ['true', 'true', 'true', 'false', ''], 'a real click opened the menu; a real Esc closed it');
    assert.equal(heldAfter.transform, heldBefore.transform, 'the held bar did not move across 1.5 s');
    assert.notEqual(released.transform, heldBefore.transform, 'the released bar runs again');
  });
  // MSGR-11.59-DESKTOP N4: re-derived from the retained measurement (932 px before the fix: the cap included the padding).
  test(`MSGR-11.59 N4 ${name}: the link screen's measured layout is 980 px inside the 24 px inline padding`, () => {
    const m = report.measurements.linkWidth;
    assert.equal(m.view, 'link'); assert.ok(m.width >= 980 + 48);
    assert.deepEqual([m.clientWidth, m.layout.w, m.layout.x - m.page.x, m.page.right - m.layout.right], [980, 980, 24, 24]);
  });
  test(`${name}: the report proves the current layout sources (re-run \`npm run layout\` after changing them)`, () => {
    assert.equal(report.sourceDigest, digest);
  });
  test(`${name}: MSGR-11.110 the measured banner button covers the surface, including glyph and padding, at every conversation layout`, () => {
    for (const width of [1280, 800, 600]) {
      const m = report.measurements[`pin-${width}`];
      assert.ok(m, `missing pin-${width}: regenerate with npm run layout`);
      assert.ok(m.row.shown && m.button.shown && m.button.h >= 44);
      assert.ok(Object.values(m.edges).every((v) => typeof v === 'number' && Math.abs(v) <= 1));
      for (const edge of ['x', 'y']) assert.ok(m.glyph[edge] >= m.button[edge]);
      assert.ok(m.glyph.right <= m.button.right && m.glyph.bottom <= m.button.bottom && m.glyph.shown);
      assert.ok(m.padding.length === 2 && m.padding.every((v) => v > 0));
      assert.deepEqual(m.hits.map((h) => h.part), ['left padding', 'glyph', 'text', 'count', 'right padding']);
      assert.ok(m.hits.every((h) => h.button === 'conversation-pinned-open' && h.x >= m.button.x && h.x <= m.button.right
        && h.y >= m.button.y && h.y <= m.button.bottom));
    }
    const live = report.measurements['pin-1280'].live;
    assert.deepEqual(live, { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)',
      display: 'block', visibility: 'visible', hidden: false, ariaHidden: null, role: 'status', politeness: 'polite', atomic: 'true' });
  });
  test(`${name}: >= 900 px the rail is 72 px, the list about 320 px, details about 300 px, the conversation the rest`, () => {
    const m = report.measurements['1280'];
    assert.ok(near(m.rail.w, 72, tolerance.rail), JSON.stringify(m.rail));
    assert.ok(near(m.list.w, 320, tolerance.column)); assert.ok(near(m.details.w, 300, tolerance.column));
    assert.ok(near(m.rail.w + m.list.w + m.conversation.w + m.details.w, 1280, tolerance.edge));
    const collapsed = report.measurements['1280-collapsed'];
    assert.equal(collapsed.details.shown, false); assert.ok(near(collapsed.conversation.w, m.conversation.w + m.details.w, tolerance.edge));
  });
  test(`${name}: below 900 px details overlay the conversation without reflowing it`, () => {
    const open = report.measurements['800'], closed = report.measurements['800-closed'];
    assert.ok(open.details.shown && open.details.x < open.conversation.right && open.details.right > open.conversation.x);
    assert.deepEqual(closed.conversation, open.conversation);
  });
  test(`${name}: below 640 px list and conversation stack, one at a time, full width beside the rail`, () => {
    const conv = report.measurements['600'], list = report.measurements['600-list'];
    assert.ok(conv.conversation.shown && !conv.list.shown && near(conv.conversation.w, 600 - conv.rail.w, tolerance.edge));
    assert.ok(list.list.shown && !list.conversation.shown && near(list.list.w, 600 - list.rail.w, tolerance.edge));
    const uncovered = report.measurements['600-back-details'];
    assert.ok(uncovered.list.shown && !uncovered.details.shown && !uncovered.conversation.shown, 'Back with the details open leaves no slide-over over the list');
  });
  // MSGR-13.4-DESKTOP, re-derived from the MEASURED pills: the design's 36 px / 18 px-radius pills, 8 px apart (on a line and
  // between wrapped lines), All first on the accent, Unread last, above the rows.
  test(`${name}: folder tabs: All | Work | Family | Unread as 36 px pills, 8 px apart, above the rows`, () => {
    const m = report.measurements.folderTabs, t = m.tabs;
    assert.deepEqual(t.map((p) => p.text), ['All', 'Work', 'Family', 'Unread']);
    for (const p of t) { assert.equal(p.box.h, 36); assert.equal(p.radius, '18px'); }
    for (let i = 1; i < t.length; i++) assert.equal(t[i].box.y === t[i - 1].box.y ? t[i].box.x - t[i - 1].box.right : t[i].box.y - t[i - 1].box.bottom, 8);
    assert.equal(t[0].bg, m.accent); assert.ok(t.slice(1).every((p) => !p.selected && p.border === '1px solid'));
    assert.ok(m.strip.bottom <= m.rows.y);
  });
  // MSGR-11.77-DESKTOP N6 / N7, re-derived from the MEASURED boxes: the 256-character pill is one 36 px line inside the strip,
  // its text cut (scrollWidth > clientWidth) by an ellipsis; opening the row menu moves no row and the menu covers the first.
  test(`MSGR-11.77 ${name}: a 256-character folder pill stays one line in the strip; the open row menu covers the rows without moving them`, () => {
    const p = report.measurements.longFolderTab, r = report.measurements.rowMenu;
    assert.deepEqual([p.pill.h, p.chars, p.cut, p.overflow, p.wrap], [36, 256, true, 'ellipsis', 'nowrap']);
    assert.ok(p.pill.x >= p.strip.x && p.pill.right <= p.strip.right, JSON.stringify(p));
    assert.deepEqual([r.rows, r.after], [r.before, r.before], 'every row at the same y with the menu open and after it closed');
    assert.ok(r.menu.shown && r.menu.y <= r.before[0] + 1 && r.menu.bottom > r.before[0], JSON.stringify(r));
  });
  // MSGR-27.22-DESKTOP, re-derived from the MEASURED boxes: the header actions are 3 px apart, 44 px targets, 20 px icons.
  test(`MSGR-27.22 ${name}: measured header action gaps are 3 px; targets 44 px; icons 20 px`, () => {
    const m = report.measurements.headerActions;
    assert.equal(m.columnGap, '3px'); assert.ok(m.buttons.length >= 2, JSON.stringify(m));
    for (const g of m.gaps) assert.ok(Math.abs(g - 3) <= 0.5, JSON.stringify(m.gaps));
    for (const b of m.buttons) {
      assert.equal(b.box.h, 44, b.id);
      if (b.id === 'conversation-call') assert.ok(b.box.w >= 44, b.id); else assert.equal(b.box.w, 44, b.id);
      if (b.svg) assert.deepEqual([b.svg.w, b.svg.h], [20, 20], b.id);
    }
  });
  // MSGR-13.8-DESKTOP AC1/AC2, re-derived from the MEASURED boxes and computed styles, not from element presence.
  test(`${name}: multi-chat: 4 columns at 1600 px and 3 below it, every column at least 320 px, side by side`, () => {
    const wide = report.measurements['1600-multi'], narrow = report.measurements['1599-multi'];
    assert.equal(wide.cols.length, 4); assert.equal(narrow.cols.length, 3);
    for (const m of [wide, narrow]) {
      for (const [i, c] of m.cols.entries()) {
        assert.ok(c.box.shown && c.box.w >= 320, JSON.stringify(c.box));
        if (i > 0) assert.ok(m.cols[i - 1].box.right <= c.box.x, 'columns are disjoint, in order');
      }
    }
    assert.deepEqual(narrow.cols.map((c) => c.name), ['Window 1: Note to Self', 'Window 2: Tenants Union', 'Window 3: Dad'], 'the rightmost non-active column closed');
  });
  test(`${name}: multi-chat: exactly the active column carries the 3 px accent inset and the accent-filled number`, () => {
    for (const m of [report.measurements['1600-multi'], report.measurements['1599-multi']]) {
      assert.equal(m.cols.filter((c) => c.active).length, 1);
      for (const c of m.cols) {
        const line = /inset/.test(c.shadow) && c.shadow.includes('0px 3px 0px') && c.shadow.includes(m.accent);
        assert.equal(line, c.active, c.shadow);
        assert.ok(c.slot.box.shown && c.slot.box.w >= 26 && c.slot.box.h === 26, JSON.stringify(c.slot.box));
        // MSGR-27.16-DESKTOP: the active number fills with the accent FADE (its measured background-image).
        assert.equal(c.slot.bg, c.active ? m.fade : m.raised); if (c.active) assert.equal(c.slot.ink, m.onAccent);
        if (c.active) assert.equal(m.fade, accentFadeExpected.dark.image);
      }
    }
  });
  test(`${name}: multi-chat: at the limit no +N badge shows and the hint names the limit`, () => {
    const wide = report.measurements['1600-multi'], narrow = report.measurements['1599-multi'];
    for (const [m, n] of [[wide, 4], [narrow, 3]]) {
      assert.equal(m.badges.filter((b) => b.shown && b.state === 'add').length, 0);
      assert.equal(m.hint, `All ${n} windows are open. Close one to add another, or click a chat to replace the active window.`);
    }
  });
  // MSGR-13.10-DESKTOP AC2, re-derived from the MEASURED before/after offsets: each relayout really changed the layout
  // (viewport, width or heights) AND the same message stayed at the same offset with the 12 px gap between messages.
  test(`${name}: transcript position: composer growth, resize, image load and multi-chat relayout keep the visible anchor and the 12 px spacing`, () => {
    const a = report.measurements.anchor, held = (x, y) => typeof x === 'number' && typeof y === 'number' && Math.abs(x - y) <= tolerance.anchor;
    const spaced = (s) => JSON.stringify(s.gaps) === '[12]';
    assert.ok(a.start.max - a.start.top <= tolerance.anchor && spaced(a.start) && a.start.overflowAnchor === 'none', 'starts at the newest');
    assert.ok(a.composerBottom.after.client < a.composerBottom.before.client && a.composerBottom.after.max - a.composerBottom.after.top <= tolerance.anchor);
    assert.ok(a.composerAnchored.after.client < a.composerAnchored.before.client && held(a.composerAnchored.before.anchor.at, a.composerAnchored.offset));
    assert.ok(a.resize.after.width < a.resize.before.width && Math.abs(a.resize.after.heights - a.resize.before.heights) > 1 && held(a.resize.before.anchor.at, a.resize.offset));
    assert.ok(a.image.grownBy > 0 && held(a.image.before.anchor.at, a.image.offset));
    assert.ok(a.columnOpen.after.width < a.columnOpen.before.width && held(a.columnOpen.before.anchor.at, a.columnOpen.offset));
    assert.ok(a.columnClose.after.width > a.columnClose.before.width && held(a.columnClose.before.anchor.at, a.columnClose.offset));
    for (const s of [a.composerAnchored.after, a.resize.after, a.image.after, a.columnOpen.after, a.columnClose.after]) assert.ok(spaced(s), JSON.stringify(s.gaps));
  });
  // MSGR-21.3-DESKTOP AC4, re-derived from the MEASURED before/after states around a sent and a received row's real entrance.
  test(`MSGR-21.3-DESKTOP ${name}: a sent and a received row's entrance played, grew the transcript by two rows and kept the newest in view with the 12 px spacing`, () => {
    const { before, after, entrance } = report.measurements.anchor.arrival;
    assert.ok(['recv-in row-grow row-grow send-in', 'fade-only fade-only'].includes(entrance.played.join(' ')), JSON.stringify(entrance));
    assert.ok(entrance.ended.some((e) => e.startsWith('own:')) && entrance.ended.some((e) => e.startsWith('in:')), 'both entrances ended (their own animationend)');
    assert.equal(entrance.delays['in:recv-in'] ?? entrance.delays['in:fade-only'], 70, 'the second arrival started 70 ms later (data-arrive-delay through attr())');
    assert.equal(entrance.delays['own:send-in'] ?? entrance.delays['own:fade-only'], 0);
    for (const s of [before, after]) { assert.ok(s.max - s.top <= tolerance.anchor, 'the newest in view'); assert.equal(JSON.stringify(s.gaps), '[12]'); }
    assert.equal(after.count, before.count + 2); assert.ok(after.max > before.max, 'the layout really grew');
  });
  test(`${name}: transcript position: two columns scroll independently and a handed-back column keeps its own position`, () => {
    const { a0, a1, a2, b0, b1, b2 } = report.measurements.anchor.independent;
    assert.notEqual(b1.top, b0.top); assert.equal(a1.top, a0.top); assert.deepEqual(a1.anchor, a0.anchor, 'scrolling the active column moved nothing in the other');
    assert.notEqual(a2.top, a0.top); assert.equal(b2.top, b1.top); assert.deepEqual(b2.anchor, b1.anchor, 'scrolling the other column moved nothing in the active one');
    const back = report.measurements.anchor.handBack;
    assert.equal(back.after.anchor.ref, back.before.anchor.ref); assert.ok(Math.abs(back.after.top - back.before.top) <= tolerance.anchor);
  });
  // MSGR-12.13-DESKTOP AC1, re-derived from the MEASURED boxes: in the onboarding view only the username step renders.
  test(`${name}: onboarding: only the username step renders (no rail, list, conversation or link screen), as the design's column`, () => {
    const m = report.measurements.onboarding;
    assert.ok(m.onboarding.shown && m.username.shown && !m.profile.shown && !m.contacts.shown, JSON.stringify(m));
    assert.ok(!m.link.shown && !m.rail.shown && !m.list.shown && !m.conversation.shown);
    assert.deepEqual(m.ticks.map((t) => t.box.h), [4, 4, 4]);
    assert.equal(m.field.box.h, 56); assert.equal(m.next.box.h, 52); assert.equal(m.next.disabled, true); assert.equal(m.skips, 0);
  });
  test(`MSGR-11.132-DESKTOP ${name}: short Reply/React rows contain both full-size controls level with the bubble, with no added row or bubble height`, () => {
    const { scenes, controls } = report.measurements.reactionActions;
    assert.deepEqual(scenes.map((m) => m.kind), ['msg', 'msg-own']);
    const inside = (r, outer) => r.x >= outer.x - 1 && r.right <= outer.right + 1 && r.y >= outer.y - 1 && r.bottom <= outer.bottom + 1;
    for (const m of scenes) {
      assert.equal(m.controlSize, 44, 'the existing shared control token');
      assert.equal(m.slotGap, 2); assert.equal(m.rowGap, 12);
      assert.equal(m.row.h, m.baseline.h, `${m.kind}: the row keeps the height of the same row without actions`);
      assert.equal(m.bubble.h, m.baselineBubble.h, `${m.kind}: the painted bubble is not stretched`);
      assert.ok(m.row.h >= m.controlSize, `${m.kind}: the shortest row still holds a full control`);
      assert.ok(inside(m.row, m.transcript) && inside(m.next, m.transcript), 'the adjacent rows fit inside the transcript');
      for (const a of [m.reply, m.react]) {
        assert.ok(a.shown); assert.equal(a.h, m.controlSize); assert.equal(a.w, m.controlSize);
        assert.ok(a.y >= m.row.y && a.bottom <= m.row.bottom + 1, `${m.kind}: action stays within its row vertically`);
        assert.ok(inside(a, m.transcript), `${m.kind}: action stays inside the transcript`);
      }
      assert.equal(m.reply.y, m.row.y); assert.equal(m.react.y, m.row.y, `${m.kind}: React sits level with Reply`);
      assert.ok(near(m.kind === 'msg' ? m.react.x - m.reply.right : m.reply.x - m.react.right, m.slotGap, 1), `${m.kind}: React one slot gap further out`);
      assert.ok(near(m.delete.y - m.row.y, m.controlSize + m.slotGap, 1), 'Delete takes the second slot, below Reply');
      assert.ok(near(m.next.y - m.row.bottom, m.rowGap, 1), 'the existing inter-row gap is preserved');
    }
    assert.deepEqual(controls.map((m) => [m.kind, m.mode]), [['msg', 'no-reply'], ['msg', 'no-react'], ['msg-own', 'no-reply'], ['msg-own', 'no-react']]);
    for (const m of controls) {
      assert.equal(m.row.h, m.baseline.h, `${m.kind}/${m.mode}: no added row height`);
      assert.equal(m.action.h, 44); assert.equal(m.action.y, m.row.y, 'the remaining action stays in its first slot');
      assert.ok(near(m.delete.y - m.row.y, 46, 1), 'Delete stays in its second slot');
    }
  });
  test(`MSGR-11.132-DESKTOP ${name}: React receives actual injected pointer events across the hover bridge and idle actions intercept nothing`, () => {
    const { scenes } = report.measurements.reactionActions;
    assert.equal(scenes.length, 2);
    for (const m of scenes) {
      assert.equal(m.bridge.hovered, true); assert.equal(m.bridge.pointerEvents, 'auto');
      assert.equal(m.hit.react, true, `${m.kind}: elementFromPoint reaches React`);
      assert.equal(m.hit.deliveredMove, 'first-react'); assert.equal(m.hit.deliveredDown, 'first-react');
      assert.equal(m.hit.deliveredClick, 'first-react');
      assert.equal(m.hit.nextHovered, false); assert.equal(m.hit.nextReplyPointerEvents, 'none');
      assert.deepEqual(m.idle.map((a) => a.action), ['first-reply', 'first-react', 'first-delete', 'next-reply', 'next-react', 'next-delete']);
      for (const a of m.idle) { assert.equal(a.opacity, '0'); assert.equal(a.pointerEvents, 'none'); assert.equal(a.hit, false); }
    }
  });
  // MSGR-16.5-DESKTOP AC2, re-derived from the MEASURED type: the larger default text size really moved the rem base, every
  // element's computed size followed it exactly, and shown headings rendered taller; the previews painted the token colours.
  test(`MSGR-16.5-DESKTOP ${name}: type scales with the default text size and the Appearance previews paint the shared tokens`, () => {
    const t = report.measurements.textSize;
    assert.deepEqual(t.defaultFontSizes, [16, 24]); assert.deepEqual(t.root, [16, 24]); assert.equal(t.ratio, 1.5);
    assert.ok(t.textElements > 100 && t.textElements <= t.elements, String(t.textElements)); assert.equal(t.unscaledCount, 0, JSON.stringify(t.unscaled));
    assert.deepEqual(t.fixed, [], 'no element keeps its size when the default text size rises');
    // The text-less exceptions (Chromium's UA control font on icon-only buttons, their SVG and the checkboxes; MSGR-20.6-DESKTOP
    // Settings > Sounds' #sounds-toggle beside the diagnostics one) render no type.
    assert.ok(t.textlessControlFont.elements.every((e) => /^(button|svg|path|circle|rect|input#diagnostics-opt-in|input#sounds-toggle)\b/.test(e)), JSON.stringify(t.textlessControlFont));
    assert.ok(t.headings.length >= 3);
    for (const h of t.headings) {
      assert.ok(Math.abs(h.large.px - h.base.px * 1.5) <= 0.05, h.id);
      assert.ok(h.large.h > h.base.h * 1.5 * 0.85 && h.large.h < h.base.h * 1.5 * 1.15, `${h.id}: ${h.base.h} -> ${h.large.h}`);
    }
    const p = report.measurements.appearancePreviews;
    assert.deepEqual(p.map((x) => x.theme), ['light', 'dark']);
    for (const x of p) {
      // MSGR-27.16-DESKTOP: the outgoing bubbles paint each mode's accent FADE (its background-image).
      assert.deepEqual(x.tokens, { 'light-color-bg': 'rgb(247, 248, 244)', 'dark-color-bg': 'rgb(15, 19, 21)',
        'light-color-accent-fade': accentFadeExpected.light.image, 'dark-color-accent-fade': accentFadeExpected.dark.image });
      for (const c of [x.tokens['light-color-bg'], x.tokens['light-color-accent-fade']]) assert.ok(x.light.includes(c), x.light);
      for (const c of [x.tokens['dark-color-bg'], x.tokens['dark-color-accent-fade']]) assert.ok(x.dark.includes(c), x.dark);
    }
    assert.equal(p[0].light, p[1].light); assert.equal(p[0].dark, p[1].dark);
  });
  // MSGR-11.148-DESKTOP, MEASURED in the production window in both active themes: each card's preview and label/hint group sit
  // 10 px apart and the label and hint 2 px; each preview's border is its own mode's (DesktopSettings.dc.html:136-142) and the
  // same in either theme; the accent is on the outgoing bubble(s); the settings column's 1 px right border is --color-raised.
  test(`MSGR-11.148-DESKTOP ${name}: the Appearance cards' measured gaps, fixed preview borders, accent bubbles and the column border`, () => {
    const p = report.measurements.appearancePreviews;
    assert.deepEqual(p.map((x) => x.theme), ['light', 'dark']);
    for (const x of p) {
      assert.deepEqual(x.cards.map((c) => c.choice), ['system', 'light', 'dark']);
      const border = { system: x.lines['light-color-line-strong'], light: x.lines['light-color-line'], dark: x.lines['dark-color-line'] };
      const lightFade = x.tokens['light-color-accent-fade'], darkFade = x.tokens['dark-color-accent-fade'];
      const accent = { system: [lightFade, darkFade], light: [lightFade], dark: [darkFade] };
      for (const c of x.cards) {
        assert.ok(near(c.previewToGroup, 10, 0.5), `${x.theme}/${c.choice}: preview to group ${c.previewToGroup}`);
        assert.ok(near(c.labelToHint, 2, 0.5), `${x.theme}/${c.choice}: label to hint ${c.labelToHint}`);
        assert.equal(c.border, border[c.choice], `${x.theme}/${c.choice} border`);
        assert.deepEqual(c.outgoing, accent[c.choice], `${x.theme}/${c.choice} accent bubble(s)`);
      }
      assert.deepEqual(x.navBorder, { width: '1px', color: x.lines['color-raised'] });
      assert.notEqual(x.lines['color-raised'], x.lines['color-line'], 'the measured border tells --color-raised from --color-line');
    }
    assert.deepEqual(p[0].lines['light-color-line'], 'rgb(213, 218, 211)'); assert.deepEqual(p[0].lines['dark-color-line'], 'rgb(42, 51, 56)');
    assert.deepEqual(p[0].lines['light-color-line-strong'], 'rgb(169, 178, 172)');
    assert.deepEqual(p[0].cards.map((c) => c.border), p[1].cards.map((c) => c.border), 'the preview borders do not follow the active theme');
  });
  // MSGR-14.28-DESKTOP AC1 / AC2, MEASURED in the production window in both active themes: rows built as search.js builds them
  // and tagged by the production emoji-only.js; the emoji-only rows' text renders at exactly twice the regular rows' size with
  // a transparent bubble, the regular, 3-emoji and mixed rows keep the regular size and the raised / accent bubble, and the
  // bubble-less own row's text and meta take the regular text / muted colours (time and delivery state stay visible).
  test(`MSGR-14.28-DESKTOP ${name}: emoji-only rows measure 2x the text size with no bubble; 3+ emoji and mixed rows stay regular`, () => {
    const e = report.measurements.emojiOnly;
    assert.deepEqual(e.map((x) => x.theme), ['light', 'dark']);
    for (const { theme, rows, tokens } of e) {
      const [ownEmoji, recvEmoji, own, recv, three, mixed] = rows;
      assert.deepEqual(rows.map((r) => r.tag), ['1', '2', null, null, null, null], theme);
      assert.ok(own.size > 0 && own.size === recv.size, `${theme}: regular size ${own.size}`);
      assert.deepEqual([ownEmoji.size, recvEmoji.size, three.size, mixed.size], [2 * own.size, 2 * recv.size, recv.size, own.size], `${theme}: measured font sizes`);
      assert.deepEqual([ownEmoji.bg, recvEmoji.bg], ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'], `${theme}: no bubble background`);
      assert.deepEqual([own.bg, mixed.bg, recv.bg, three.bg], [tokens['color-accent-fade'], tokens['color-accent-fade'], tokens['color-recv-fade'], tokens['color-recv-fade']], `${theme}: regular bubbles (MSGR-27.15: received = the recv fade)`);
      assert.equal(tokens['color-accent-fade'], accentFadeExpected[theme].image, `${theme}: the own bubble paints the ticket's fade`);
      assert.equal(tokens['color-recv-fade'], theme === 'dark' ? 'linear-gradient(135deg, rgb(74, 83, 88) 0%, rgb(62, 70, 75) 100%)' : 'linear-gradient(135deg, rgb(228, 232, 225) 0%, rgb(213, 218, 211) 100%)', `${theme}: the received bubble paints the recv fade`);
      assert.equal(tokens['color-recv-muted'], theme === 'dark' ? 'rgb(195, 204, 203)' : 'rgb(74, 84, 81)', `${theme}: recv-muted`);
      assert.deepEqual([ownEmoji.color, ownEmoji.meta, recvEmoji.meta, own.meta, recv.meta, three.meta], [tokens['color-text'], tokens['color-muted'], tokens['color-muted'], tokens['color-on-accent-muted'], tokens['color-recv-muted'], tokens['color-recv-muted']], `${theme}: colours`);
      assert.notEqual(tokens['color-muted'], tokens['color-on-accent-muted'], `${theme}: the measured meta colour tells the bubble-less meta from the accent one`);
      assert.equal(ownEmoji.metaSize, own.metaSize, `${theme}: the meta keeps its size`);
    }
  });
  // MSGR-6.11-DESKTOP AC1, MEASURED in the production window in both active themes (the vm DOM has no cascade), re-derived from the
  // retained measurements: group rows built as search.js bubble() builds them. The author line is a visible box, FIRST in the bubble
  // and drawn above the quote block, the file block and the text (order -3 over their -2 / -1), 13 px weight 600 in --color-ink-blue;
  // a long name wraps inside the bubble; a 1-emoji group row keeps its text at twice the size; a direct row has no author line.
  test(`MSGR-6.11-DESKTOP ${name}: a group row's author line measures visible, first and above the quote, file and text in the ink-blue token; a direct row has none`, () => {
    const g = report.measurements.groupAuthor;
    assert.deepEqual(g.map((x) => x.theme), ['light', 'dark']);
    assert.deepEqual(g.map((x) => x.tokens['color-ink-blue']), ['rgb(31, 95, 139)', 'rgb(155, 211, 245)'], '#1F5F8B light, #9BD3F5 dark');
    for (const x of g) {
      assert.equal(x.rows.length, 5, `${x.theme}: plain, quote + file, long name, 1 emoji, direct`);
      assert.deepEqual(authorVerdict(x), { visible: true, order: true, style: true, wrap: true, emoji: true, direct: true }, `${x.theme}: ${JSON.stringify(x.rows)}`);
    }
  });
  // MSGR-22.5-DESKTOP AC1 / AC3, MEASURED in the production window in both active themes (the vm DOM has no cascade): the chat
  // row's .row-typing computes the design's accent, #141A16 light / #F2F4F1 dark (MSGR-27.16-DESKTOP), at 15 px weight 500, and
  // its 4 px dots (flat accent) run the shared typing-bounce 1.2s ease-in-out infinite with 0 / .15s / .3s delays.
  test(`MSGR-22.5-DESKTOP ${name}: the row's typing text and dots measure the accent per theme and the shared bounce`, () => {
    const rt = report.measurements.rowTyping;
    assert.deepEqual(rt.map((x) => x.theme), ['light', 'dark']);
    assert.deepEqual(rt.map((x) => x.typing.color), ['rgb(20, 26, 22)', 'rgb(242, 244, 241)'], '#141A16 light, #F2F4F1 dark');
    for (const x of rt) assert.ok(rowTypingVerdict(x), JSON.stringify(x));
  });
  // MSGR-11.213-DESKTOP nit 3, MEASURED: the list row's dots wrapper has no left padding (ChatListTyping.dc.html: padding-bottom
  // 4px only), while the transcript's #typing dots keep Desktop.dc.html's 1 px (the negative control: the shared rule did not move).
  test(`MSGR-11.213-DESKTOP ${name}: the row's dots wrapper measures no left padding; the transcript row's keeps its 1 px`, () => {
    const rt = report.measurements.rowTyping;
    assert.deepEqual(rt.map((x) => [x.theme, x.pad?.row, x.pad?.transcript]),
      [['light', '0px 0px 4px', '0px 0px 4px 1px'], ['dark', '0px 0px 4px', '0px 0px 4px 1px']]);
  });
  // MSGR-27.16-DESKTOP AC1 / AC7, MEASURED at rest in both themes, re-derived from the retained paint; the two retained PNGs are
  // the screenshots of the New message button, the sent bubble and the unread badge, each theme its own painted frame.
  test(`MSGR-27.16-DESKTOP ${name}: New message, the sent bubble and an unread badge measure the accent fade at rest; both theme screenshots retained`, async () => {
    const m = report.measurements.accentFade;
    for (const theme of ['dark', 'light']) {
      assert.equal(m?.[theme]?.theme, theme); assert.ok(accentFadeVerdict(theme, m[theme]), JSON.stringify(m?.[theme]));
      for (const s of [m[theme].newMessage, m[theme].bubble, m[theme].badge]) assert.equal(s.image, accentFadeExpected[theme].image);
    }
    assert.deepEqual(report.accentFadeScreenshots, accentFadeShots(report.platform, report.arch));
    const shots = await Promise.all(report.accentFadeScreenshots.map((file) => readFile(new URL(file, reportsDir))));
    for (const bytes of shots) assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(!shots[0].equals(shots[1]), 'the dark and light accent-fade screenshots are different frames');
  });
  // MSGR-27.10-DESKTOP AC1 (the shared destructive fill) / AC3 / AC4, MEASURED at rest in both themes and re-derived from the retained
  // numbers (never the pass flags): the folder delete confirmation's Delete button paints the warn fade with on-warn text and the folder
  // menu's Delete item the theme's flat warn text with no fill. The call bar's Leave / mic / Hand raised are a named gap (calls unbuilt).
  test(`MSGR-27.10-DESKTOP ${name}: the delete confirmation measures the warn fade with white text and the folder menu's Delete the flat warn text; both theme screenshots retained`, async () => {
    const m = report.measurements.warnFade;
    for (const theme of ['dark', 'light']) {
      const x = m?.[theme], want = warnFadeExpected[theme];
      assert.equal(x?.theme, theme); assert.ok(warnFadeVerdict(theme, x), JSON.stringify(x));
      assert.deepEqual([x.fade, x.confirm.image, x.confirm.ink, x.menuDelete.ink, x.menuDelete.image], [want.image, want.image, want.ink, want.warn, 'none'], `${theme}: measured paint`);
    }
    assert.notEqual(m.dark.menuDelete.ink, m.light.menuDelete.ink, 'the flat warn follows the theme');
    // The verdict is not vacuous: the neutral menu text and a flat-warn fill are both refused.
    assert.equal(warnFadeVerdict('dark', { ...m.dark, menuDelete: { ...m.dark.menuDelete, ink: 'rgb(238, 241, 236)' } }), false);
    assert.equal(warnFadeVerdict('dark', { ...m.dark, confirm: { ...m.dark.confirm, image: 'none' } }), false);
    assert.deepEqual(report.warnFadeScreenshots, warnFadeShots(report.platform, report.arch));
    const shots = await Promise.all(report.warnFadeScreenshots.map((file) => readFile(new URL(file, reportsDir))));
    for (const bytes of shots) { assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]); assert.ok(bytes.length > 0); }
    assert.ok(!shots[0].equals(shots[1]), 'the dark and light warn-fade screenshots are different frames');
  });
  // MSGR-27.3-DESKTOP AC1-AC5, MEASURED under real mouse / Space / Enter input, re-derived from the retained measurements (not the
  // pass flags): every press grew the held layer exactly 1px per side and 1px rounder, painted the 1px band and nothing beyond,
  // moved no neighbour and left the control's box, padding, outline and fill alone; the two retained PNGs are the held accent button.
  test(`MSGR-27.3-DESKTOP ${name}: the shared press grows six controls 1px under mouse, Space and Enter in both themes; reduced motion holds without a transition; both theme screenshots retained`, async () => {
    const m = report.measurements.press;
    for (const theme of ['dark', 'light']) {
      assert.ok(pressVerdict(theme, m?.[theme]), JSON.stringify(m?.[theme]?.cases?.filter((c) => !pressCaseVerdict(theme, c)).map((c) => [c.name, c.input])));
      assert.deepEqual(m[theme].cases.map((c) => `${c.name}/${c.input}`), pressCases.flatMap((k) => pressInputs.map((input) => `${k.name}/${input}`)));
      for (const c of m[theme].cases) {
        assert.deepEqual(c.during.layer.inset, c.before.border.map((b) => -(b + 1)), `${theme} ${c.name}/${c.input}: 1px outside the border box`);
        assert.deepEqual(c.during.siblings, c.before.siblings, `${theme} ${c.name}/${c.input}: neighbours unchanged`);
        assert.deepEqual([c.during.rect, c.during.padding, c.during.outline], [c.before.rect, c.before.padding, c.before.outline], `${theme} ${c.name}/${c.input}: own box`);
      }
      const accent = m[theme].cases.filter((c) => c.name === 'accent');
      for (const c of accent) assert.deepEqual([c.during.image, c.during.ink], [accentFadeExpected[theme].image, accentFadeExpected[theme].ink]);
      for (const c of m[theme].cases.filter((x) => x.fill === 'raised')) assert.equal(c.during.layer.color, pressExpected[theme].raised);
    }
    assert.ok(pressMotionVerdict(m?.reducedMotion), JSON.stringify(m?.reducedMotion));
    assert.equal(m.reducedMotion.during.layer.duration, '0s');
    assert.deepEqual(report.pressScreenshots, pressShots(report.platform, report.arch));
    const shots = await Promise.all(report.pressScreenshots.map((file) => readFile(new URL(file, reportsDir))));
    for (const bytes of shots) assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(!shots[0].equals(shots[1]), 'the dark and light pressed-state screenshots are different frames');
  });
  // MSGR-27.6-DESKTOP AC1 / AC3 / AC4, MEASURED under real input and re-derived here from the retained numbers (never the pass flags):
  // the Multi button, an unselected chip (built-in and a user folder's) and a received bubble compute the neutral fade in both themes
  // and in System under either OS scheme; a held mouse / Space / Enter on a chat row, a settings navigation row and the pinned bar
  // shows --raised grown 1px with every neighbour in place; a disabled button is flat and does not react. The six retained PNGs are
  // the resting secondary controls and the held rows.
  test(`MSGR-27.6-DESKTOP ${name}: the neutral fade rests on secondary controls and received bubbles, rows and the pinned bar grow 1px under mouse, Space and Enter, a disabled button stays flat; screenshots retained`, async () => {
    const rest = report.measurements.neutralFade, rows = report.measurements.rowPress, off = report.measurements.disabledPress;
    for (const theme of ['dark', 'light']) {
      assert.ok(neutralFadeVerdict(theme, rest?.[theme]), JSON.stringify(rest?.[theme]));
      assert.equal(rest[theme].probe, neutralFadeExpected[theme], `${theme}: the token resolves to the ticket's two stops`);
      for (const row of rest[theme].rows) assert.equal(row.image, neutralFadeExpected[theme], `${theme} ${row.name}: computed background image`);
      assert.ok(rowPressVerdict(theme, rows?.[theme]), JSON.stringify(rows?.[theme]?.cases?.filter((c) => !rowPressCaseVerdict(theme, c)).map((c) => [c.name, c.input])));
      // The probe holds the workspace rows first (chat row, pinned bar), then opens Settings for its navigation row.
      assert.deepEqual(rows[theme].cases.map((c) => `${c.name}/${c.input}`),
        ['chat-row', 'pinned', 'settings-row'].flatMap((n) => pressInputs.map((input) => `${rowPressCases.find((k) => k.name === n).name}/${input}`)));
      for (const c of rows[theme].cases) {
        assert.equal(c.during.layer.color, pressExpected[theme].raised, `${theme} ${c.name}/${c.input}: the held layer is --raised`);
        assert.deepEqual(c.during.layer.inset, c.before.border.map((b) => -(b + 1)), `${theme} ${c.name}/${c.input}: 1px outside the border box`);
        assert.deepEqual(c.during.siblings, c.before.siblings, `${theme} ${c.name}/${c.input}: the rows above and below / the neighbours keep their boxes`);
        assert.equal(c.after.layer.opacity, '0', `${theme} ${c.name}/${c.input}: release restores`);
      }
      assert.ok(disabledVerdict(theme, off?.[theme]), JSON.stringify(off?.[theme]?.cases?.filter((c) => !disabledCaseVerdict(theme, c)).map((c) => [c.name, c.input])));
    }
    // The verdicts are not vacuous: a no-layer measurement and a moved sibling are refused.
    const c0 = rows.dark.cases[0];
    assert.equal(rowPressCaseVerdict('dark', { ...c0, during: { ...c0.during, layer: { ...c0.during.layer, opacity: '0' } } }), false);
    assert.equal(rowPressCaseVerdict('dark', { ...c0, during: { ...c0.during, siblings: c0.during.siblings.map((r, i) => (i === 0 ? [r[0], r[1] + 1, r[2], r[3]] : r)) } }), false);
    const shotFiles = [...neutralFadeShots(report.platform, report.arch), ...rowPressShots(report.platform, report.arch), ...settingsRowPressShots(report.platform, report.arch)];
    assert.deepEqual(report.neutralFadeScreenshots, shotFiles);
    const shots = await Promise.all(shotFiles.map((file) => readFile(new URL(file, reportsDir))));
    for (const bytes of shots) assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    for (const i of [0, 2, 4]) assert.ok(!shots[i].equals(shots[i + 1]), `the dark and light frames of ${shotFiles[i]} differ`);
  });
  // MSGR-30.3-DESKTOP AC1 / AC3 / AC4 / AC5, MEASURED in the production window in both themes and re-derived here from the retained
  // numbers (never the pass flags): the badge's box and 5 px placement on the 44 px avatar, its zero reflow and its escape from the
  // avatar's clip, its computed paint and captured pixels, the header and contact profile title badges at the name's line height and
  // 6 px from it, a group header without one, and the real Chromium accessibility names; the two retained PNGs are the list rows.
  test(`MSGR-30.3-DESKTOP ${name}: the verified badge measures 16 px, 5 px beyond a 44 px avatar's corner, in the artboard's paint, beside the names at 1lh; groups show none; both theme screenshots retained`, async () => {
    const m = report.measurements.verifiedBadge;
    for (const theme of ['dark', 'light']) {
      const x = m?.[theme], verdict = verifiedBadgeVerdict(theme, x);
      assert.ok(verdict.ok, `${theme}: ${JSON.stringify(verdict)}`);
      assert.deepEqual([x.rows.mara.badge.w, x.rows.mara.badge.h, x.rows.mara.avatar.w, x.rows.mara.avatar.h], [16, 16, 44, 44], `${theme}: the badge on its avatar`);
      assert.deepEqual([x.rows.mara.badge.right - x.rows.mara.avatar.right, x.rows.mara.badge.bottom - x.rows.mara.avatar.bottom], [5, 5], `${theme}: 5 px beyond the corner`);
      assert.equal(x.rows.dad.badge, null, `${theme}: an unverified row wears none`);
      assert.deepEqual(x.noReflow.marked, x.noReflow.unmarked, `${theme}: the badge takes no space`);
      assert.deepEqual(x.paint.stops, verifiedBadgeExpected[theme].stops, `${theme}: the fade stops are accent-1 / accent-2`);
      for (const part of [x.header, x.profile]) {
        assert.equal(part.badge.h, part.name.h, `${theme}: as tall as the name's line`); assert.equal(Math.round(part.badge.x - part.name.right), 6, `${theme}: 6 px from the name`);
      }
    }
    assert.ok(verifiedBadgeGroupVerdict(m), JSON.stringify(m?.group));
    assert.ok(verifiedBadgeAxVerdict(m), JSON.stringify(m?.ax));
    assert.deepEqual([m.ax.mara.name, m.ax.dad.ignored], ['Mara Okafor, verified', true]);
    assert.deepEqual(report.verifiedBadgeScreenshots, verifiedBadgeShots(report.platform, report.arch));
    const shots = await Promise.all(report.verifiedBadgeScreenshots.map((file) => readFile(new URL(file, reportsDir))));
    for (const bytes of shots) assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(!shots[0].equals(shots[1]), 'the dark and light verified-badge screenshots are different frames');
  });
  // MSGR-33.8-DESKTOP AC3 / AC4, MEASURED in the production window in both themes and re-derived here from the retained numbers (never the
  // pass flags): the dot's box on the 44 px list avatar (max(8 px, 25 %) = 11 px at its top-left), its zero reflow and its escape from the
  // avatar's clip, its computed paint (--color-warn, a 2 px --color-bg ring) and captured pixels, the same corner dot on the header's and
  // a member's avatar, none on an unflagged row or a flagged group, and the real Chromium accessibility names; the two PNGs are the window.
  test(`MSGR-33.8-DESKTOP ${name}: the screenshot dot measures 11 px at the top-left of a 44 px avatar in the warn fade, ringed in the page background; header and member wear it; groups show none; both theme screenshots retained`, async () => {
    const m = report.measurements.shotsDot;
    for (const theme of ['dark', 'light']) {
      const x = m?.[theme], verdict = shotsDotVerdict(theme, x);
      assert.ok(verdict.ok, `${theme}: ${JSON.stringify(verdict)}`);
      const { jonas } = x.rows;
      assert.deepEqual([jonas.avatar.w, jonas.avatar.h, jonas.dot.box.w, jonas.dot.box.h], [44, 44, 11, 11], `${theme}: the dot on its avatar`);
      assert.deepEqual([jonas.dot.box.x - jonas.avatar.x, jonas.dot.box.y - jonas.avatar.y], [0, 0], `${theme}: at the top-left corner`);
      assert.equal(x.rows.dad.dot.count + x.rows.family.dot.count, 0, `${theme}: an unflagged row and a flagged group wear none`);
      assert.deepEqual(x.noReflow.marked, x.noReflow.unmarked, `${theme}: the dot takes no space`);
      assert.equal(x.paint.image, shotsDotExpected[theme].image, `${theme}: the dot is the resolved --color-warn-fade (MSGR-27.10)`);
      assert.ok(x.paint.ring.includes(shotsDotExpected[theme].ring), `${theme}: the ring is the resolved --color-bg`);
    }
    assert.ok(shotsDotAxVerdict(m), JSON.stringify(m?.ax));
    assert.deepEqual([m.ax.header.name, m.ax.member.name, m.ax.dad.ignored], ['Allows screenshots', 'Allows screenshots', true]);
    assert.deepEqual(report.shotsDotScreenshots, shotsDotShots(report.platform, report.arch));
    const shots = await Promise.all(report.shotsDotScreenshots.map((file) => readFile(new URL(file, reportsDir))));
    for (const bytes of shots) assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(!shots[0].equals(shots[1]), 'the dark and light shots-dot screenshots are different frames');
  });
  test(`${name}: one retained PNG screenshot per measured width`, async () => {
    assert.deepEqual(report.screenshots, widths.map((w) => shotName(report.platform, report.arch, w)));
    for (const file of report.screenshots) {
      const bytes = await readFile(new URL(file, reportsDir));
      assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], file);
    }
  });
  test(`${name}: toasts have measured heights, tokens, keyboard order, motion and theme screenshots`, async () => {
    const t = report.measurements.toasts;
    for (const m of [t.dark, t.light]) {
      assert.equal(m.region.x, 744); assert.equal(m.region.y, 16); assert.equal(m.region.w, 360);
      assert.equal(m.gap, '10px'); assert.ok(Math.abs(m.second.y - m.card.bottom - 10) < 1);
      assert.equal(m.radius, '20px'); assert.equal(m.padding, '14px'); assert.equal(m.border, '1px');
      assert.equal(m.avatar.box.h, 40); assert.equal(m.avatar.radius, '13px');
      assert.equal(m.title.weight, '600'); assert.equal(m.now.size, '12px'); assert.equal(m.body.size, '14px');
      assert.equal(m.dismiss.box.h, 32); assert.equal(m.field.box.h, 38); assert.equal(m.send.box.h, 38);
      assert.equal(m.field.radius, '12px'); assert.equal(m.send.radius, '12px');
      assert.ok(m.controls.every((c) => c.box.h >= 32 && c.box.w >= 32 && c.name));
      assert.equal(m.bg, m.surface); assert.equal(m.avatar.bg, m.green); assert.equal(m.avatar.color, m.accent);
    }
    assert.deepEqual(t.keyboard.map((k) => k.name), ['Open Mara Okafor', 'Dismiss', 'Reply to Mara Okafor', 'Send']);
    assert.ok(t.keyboard.every((k) => k.focus && k.outline !== 'none' && parseFloat(k.width) > 0));
    assert.equal(t.motion.normal.timings[0].duration, 260); assert.equal(t.motion.normal.name, 'toast-in');
    assert.equal(t.motion.normal.easing, 'cubic-bezier(0.2, 0.9, 0.3, 1.1)');
    assert.equal(t.motion.reduced.timings.length, 0); assert.equal(t.motion.reduced.name, 'none');
    assert.deepEqual(report.toastScreenshots, toastShots(report.platform, report.arch));
    const shots = [];
    for (const file of report.toastScreenshots) {
      const bytes = await readFile(new URL(file, reportsDir)); assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
      shots.push(bytes);
    }
    // Each theme's screenshot is its own painted frame: a capture taken before the theme repainted repeats the other one.
    assert.ok(!shots[0].equals(shots[1]), 'the dark and light toast screenshots are different frames');
  });
  test(`${name}: the report carries no host-absolute path`, async () => {
    const text = await readFile(new URL(name, reportsDir), 'utf8');
    assert.doesNotMatch(text, /\/Users\/|\/home\/|[A-Za-z]:[\\/]+Users[\\/]/);
  });
}
