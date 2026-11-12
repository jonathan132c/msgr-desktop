'use strict';
// Settings > Help and About (MSGR-16.12-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is
// the frozen window.msgr.invoke bridge over about.status, about.openLink and the existing read-only update.status; text is
// written with textContent only.
//   - Version: about.status's answer (the main process's own app version). Without the bridge or on a refused call it says
//     Unavailable: a version is never made up here.
//   - Release notes of the INSTALLED version: #about-release-notes is filled by the build-generated release-notes.js (loaded
//     just before this script, from package.json's version and release-notes.json) and stamped with data-version; when
//     about.status answers another version (or none), they are withdrawn: another version's notes are never shown as this one's.
//   - Release notes of the NEXT version: ONLY from a verified update offer (update.status ready / installing with an offered
//     version, the MSGR-16.17 / MSGR-16.13 rule: the main process fills those fields only after the signed manifest and artifact
//     verified). Otherwise it says none is offered, honestly: the server's unauthenticated compat.updateUrl is never asked for
//     or shown.
//   - Licenses: #about-licenses is filled by the build-generated licenses.js (loaded just before this script); when it did not
//     run the list stays empty and #about-status says the list is unavailable.
//   - The license link: a trusted activation only (click, or Enter / Space on the button) sends ONE about.openLink {link:
//     'license'}; the main process maps the name to its fixed URL and opens the OS browser. The answer is said in #about-status.
// Read at load and each time Settings opens.
(() => {
  const by = (id) => document.getElementById(id);
  const region = by('about');
  if (!region) return;
  const version = by('about-version'), notesVersion = by('about-notes-version'), notes = by('about-notes');
  const list = by('about-licenses'), open = by('about-license-open'), status = by('about-status');
  const write = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const licensesNote = () => (list.dataset.state === 'ready' ? '' : 'The open-source license list is unavailable in this build.');
  const showNotes = (s) => {
    const verified = s !== null && (s.state === 'ready' || s.state === 'installing') && s.offeredVersion !== '';
    notes.dataset.state = verified ? 'verified' : 'unavailable';
    notesVersion.hidden = !verified;
    write(notesVersion, verified ? `Version ${s.offeredVersion}` : '');
    write(notes, verified ? s.notes : s === null ? 'Release notes are unavailable.'
      : 'No update is offered right now. Its release notes appear here when a verified update is offered.');
  };
  const installed = by('about-release-notes'), installedVersion = by('about-release-version');
  const withdrawInstalled = () => {
    installed.dataset.state = 'unavailable';
    installedVersion.hidden = true;
    write(installedVersion, '');
    write(installed, 'The release notes for this version are unavailable in this build.');
  };
  const showVersion = (s) => {
    write(version, s === null ? 'Unavailable' : s.version); region.dataset.state = s === null ? 'unavailable' : 'ready';
    if (installed.dataset.state === 'ready' && (s === null || installed.dataset.version !== s.version)) withdrawInstalled();
  };
  const bridge = window.msgr;
  if (!bridge) { showVersion(null); showNotes(null); write(status, licensesNote()); return; }
  const read = () => Promise.all([
    bridge.invoke('about.status', {}).then(showVersion, () => showVersion(null)),
    bridge.invoke('update.status', {}).then(showNotes, () => showNotes(null)),
  ]);
  open.disabled = false;
  write(status, licensesNote());
  open.addEventListener('click', (event) => {
    if (!event.isTrusted || open.disabled) return;
    open.disabled = true;
    bridge.invoke('about.openLink', { link: 'license' })
      .then((a) => write(status, a.opened ? 'The license opened in your browser.' : 'The license did not open. Try again in a moment.'),
        () => write(status, 'The license could not be opened.'))
      .finally(() => { open.disabled = false; });
  });
  new MutationObserver(() => { if (document.body.dataset.view === 'settings') void read(); })
    .observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  void read();
})();
