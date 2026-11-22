// TEST ONLY: the composer helpers test/compose-ui.test.mjs drives (moved out unchanged for the file-size gate). composer()
// loads the production UI with the composer (fixtures/search/search-ui.mjs `composer: true`); the rest are the MSGR-14.25
// optimistic-send helpers. Each wait is on the effect's own signal.
import assert from 'node:assert/strict';
import { loadSearchUi } from '../search/search-ui.mjs';

export async function composer(f, bridge = f, options = {}) {
  const view = await loadSearchUi(bridge, { ...options, composer: true });
  assert.ok(view.composeLoaded, 'compose.js ran');
  await view.rendered(1);
  const field = view.by('composer-field'), node = view.by('composer'), send = view.by('composer-send');
  const sends = () => view.calls.filter((c) => c.channel === 'messages.send');
  const type = (text) => { field.value = text; field.dispatch('input'); };
  const key = (init) => field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13, ...init });
  const open = async (title) => { const loads = view.signals.transcript.length; view.row(title).click(); await view.until(() => view.signals.transcript.length > loads, `${title} opened`); };
  const answered = (n) => view.until(() => Number(node.dataset.sends ?? 0) >= n, `send ${n} answered`);
  return { view, field, node, send, sends, type, key, open, answered };
}

/** The own bubbles in #transcript showing exactly `text`. */
// The bubble's text: its first part after a leading quote block (MSGR-11.89-DESKTOP) or link-preview card.
export const ownWith = (t, text) => t.children.filter((n) => n.className === 'msg-own'
  && n.children.find((p) => p.className !== 'msg-quote' && p.className !== 'msg-preview')?.textContent === text);
/** Holds each messages.send before it reaches main. This proves optimism before IPC; the harness's holdNextPut separately proves
 * the interval AFTER the IPC answer and BEFORE the relay ack (enqueue does not await the relay). */
export const holding = (f) => {
  const held = [];
  return { held, bridge: { call: (channel, payload) => (channel === 'messages.send'
    ? new Promise((resolve) => { held.push(() => resolve(f.call(channel, payload))); }) : f.call(channel, payload)) } };
};
/** A held send prevents idle(): wait for ALL existing one-second polls to re-arm, their completion signal after tick(). */
export const pollWhileHeld = async (view, name) => {
  await view.until(() => view.timers.some((x) => x.ms === 1000), `${name}: poll armed`);
  const polls = view.timers.filter((x) => x.ms === 1000).length;
  view.tick();
  await view.until(() => view.timers.filter((x) => x.ms === 1000).length >= polls, `${name}: polls completed and re-armed`);
};
export const refreshAfterAck = async (view) => {
  await view.until(() => view.timers.some((x) => x.ms === 1000), 'post-ack transcript poll armed');
  view.tick(); await view.idle();
};
export const navigateTo = async (view, text) => {
  const answers = view.signals.search.length, loads = view.signals.transcript.length;
  view.search(text); await view.searched(answers + 1);
  view.by('search-results').children[0].click();
  await view.until(() => view.signals.transcript.length > loads && view.by('transcript').dataset.state === 'navigated', 'search result opened');
  await view.idle();
};
