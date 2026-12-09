'use strict';
// New story (MSGR-23.20-DESKTOP), the board's design/msgr/StoryCompose.dc.html as a centred modal (#story-compose; story-compose.css).
// A classic deferred script wrapped so it adds no global; text is written with textContent only and every action fires only on
// a trusted event (event.isTrusted). Its only authority is the frozen window.msgr.invoke bridge over stories.post: the story
// is encoded, addressed and sent by the main process (stories-post.ts), never here.
//   - Opens on a trusted click of the Stories column's My story card (#stories-mine) or its New story button (#stories-compose),
//     remembering that opener; focus goes to the text area. Closing (Cancel, Escape, Discard or a post that landed) resets
//     everything and returns focus to the opener. Cancel / Escape with content (non-blank text or a link) first asks "Discard
//     this story?" (#story-discard, focus on Keep editing; Keep editing returns to the text, its text intact). Tab and
//     Shift+Tab wrap inside whichever dialog is on top, also once a press on the scrim or the panel background left focus on
//     <body> (the keys are read on <body> while the dialog is open).
//   - Font style cycles display -> body -> mono -> display (#story-canvas data-font); the Background colour radio group moves its
//     selection by click or the arrow keys (wrapping; Home / End), roving tabindex, #story-canvas data-background = the swatch's
//     word (moss ... rose), the word stories.post carries (the main process writes the wire hex; story-compose.css paints it).
//     Moss and display are the defaults. Add link opens an inline field: an https URL of at most 2048 UTF-8 bytes becomes the
//     chip, anything else says "Use an https link" (#story-link-note is an alert, the field aria-invalid) and shows no chip.
//   - Post is disabled while the text is blank; a trusted Ctrl/Cmd+Enter posts too. One post at a time (aria-busy). `posted`
//     closes the dialog; any other answer keeps it open with its content and shows the main process's note.
// Signals: #story-compose data-state closed | open | posting | failed and data-posts (answers received).
(() => {
  const by = (id) => document.getElementById(id);
  const scrim = by('story-compose'), text = by('story-text'), canvas = by('story-canvas'), post = by('story-post'), discard = by('story-discard');
  const fontButton = by('story-font'), linkButton = by('story-link'), linkForm = by('story-link-form'), linkInput = by('story-link-input');
  const linkAdd = by('story-link-add'), linkNote = by('story-link-note'), chip = by('story-link-chip'), chipText = by('story-link-chip-text');
  const chipRemove = by('story-link-remove'), cancel = by('story-compose-cancel'), note = by('story-compose-note'), audience = by('story-audience-mine');
  const keep = by('story-discard-keep'), discardButton = by('story-discard-confirm'), group = by('story-backgrounds');
  const openers = [by('stories-mine'), by('stories-compose')].filter(Boolean);
  if (!scrim || !text || !canvas || !post || !discard || !group) return;
  const bridge = window.msgr ?? null, fonts = ['display', 'body', 'mono'], swatches = Array.from(group.children);
  let opener = null, link = '', posting = false, posts = 0;

  const shown = (node) => { for (let at = node; at && at !== scrim.parentNode; at = at.parentNode) if (at.hidden) return false; return true; };
  const blank = () => String(text.value ?? '').trim() === '';
  const hasContent = () => !blank() || link !== '';
  const setState = (state) => { if (scrim.dataset.state !== state) scrim.dataset.state = state; };
  const refresh = () => { post.disabled = blank() || posting; };
  const select = (index, focus = false) => {
    swatches.forEach((swatch, i) => { swatch.setAttribute('aria-checked', i === index ? 'true' : 'false'); swatch.setAttribute('tabindex', i === index ? '0' : '-1'); });
    canvas.dataset.background = swatches[index].dataset.swatch;
    if (focus) swatches[index].focus();
  };
  const showLink = (url) => { link = url; chipText.textContent = url; chip.hidden = url === ''; };
  const closeForm = () => { linkForm.hidden = true; linkButton.setAttribute('aria-expanded', 'false'); };
  const reset = () => {
    text.value = ''; canvas.dataset.font = fonts[0]; select(0); showLink(''); closeForm(); linkInput.value = '';
    linkNote.textContent = ''; linkInput.removeAttribute('aria-invalid'); note.textContent = ''; discard.hidden = true; refresh();
  };
  const open = (from) => {
    if (!scrim.hidden) return;
    opener = from; reset(); scrim.hidden = false; setState('open'); text.focus();
  };
  const close = () => {
    const back = opener;
    opener = null; reset(); scrim.hidden = true; setState('closed');
    if (back) back.focus();
  };
  const askClose = () => {
    if (posting) return;
    if (!hasContent()) { close(); return; }
    discard.hidden = false; keep.focus();
  };
  const addLink = () => {
    const value = String(linkInput.value ?? '').trim();
    let ok = false;
    try { ok = new URL(value).protocol === 'https:' && new TextEncoder().encode(value).length <= 2048; } catch { ok = false; }
    if (!ok) { linkNote.textContent = 'Use an https link'; linkInput.setAttribute('aria-invalid', 'true'); linkInput.focus(); return; }
    linkNote.textContent = ''; linkInput.removeAttribute('aria-invalid'); showLink(value); closeForm(); linkInput.value = ''; linkButton.focus();
  };
  const send = async () => {
    if (posting || blank() || !bridge) return;
    posting = true; refresh(); scrim.setAttribute('aria-busy', 'true'); setState('posting'); note.textContent = '';
    let answer = null;
    try {
      answer = await bridge.invoke('stories.post', { text: String(text.value), background: canvas.dataset.background, font: canvas.dataset.font, link, audience: 'my-story' });
    } catch { answer = null; }
    posting = false; scrim.removeAttribute('aria-busy'); posts++; scrim.dataset.posts = String(posts);
    if (answer && answer.state === 'posted') { close(); return; }
    setState('failed'); note.textContent = answer && typeof answer.note === 'string' ? answer.note : ''; refresh();
  };
  /** The focusable controls of the dialog on top, in Tab order (the discard confirm while it shows). */
  const focusables = () => (!discard.hidden ? [keep, discardButton]
    : [cancel, text, fontButton, linkButton, chipRemove, linkInput, linkAdd, swatches.find((s) => s.getAttribute('tabindex') === '0'), audience, post])
    .filter((node) => node && shown(node) && !node.disabled);

  for (const button of openers) button.addEventListener('click', (event) => { if (event.isTrusted) open(button); });
  text.addEventListener('input', () => { refresh(); if (scrim.dataset.state === 'failed') setState('open'); });
  fontButton.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    canvas.dataset.font = fonts[(fonts.indexOf(canvas.dataset.font) + 1) % fonts.length];
  });
  linkButton.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    linkForm.hidden = false; linkButton.setAttribute('aria-expanded', 'true'); linkInput.focus();
  });
  linkAdd.addEventListener('click', (event) => { if (event.isTrusted) addLink(); });
  linkInput.addEventListener('keydown', (event) => { if (event.isTrusted && event.key === 'Enter' && !event.ctrlKey && !event.metaKey) { event.preventDefault(); addLink(); } });
  chipRemove.addEventListener('click', (event) => { if (event.isTrusted) { showLink(''); linkButton.focus(); } });
  for (const swatch of swatches) swatch.addEventListener('click', (event) => { if (event.isTrusted) select(swatches.indexOf(swatch), true); });
  group.addEventListener('keydown', (event) => {
    const at = swatches.indexOf(event.target), last = swatches.length - 1;
    if (!event.isTrusted || at < 0) return;
    const next = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault(); select((next + swatches.length) % swatches.length, true);
  });
  post.addEventListener('click', (event) => { if (event.isTrusted) void send(); });
  cancel.addEventListener('click', (event) => { if (event.isTrusted) askClose(); });
  keep.addEventListener('click', (event) => { if (event.isTrusted) { discard.hidden = true; text.focus(); } });
  discardButton.addEventListener('click', (event) => { if (event.isTrusted) close(); });
  // On <body>, not the scrim: a press on the scrim or a non-focusable part of the panel leaves focus on <body>, whose keydown
  // never passes through the scrim; read here, Escape and the Tab wrap still act while the dialog is open.
  document.body.addEventListener('keydown', (event) => {
    if (!event.isTrusted || scrim.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!discard.hidden) { discard.hidden = true; text.focus(); } else askClose();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && discard.hidden) {
      event.preventDefault(); void send();
    } else if (event.key === 'Tab') {
      const list = focusables(), first = list[0], last = list[list.length - 1], at = list.indexOf(document.activeElement);
      if (!first) return;
      if (at < 0) { event.preventDefault(); first.focus(); } else if (event.shiftKey && at === 0) { event.preventDefault(); last.focus(); } else if (!event.shiftKey && at === list.length - 1) { event.preventDefault(); first.focus(); }
    }
  });
})();
