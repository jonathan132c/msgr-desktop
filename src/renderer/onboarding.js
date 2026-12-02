'use strict';
// Onboarding (MSGR-12.13-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the frozen
// window.msgr.invoke bridge over onboarding.status / onboarding.username / onboarding.claim / onboarding.complete: where launch
// goes for this linked account (the main process decides from the synced settings and the completion record), the typed
// nickname's availability (the server assigns the two-digit discriminator), the claim of exactly the username it reported
// available, and finishing onboarding. It writes #onboarding[data-state] (undecided | onboarding | done) only from an answer
// of onboarding.status (or a finished onboarding.complete); ui.js turns that into the view. The steps go in order: username
// (no Skip: Continue stays disabled while the field is empty, being checked, invalid, taken or unreachable, and an answer for
// an older text is dropped; an unreachable check is asked again by the status poll, MSGR-11.95-DESKTOP), then profile setup and find contacts, each with Skip; skipping both finishes onboarding with only
// the username. MSGR-15.1-DESKTOP: profile setup's fields and Continue are profile-edit.js's; its saved answer leads on here. Text is written with textContent only. No answer, no write: a failed status poll changes nothing.
(() => {
  const by = (id) => document.getElementById(id);
  const root = by('onboarding');
  const bridge = window.msgr;
  if (!root || !bridge) return;
  const steps = { username: by('onboarding-username'), profile: by('onboarding-profile'), contacts: by('onboarding-contacts') };
  const order = ['username', 'profile', 'contacts'];
  const field = by('onboarding-field'), name = by('onboarding-name'), disc = by('onboarding-disc'), help = by('onboarding-help');
  const next = by('onboarding-next'), skipProfile = by('onboarding-profile-skip'), skipContacts = by('onboarding-contacts-skip'), note = by('onboarding-note');
  const copy = {
    rule: '3 to 32 letters, digits or underscores, not starting with a digit.',
    checking: 'Checking…',
    available: (u) => `${u} is available. The two digits are assigned for you so names can’t be squatted or guessed.`,
    unavailable: 'That username is taken. Try another.',
    offline: 'Can’t check the username right now. Check your connection and try again.',
    expired: 'That username was released. Checking it again…',
    failed: 'Can’t finish right now. Try again.',
  };
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  let step = '', reserved = '', asked = 0, debounce = null, busy = false, inflight = 0;
  // The step's field or heading takes focus once #onboarding is actually shown: ui.js unhides it from a MutationObserver (a
  // microtask after data-state is written), and a hidden element cannot take focus, so a step shown first is focused then.
  const focusStep = () => {
    if (root.hidden || step === '') return;
    const focus = step === 'username' ? name : by(`onboarding-${step}-title`);
    if (focus && typeof focus.focus === 'function') focus.focus();
  };
  new MutationObserver(focusStep).observe(root, { attributes: true, attributeFilter: ['hidden'] });
  const show = (target) => {
    if (step === target) return;
    step = target;
    for (const key of order) steps[key].hidden = key !== target;
    focusStep();
  };
  const setField = (state, text, warn = false) => {
    field.dataset.state = state; write(help, text);
    if (warn) help.dataset.warn = 'true'; else delete help.dataset.warn;
  };
  // The username step: every edit invalidates the previous answer at once (Continue disabled), then asks after a pause.
  const reset = () => { reserved = ''; next.disabled = true; write(next, 'Continue'); write(disc, '.--'); };
  const check = () => {
    debounce = null;
    const text = name.value, ticket = ++asked;
    inflight++;
    bridge.invoke('onboarding.username', { nickname: text }).then((r) => {
      inflight--;
      if (ticket !== asked || name.value !== text || step !== 'username') return;
      if (r.state === 'available' && typeof r.username === 'string' && r.username !== '') {
        reserved = r.username; next.disabled = false; write(next, `Continue as ${r.username}`);
        write(disc, r.username.slice(r.username.lastIndexOf('.'))); setField('available', copy.available(r.username));
      } else if (r.state === 'invalid') setField('invalid', copy.rule, true);
      else if (r.state === 'unavailable') setField('unavailable', copy.unavailable, true);
      else setField('offline', copy.offline, true);
    }, () => { inflight--; if (ticket === asked && name.value === text) setField('offline', copy.offline, true); });
  };
  // An unreachable server is asked again by the status poll (at most once a second, never while a check is in flight), for
  // the unchanged text only: not while typing, claiming, or holding a reservation the claim could not confirm (Continue
  // claims that one again). The field stays `offline` until an answer, so the help text is not re-announced each poll.
  const retry = () => {
    if (step === 'username' && field.dataset.state === 'offline' && name.value !== '' && reserved === '' && debounce === null
      && !busy && inflight === 0) check();
  };
  name.addEventListener('input', () => {
    asked++; reset();
    if (debounce !== null) clearTimeout(debounce);
    debounce = null;
    if (name.value === '') { setField('empty', copy.rule); return; }
    setField('checking', copy.checking);
    debounce = setTimeout(check, 300);
  });
  next.addEventListener('click', () => {
    if (next.disabled || busy || reserved === '') return;
    busy = true; next.disabled = true;
    const username = reserved;
    bridge.invoke('onboarding.claim', { username }).then((r) => {
      busy = false;
      if (r.state === 'claimed') { show('profile'); return; }
      if (r.state === 'expired') { reset(); setField('checking', copy.expired); asked++; check(); return; }
      // Unreachable: the same reservation can be claimed again with Continue.
      next.disabled = false; setField('offline', copy.offline, true);
    }, () => { busy = false; reset(); setField('offline', copy.offline, true); });
  });
  skipProfile.addEventListener('click', () => show('contacts'));
  // MSGR-15.1-DESKTOP: profile-edit.js publishes the step's name / photo; a saved answer moves data-saved, and only then does
  // Continue lead on (a refused or offline save keeps the step, its note says why).
  new MutationObserver(() => { if (step === 'profile') show('contacts'); }).observe(steps.profile, { attributes: true, attributeFilter: ['data-saved'] });
  skipContacts.addEventListener('click', () => {
    if (busy) return;
    busy = true; skipContacts.disabled = true; write(note, '');
    bridge.invoke('onboarding.complete', {}).then((r) => {
      busy = false; skipContacts.disabled = false;
      if (r.done === true) { stop(); root.dataset.state = 'done'; } else write(note, copy.failed);
    }, () => { busy = false; skipContacts.disabled = false; write(note, copy.failed); });
  });

  // Launch routing: onboarding.status every second until it says done (a username the phone syncs meanwhile also ends it).
  let timer = null, stopped = false;
  const stop = () => { stopped = true; if (timer !== null) clearTimeout(timer); timer = null; };
  const apply = (s) => {
    if (s.state === 'onboarding') {
      // The main process knows the claimed step; the renderer only moves forward (a skipped profile step stays skipped).
      // data-state first (ui.js then shows #onboarding, and focusStep() focuses the step once it is visible).
      const at = order.indexOf(s.step === 'profile' ? 'profile' : 'username');
      root.dataset.state = 'onboarding';
      if (step === '' || order.indexOf(step) < at) show(order[at]);
      retry();
    } else if (s.state === 'done') { stop(); root.dataset.state = 'done'; }
    else if (s.state === 'undecided') root.dataset.state = 'undecided';
  };
  const poll = () => {
    timer = null;
    bridge.invoke('onboarding.status', {}).then(apply, () => undefined).then(() => { if (!stopped && timer === null) timer = setTimeout(poll, 1000); });
  };
  poll();
})();
