'use strict';
// Linked-state footer and the launch idle warning (MSGR-12.10-DESKTOP). A classic deferred script wrapped so it adds no
// global. Its only authority is the frozen window.msgr.invoke bridge over idle.status (read-only: a state and whole days
// left before the relay's 45-day idle unlink; it renews nothing). The footer reproduces the design of record's chat-list
// footer (design/msgr/Desktop.dc.html): "Linked to your phone. This computer unlinks after 45 days without use." From day
// 38 it switches to the warning copy naming the days left (data-warn), and the launch banner shows from the FIRST linked
// answer this script receives, which is the app launch (or the window reload after a wipe). While visible, the banner's
// day count follows later polls (MSGR-11.117-DESKTOP). Text is written with textContent only when it changes, so a poll
// does not re-announce the same text in the live region.
(() => {
  const footer = document.getElementById('idle-footer');
  if (!footer) return;
  const by = (id) => document.getElementById(id);
  const text = by('idle-footer-text'), banner = by('idle-banner'), bannerText = by('idle-banner-text');
  const normal = 'Linked to your phone. This computer unlinks after 45 days without use.';
  const days = (n) => (n === 1 ? '1 day' : `${n} days`);
  const warning = (n) => `Linked to your phone. This computer unlinks in ${days(n)} unless it connects to the internet.`;
  const launch = (n) => `This computer has not connected for a while. It unlinks in ${days(n)} unless it connects to the internet; you would then link it again with a new code.`;
  const expired = 'This computer was not used for 45 days, so it is being unlinked.';
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  let launched = false;
  const render = (s) => {
    const left = typeof s.daysLeft === 'number' && Number.isFinite(s.daysLeft) ? Math.max(0, Math.round(s.daysLeft)) : 0;
    const shown = s.state === 'ok' || s.state === 'warning' || s.state === 'expired';
    const warn = s.state === 'warning' || s.state === 'expired';
    footer.hidden = !shown;
    write(text, !shown ? '' : s.state === 'ok' ? normal : s.state === 'warning' ? warning(left) : expired);
    if (warn) footer.dataset.warn = 'true'; else delete footer.dataset.warn;
    // The launch warning is decided by the first LINKED answer only (at startup the window can ask before the main
    // process has opened the store, which reads as unlinked); a later poll crossing day 38 warns in the footer.
    if (!launched && shown) {
      launched = true;
      banner.hidden = !warn;
    } else if (!warn) banner.hidden = true;
    if (!banner.hidden && warn) write(bannerText, s.state === 'warning' ? launch(left) : expired);
    footer.dataset.state = s.state;
  };
  const bridge = window.msgr;
  if (!bridge) { render({ state: 'unavailable', daysLeft: 0 }); return; }
  // The main process does not push. One timer at a time, re-armed after each answer: every second while not linked (a
  // link made in this window shows the footer), every minute once linked (days change slowly). A rejected request
  // keeps the last successful display and cadence (MSGR-11.61-DESKTOP); before any answer, retry as unlinked.
  let timer = null, lastState = 'unlinked';
  const refresh = () => bridge.invoke('idle.status', {}).then((s) => { render(s); lastState = s.state; return lastState; },
    () => lastState);
  const schedule = (state) => {
    if (timer !== null || state === 'unavailable') return;
    timer = setTimeout(() => { timer = null; void refresh().then(schedule); }, state === 'unlinked' ? 1000 : 60000);
  };
  void refresh().then(schedule);
})();
