'use strict';
// The own-profile editor (MSGR-15.1-DESKTOP): onboarding step 2 (#onboarding-profile, ids ob-profile-*) and Settings > Profile
// (#profile, ids profile-edit-*), the board's OnboardProfile.dc.html. A classic deferred script wrapped so it adds no global.
// Its only authority is the frozen window.msgr.invoke bridge over three channels:
//   - profiles.editView {}: the prefill (name, about, picture none | set | unknown | picked), read at load, when Settings
//     opens and when the onboarding step shows; it never overwrites fields the user has typed in;
//   - profiles.pickPicture {}: a TRUSTED click on the photo button; the OS picker runs in the main process and the file is
//     checked and stripped in the isolated media worker; this script gets a state word, never a path or a byte;
//   - profiles.editSave {name, about, picture keep | new | remove}: a TRUSTED Save / Continue sends the text AS TYPED (First and
//     Last name joined by one space, the artboard's two fields over the codec's one name): the shared codec alone validates,
//     the maxlengths are the artboard's affordance. Continue / Save stay disabled without a first name (the artboard's
//     "Add your first name to continue").
// Each answer is said in the editor's polite note (textContent only). After a saved onboarding answer it writes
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

  function editor(root, prefix, labels) {
    const el = (part) => by(`${prefix}-${part}`);
    const photo = el('photo'), initials = el('initials'), photoLabel = el('photo-label'), photoHint = el('photo-hint');
    const first = el('first'), last = el('last'), about = el('about'), save = el('save'), note = el('note'), remove = el('remove');
    if (!root || !photo || !first || !last || !about || !save) return null;
    let picture = 'none', choice = 'keep', dirty = false, busy = false;
    const typed = (input) => String(input.value ?? '');
    const paint = () => {
      const f = typed(first).trim(), l = typed(last).trim();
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
    const load = () => bridge.invoke('profiles.editView', {}).then((v) => {
      if (dirty || busy) return;
      root.dataset.state = v.state === 'ready' ? 'ready' : 'unavailable';
      if (v.state !== 'ready') { paint(); return; }
      const at = v.name.indexOf(' ');
      first.value = at < 0 ? v.name : v.name.slice(0, at);
      last.value = at < 0 ? '' : v.name.slice(at + 1);
      about.value = v.about;
      picture = v.picture; choice = v.picture === 'picked' ? 'new' : 'keep';
      paint();
    }, () => undefined);
    for (const input of [first, last, about]) input.addEventListener('input', () => { dirty = true; paint(); });
    photo.addEventListener('click', (event) => {
      if (!event.isTrusted || busy) return;
      busy = true; paint(); write(note, '');
      bridge.invoke('profiles.pickPicture', {}).then((r) => {
        busy = false;
        if (r.state === 'picked') { picture = 'picked'; choice = 'new'; dirty = true; }
        else if (r.state !== 'none') write(note, copy.pick[r.state] ?? copy.pick.failed);
        paint();
      }, () => { busy = false; write(note, copy.pick.failed); paint(); });
    });
    if (remove) remove.addEventListener('click', (event) => {
      if (!event.isTrusted || busy) return;
      picture = 'none'; choice = 'remove'; dirty = true; write(note, copy.save.removed); paint();
      photo.focus?.();
    });
    save.addEventListener('click', (event) => {
      if (!event.isTrusted || busy || save.disabled) return;
      const f = typed(first).trim(), l = typed(last).trim();
      busy = true; paint(); write(note, '');
      bridge.invoke('profiles.editSave', { name: l ? `${f} ${l}` : f, about: typed(about), picture: choice }).then((r) => {
        busy = false;
        write(note, copy.save[r.state] ?? copy.save.failed);
        if (r.state === 'saved') { dirty = false; labels.saved?.(); void load(); }
        paint();
      }, () => { busy = false; write(note, copy.save.failed); paint(); });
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
