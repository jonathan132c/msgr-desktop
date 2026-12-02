'use strict';
// The own-profile editor (MSGR-15.1-DESKTOP): onboarding step 2 (#onboarding-profile, ids ob-profile-*) and Settings > Profile
// (#profile, ids profile-edit-*), the board's OnboardProfile.dc.html. A classic deferred script wrapped so it adds no global.
// Its only authority is the frozen window.msgr.invoke bridge over three channels:
//   - profiles.editView {}: the prefill (name, about, picture none | set | unknown | picked), read at load, when Settings
//     opens and when the onboarding step shows; it never overwrites fields the user has typed in;
//   - profiles.pickPicture {}: a TRUSTED click on the photo button; the OS picker runs in the main process and the file is
//     checked and stripped in the isolated media worker; this script gets a state word, never a path or a byte;
//   - profiles.editSave {name, about, picture keep | new | remove}: a TRUSTED Save / Continue sends the text AS TYPED (First and
//     Last name joined by one space, the artboard's two fields over the codec's one name): the shared codec alone validates
//     (About's maxlength is the artboard's; First / Last have none, MSGR-11.206-DESKTOP). Continue / Save stay disabled
//     without a first name (the artboard's "Add your first name to continue"), which then carries data-warn (the artboard's
//     warn border).
// Each answer is said in the editor's polite note (textContent only); a refusal or error also sets the note's data-warn (the
// warn colour), and an unavailable or failed prefill is said there at load (MSGR-11.206-DESKTOP). After a saved onboarding answer it writes
// #onboarding-profile[data-saved], which onboarding.js turns into the next step. Nothing is stored here; nothing logs.
(() => {
  const by = (id) => document.getElementById(id);
  const bridge = window.msgr;
  if (!bridge) return;
  const copy = Object.freeze({
    hint: { none: 'Optional. Your initials show until you add one.', set: 'Your photo is published.', unknown: 'Your photo was set on another device.',
      picked: 'New photo chosen. It is published when you save.' },
    pick: { refused: 'That file isn’t a photo this app can read. Choose a JPEG photo.',
      unsupported: 'Choose a JPEG photo. PNG and GIF photos can’t be used as a profile photo yet.',
      failed: 'Couldn’t read that photo. Try again.', unavailable: 'Your profile can’t be changed on this computer right now.' },
    save: { saved: 'Saved. People you message see your new profile.', removed: 'Your photo is removed when you save.',
      refused: 'That profile can’t be saved: the name, about or photo is too long or not allowed. Nothing was changed.',
      picture: 'Your photo was set on another device. Choose it again or remove it to save from this computer.',
      upload: 'The photo couldn’t be uploaded. Nothing was changed. Try again.',
      rejected: 'The server refused the change. Nothing was changed. Try again.',
      offline: 'Can’t reach the server. Nothing was changed. Try again.',
      failed: 'Can’t save right now. Nothing was changed.', unavailable: 'Your profile can’t be changed on this computer right now.' },
  });
  const write = (node, value) => { if (node && node.textContent !== value) node.textContent = value; };
  /** data-warn present only while `on` (written only on change). */
  const warn = (node, on) => { if (!node || node.hasAttribute('data-warn') === on) return; if (on) node.setAttribute('data-warn', ''); else node.removeAttribute('data-warn'); };

  function editor(root, prefix, labels) {
    const el = (part) => by(`${prefix}-${part}`);
    const photo = el('photo'), initials = el('initials'), photoLabel = el('photo-label'), photoHint = el('photo-hint');
    const first = el('first'), last = el('last'), about = el('about'), save = el('save'), note = el('note'), remove = el('remove');
    if (!root || !photo || !first || !last || !about || !save) return null;
    let picture = 'none', choice = 'keep', dirty = false, busy = false;
    const typed = (input) => String(input.value ?? '');
    /** The note's answer: an error (`warned`) also sets its data-warn, a success or a cleared note does not. */
    const say = (value, warned = false) => { write(note, value); warn(note, warned && value !== ''); };
    const paint = () => {
      const f = typed(first).trim(), l = typed(last).trim();
      warn(first, f === '');
      write(initials, ((f[0] ?? '') + (l[0] ?? '')).toUpperCase() || '?');
      save.disabled = f === '' || busy;
      write(save, f === '' ? labels.blocked : labels.save);
      photo.disabled = busy;
      photo.setAttribute('aria-label', picture === 'none' ? 'Add photo' : 'Change photo');
      write(photoLabel, picture === 'none' ? 'Add a photo' : 'Change photo');
      write(photoHint, copy.hint[picture] ?? copy.hint.none);
      if (remove) { remove.hidden = picture === 'none'; remove.disabled = busy; }
      root.dataset.picture = picture;
    };
    // An unready or rejected prefill is said in the note at once (MSGR-11.206-DESKTOP), not first by a refused Save.
    const unavailable = () => { root.dataset.state = 'unavailable'; say(copy.save.unavailable, true); paint(); };
    const load = () => bridge.invoke('profiles.editView', {}).then((v) => {
      if (dirty || busy) return;
      if (v.state !== 'ready') { unavailable(); return; }
      root.dataset.state = 'ready';
      if (note && note.textContent === copy.save.unavailable) say('');
      const at = v.name.indexOf(' ');
      first.value = at < 0 ? v.name : v.name.slice(0, at);
      last.value = at < 0 ? '' : v.name.slice(at + 1);
      about.value = v.about;
      picture = v.picture; choice = v.picture === 'picked' ? 'new' : 'keep';
      paint();
    }, () => { if (!dirty && !busy) unavailable(); });
    for (const input of [first, last, about]) input.addEventListener('input', () => { dirty = true; paint(); });
    photo.addEventListener('click', (event) => {
      if (!event.isTrusted || busy) return;
      busy = true; paint(); say('');
      bridge.invoke('profiles.pickPicture', {}).then((r) => {
        busy = false;
        if (r.state === 'picked') { picture = 'picked'; choice = 'new'; dirty = true; }
        else if (r.state !== 'none') say(copy.pick[r.state] ?? copy.pick.failed, true);
        paint();
      }, () => { busy = false; say(copy.pick.failed, true); paint(); });
    });
    if (remove) remove.addEventListener('click', (event) => {
      if (!event.isTrusted || busy) return;
      picture = 'none'; choice = 'remove'; dirty = true; say(copy.save.removed); paint();
      photo.focus?.();
    });
    save.addEventListener('click', (event) => {
      if (!event.isTrusted || busy || save.disabled) return;
      const f = typed(first).trim(), l = typed(last).trim();
      busy = true; paint(); say('');
      bridge.invoke('profiles.editSave', { name: l ? `${f} ${l}` : f, about: typed(about), picture: choice }).then((r) => {
        busy = false;
        say(copy.save[r.state] ?? copy.save.failed, r.state !== 'saved');
        if (r.state === 'saved') { dirty = false; labels.saved?.(); void load(); }
        paint();
      }, () => { busy = false; say(copy.save.failed, true); paint(); });
    });
    paint();
    return { load };
  }

  const step = by('onboarding-profile');
  const onboarding = editor(step, 'ob-profile', { save: 'Continue', blocked: 'Add your first name to continue',
    saved: () => { step.dataset.saved = String(Number(step.dataset.saved ?? 0) + 1); } });
  const settings = editor(by('profile'), 'profile-edit', { save: 'Save', blocked: 'Add your first name to save' });
  if (onboarding) {
    new MutationObserver(() => { if (!step.hidden) void onboarding.load(); }).observe(step, { attributes: true, attributeFilter: ['hidden'] });
    void onboarding.load();
  }
  if (settings) {
    new MutationObserver(() => { if (document.body.dataset.view === 'settings') void settings.load(); })
      .observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
    void settings.load();
  }
})();
