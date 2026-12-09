'use strict';
// New story (MSGR-23.20-DESKTOP), the board's design/msgr/StoryCompose.dc.html as a centred modal (#story-compose; story-compose.css).
// A classic deferred script wrapped so it adds no global; text is written with textContent only and every action fires only on
// a trusted event (event.isTrusted). Its only authority is the frozen window.msgr.invoke bridge (read lazily, at each call): stories.post
// and, MSGR-23.22-DESKTOP, the custom-list channels. The story is encoded, addressed and sent by the main process (stories-post.ts),
// never here, and a list reaches this script only as its own name, the main process's meta line and an opaque ref.
//   - Opens on a trusted click of the Stories column's My story card (#stories-mine) or its New story button (#stories-compose),
//     remembering that opener; focus goes to the text area. Closing (Cancel, Escape, Discard or a post that landed) resets
//     everything and returns focus to the opener. Cancel / Escape with content (non-blank text or a link) first asks "Discard
//     this story?" (#story-discard, focus on Keep editing; Keep editing returns to the text, its text intact). Tab and
//     Shift+Tab wrap inside whichever dialog is on top (discard confirm, then the New custom list dialog, then the story), also once
//     a press on the scrim or the panel background left focus on <body> (the keys are read on <body> while the dialog is open).
//   - Font style cycles display -> body -> mono -> display (#story-canvas data-font); the Background colour radio group moves its
//     selection by click or the arrow keys (wrapping; Home / End), roving tabindex, #story-canvas data-background = the swatch's
//     word (moss ... rose), the word stories.post carries (the main process writes the wire hex; story-compose.css paints it).
//     Moss and display are the defaults. Add link opens an inline field: an https URL of at most 2048 UTF-8 bytes becomes the
//     chip, anything else says "Use an https link" (#story-link-note is an alert, the field aria-invalid) and shows no chip.
//   - Send to (#story-audience, a radio group): My story, then one row per saved custom list (stories.customLists, then
//     stories.customList per index, fetched each time the dialog opens: a rejected or absent bridge shows none; #story-audience
//     data-lists is their count). A click or the arrow keys (wrapping; Home / End) select, roving tabindex, selection follows focus;
//     closing reselects My story. Post sends the selected row's data-audience: 'my-story' or the list's opaque ref; a `refused` answer
//     to a list (a ref the main process no longer knows) fetches the lists again.
//   - New custom list (#story-audience-new) opens the #story-list-new dialog on a trusted click: a name field and one checkbox row
//     (role=checkbox, data-ref) per accepted direct conversation (stories.listCandidates / stories.listCandidate; "No chats to add
//     yet." when none). Save is enabled for a non-blank name with at least one row checked and sends ONE stories.createList {name
//     trimmed, refs the checked refs space-joined}: `saved` closes, fetches the lists again and selects and focuses the new row;
//     anything else (a rejection included) says "Couldn't save the list." and keeps the input. Cancel or Escape sends nothing and
//     returns focus to New custom list. Ctrl/Cmd+Enter posts nothing while it is open. Signals: #story-list-new data-state closed |
//     open | saving | failed and data-saves (answers received).
//   - MSGR-23.21-DESKTOP: the header's #story-kinds tablist (Text | Photo | Video, role=tab buttons, roving tabindex, the arrow keys
//     / Home / End move and select, wrapping, automatic activation). On Photo / Video the canvas slot shows #story-media instead of
//     the text area and tools, #story-caption (maxlength 200) takes the swatch row's slot, and Send to and the footer stay.
//     #story-media-pick (a trusted click) sends ONE stories.pickMedia {kind}: the MAIN process opens the OS dialog, reads and checks
//     the file; this script gets back an opaque ref, a state word, the main process's own note (said in #story-media-note, an alert),
//     a photo's <= 160 px sanitized thumbnail pixels (painted with putImageData into #story-media-preview) and a video's seconds
//     (shown as m:ss). There is no file input and no file, path or network capability here. A pick answered after a tab switch or a
//     close is dropped (an `asks` counter) and its ref discarded in main. Post is enabled for Text with non-blank text, for Photo with
//     a picked photo, for Video with a picked video; media posts send ONE stories.postMedia {media: ref, caption, audience}. A
//     cancelled or refused pick keeps the media held before it. Closing with any media (or a caption) asks to discard first, and
//     closing or Discard sends stories.discardMedia {ref}; a `refused` post drops the stale media (the main process no longer holds it).
// Post is disabled while there is nothing to post; a trusted Ctrl/Cmd+Enter posts too. One post at a time (aria-busy). `posted`
// closes the dialog; any other answer keeps it open with its content and shows the main process's note.
// Signals: #story-compose data-state closed | open | posting | failed, data-posts (answers received), data-kind text | photo | video,
// data-media none | photo | video (what is held) and data-picks (pick answers received, applied or dropped).
(() => {
  const by = (id) => document.getElementById(id);
  const scrim = by('story-compose'), text = by('story-text'), canvas = by('story-canvas'), post = by('story-post'), discard = by('story-discard');
  const fontButton = by('story-font'), linkButton = by('story-link'), linkForm = by('story-link-form'), linkInput = by('story-link-input');
  const linkAdd = by('story-link-add'), linkNote = by('story-link-note'), chip = by('story-link-chip'), chipText = by('story-link-chip-text');
  const chipRemove = by('story-link-remove'), cancel = by('story-compose-cancel'), note = by('story-compose-note'), mine = by('story-audience-mine');
  const keep = by('story-discard-keep'), discardButton = by('story-discard-confirm'), group = by('story-backgrounds');
  const radios = by('story-audience'), listsBox = by('story-audience-lists'), newList = by('story-audience-new');
  const dialog = by('story-list-new'), nameField = by('story-list-name'), people = by('story-list-people'), empty = by('story-list-empty');
  const listNote = by('story-list-note'), listCancel = by('story-list-cancel'), listSave = by('story-list-save');
  const openers = [by('stories-mine'), by('stories-compose')].filter(Boolean);
  const tablist = by('story-kinds'), mediaBox = by('story-media'), pickButton = by('story-media-pick'), preview = by('story-media-preview'), glyph = by('story-media-glyph');
  const lengthLabel = by('story-media-length'), mediaNote = by('story-media-note'), caption = by('story-caption');
  if (!scrim || !text || !canvas || !post || !discard || !group || !mine || !radios || !listsBox || !newList || !dialog || !nameField || !people || !empty
    || !listNote || !listCancel || !listSave || !tablist || !mediaBox || !pickButton || !preview || !glyph || !lengthLabel || !mediaNote || !caption) return;
  const bridge = () => window.msgr ?? null, fonts = ['display', 'body', 'mono'], swatches = Array.from(group.children);
  const kinds = ['text', 'photo', 'video'], tabs = Array.from(tablist.children);
  let opener = null, link = '', posting = false, posts = 0;
  let listsAsk = 0, candidatesAsk = 0, candidates = [], listSaving = false, saves = 0;
  // MSGR-23.21: the selected tab, the ONE held media ({ref, kind, pixels, seconds}; the main process holds the bytes), whether a pick is
  // open in main, `asks` (moved by every pick, tab switch and close: an answer for an older value is dropped) and answers received.
  let kind = 'text', media = null, picking = false, asks = 0, picks = 0;

  const shown = (node) => { for (let at = node; at && at !== scrim.parentNode; at = at.parentNode) if (at.hidden) return false; return true; };
  const blank = () => String(text.value ?? '').trim() === '';
  const captionText = () => String(caption.value ?? '');
  const hasContent = () => !blank() || link !== '' || media !== null || captionText().trim() !== '';
  const canPost = () => (kind === 'text' ? !blank() : media !== null && media.kind === kind);
  const setState = (state) => { if (scrim.dataset.state !== state) scrim.dataset.state = state; };
  const refresh = () => { post.disabled = !canPost() || posting || picking; };
  const select = (index, focus = false) => {
    swatches.forEach((swatch, i) => { swatch.setAttribute('aria-checked', i === index ? 'true' : 'false'); swatch.setAttribute('tabindex', i === index ? '0' : '-1'); });
    canvas.dataset.background = swatches[index].dataset.swatch;
    if (focus) swatches[index].focus();
  };
  const rows = () => [mine, ...Array.from(listsBox.children)];
  const chooseRow = (row, focus = false) => {
    for (const r of rows()) { r.setAttribute('aria-checked', r === row ? 'true' : 'false'); r.setAttribute('tabindex', r === row ? '0' : '-1'); }
    if (focus) row.focus();
  };
  const selectedRow = () => rows().find((r) => r.getAttribute('aria-checked') === 'true') ?? mine;
  const showLink = (url) => { link = url; chipText.textContent = url; chip.hidden = url === ''; };
  const closeForm = () => { linkForm.hidden = true; linkButton.setAttribute('aria-expanded', 'false'); };
  const setListState = (state) => { if (dialog.dataset.state !== state) dialog.dataset.state = state; };
  const checkedRefs = () => candidates.filter((c) => c.on).map((c) => c.ref);
  const refreshSave = () => { listSave.disabled = listSaving || String(nameField.value ?? '').trim() === '' || checkedRefs().length === 0; };
  /** Leaves the New custom list dialog with nothing in it (any in-flight candidate ask is dropped). */
  const resetList = () => {
    candidatesAsk++; listSaving = false; candidates = []; people.textContent = ''; nameField.value = ''; listNote.textContent = '';
    empty.hidden = true; dialog.removeAttribute('aria-busy'); dialog.hidden = true; setListState('closed'); refreshSave();
  };
  // MSGR-23.21: the held media. The main process holds the bytes; this side holds only {ref, kind, pixels, seconds}.
  const focusMain = () => (kind === 'text' ? text : pickButton).focus();
  const discardMain = (ref) => { const b = bridge(); if (b) { try { b.invoke('stories.discardMedia', { ref }).catch(() => undefined); } catch { /* nothing to free */ } } };
  const paintThumb = (width, height, rgba) => {
    let bytes = null;
    try { const bin = atob(String(rgba)); bytes = new Uint8ClampedArray(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); } catch { bytes = null; }
    const ctx = bytes && width >= 1 && height >= 1 && bytes.length === width * height * 4 ? (preview.width = width, preview.height = height, preview.getContext('2d')) : null;
    const image = ctx?.createImageData(width, height);
    if (!ctx || !image) { bytes?.fill(0); return false; }
    image.data.set(bytes); ctx.putImageData(image, 0, 0); bytes.fill(0);
    return true;
  };
  const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  /** What the media slot shows for the selected tab: the held photo's thumbnail, a glyph (a video, or a photo with no thumbnail) and a video's length. */
  const showMedia = () => {
    const held = media !== null && media.kind === kind;
    scrim.dataset.media = media === null ? 'none' : media.kind;
    preview.hidden = !(held && media.kind === 'photo' && media.pixels);
    glyph.hidden = !(held && !(media.kind === 'photo' && media.pixels));
    glyph.setAttribute('aria-label', kind === 'photo' ? 'Selected photo' : 'Selected video');
    lengthLabel.hidden = !(held && media.kind === 'video'); lengthLabel.textContent = held && media.kind === 'video' ? clock(media.seconds) : '';
    pickButton.textContent = kind === 'video' ? 'Choose a video' : 'Choose a photo';
  };
  const dropHeld = () => { const held = media; media = null; asks++; if (held) discardMain(held.ref); showMedia(); };
  const selectKind = (index, focus = false) => {
    tabs.forEach((tab, i) => { tab.setAttribute('aria-selected', i === index ? 'true' : 'false'); tab.setAttribute('tabindex', i === index ? '0' : '-1'); });
    if (kinds[index] !== kind) { kind = kinds[index]; asks++; }
    scrim.dataset.kind = kind; mediaBox.hidden = kind === 'text'; caption.hidden = kind === 'text'; mediaNote.textContent = '';
    showMedia(); refresh();
    if (focus) tabs[index].focus();
  };
  const pickMedia = async () => {
    const b = bridge();
    if (!b || kind === 'text' || picking || posting) return;
    const asked = kind, mine = ++asks;
    picking = true; pickButton.setAttribute('aria-busy', 'true'); mediaNote.textContent = ''; refresh();
    let answer = null;
    try { answer = await b.invoke('stories.pickMedia', { kind: asked }); } catch { answer = null; }
    picking = false; pickButton.removeAttribute('aria-busy'); picks++; scrim.dataset.picks = String(picks);
    const ok = answer !== null && answer.state === 'picked' && typeof answer.ref === 'string';
    if (mine !== asks) {
      // Answered after a tab switch or a close: dropped. The main process replaced what it held with this pick, so the pick is freed there
      // and whatever this side showed is gone too.
      if (ok) { media = null; discardMain(answer.ref); showMedia(); }
      refresh(); return;
    }
    if (!ok) { mediaNote.textContent = answer && typeof answer.note === 'string' ? answer.note : ''; refresh(); return; }
    const pixels = answer.width >= 1 && answer.height >= 1 && paintThumb(answer.width, answer.height, answer.rgba);
    media = { ref: answer.ref, kind: asked, pixels, seconds: Number.isSafeInteger(answer.seconds) ? answer.seconds : 0 };
    note.textContent = ''; if (scrim.dataset.state === 'failed') setState('open');
    showMedia(); refresh();
  };
  const reset = () => {
    text.value = ''; canvas.dataset.font = fonts[0]; select(0); showLink(''); closeForm(); linkInput.value = '';
    linkNote.textContent = ''; linkInput.removeAttribute('aria-invalid'); note.textContent = ''; discard.hidden = true; caption.value = ''; dropHeld(); selectKind(0); refresh();
    listsAsk++; listsBox.textContent = ''; radios.dataset.lists = '0'; chooseRow(mine); resetList();
  };
  const open = (from) => {
    if (!scrim.hidden) return;
    opener = from; reset(); scrim.hidden = false; setState('open'); text.focus(); void loadLists();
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
    const b = bridge(), row = selectedRow(), sent = kind, held = media;
    if (posting || picking || !canPost() || !b) return;
    posting = true; refresh(); scrim.setAttribute('aria-busy', 'true'); setState('posting'); note.textContent = '';
    let answer = null;
    try {
      answer = sent === 'text'
        ? await b.invoke('stories.post', { text: String(text.value), background: canvas.dataset.background, font: canvas.dataset.font, link, audience: row.dataset.audience })
        : await b.invoke('stories.postMedia', { media: held.ref, caption: captionText(), audience: row.dataset.audience });
    } catch { answer = null; }
    posting = false; scrim.removeAttribute('aria-busy'); posts++; scrim.dataset.posts = String(posts);
    // A posted media is already gone in main (nothing to discard); a failed one stays held, with its caption, for the retry.
    if (answer && answer.state === 'posted') { media = null; close(); return; }
    // `refused` for media: the main process no longer holds that ref (or the audience went stale), so the stale media is dropped here.
    if (answer && answer.state === 'refused' && sent !== 'text' && media === held) { media = null; showMedia(); }
    setState('failed'); note.textContent = answer && typeof answer.note === 'string' ? answer.note : ''; refresh();
    if (answer && answer.state === 'refused' && row !== mine) void loadLists();
  };

  // The custom lists: one row per list after My story. Every answer is the main process's; each ask supersedes the one before it.
  const listRow = (ref, name, meta) => {
    const row = document.createElement('div'), radio = document.createElement('span'), dot = document.createElement('span');
    const body = document.createElement('span'), title = document.createElement('span'), sub = document.createElement('span');
    row.className = 'story-audience-row'; row.setAttribute('role', 'radio'); row.setAttribute('aria-checked', 'false'); row.setAttribute('tabindex', '-1'); row.dataset.audience = ref;
    radio.className = 'story-radio'; radio.setAttribute('aria-hidden', 'true'); dot.className = 'story-radio-dot'; radio.appendChild(dot);
    body.className = 'story-audience-text'; title.className = 'story-audience-name'; title.textContent = name; sub.className = 'story-audience-sub'; sub.textContent = meta;
    body.appendChild(title); body.appendChild(sub); row.appendChild(radio); row.appendChild(body);
    row.addEventListener('click', (event) => { if (event.isTrusted) chooseRow(row, true); });
    return row;
  };
  /** Every row of a main-process list: the count call, then one row call per index. Any miss drops the whole answer (never a partial list). */
  const fetchRows = async (count, row) => {
    try {
      const head = await count();
      const found = await Promise.all(Array.from({ length: head.count }, (_, index) => row(index)));
      return found.every((r) => r && r.found === true) ? found : [];
    } catch { return []; }
  };
  const loadLists = async (want = null) => {
    const ask = ++listsAsk, b = bridge();
    const found = b ? await fetchRows(() => b.invoke('stories.customLists', {}), (index) => b.invoke('stories.customList', { index })) : [];
    if (ask !== listsAsk) return;
    const keepRef = want ?? selectedRow().dataset.audience;
    listsBox.textContent = '';
    for (const l of found) listsBox.appendChild(listRow(String(l.ref), String(l.name), String(l.meta)));
    radios.dataset.lists = String(found.length);
    chooseRow(rows().find((r) => r.dataset.audience === keepRef) ?? mine);
  };

  // The New custom list dialog: accepted direct conversations only (the main process offers no other), checked by role=checkbox rows.
  const toggle = (c, on) => {
    c.on = on; c.node.setAttribute('aria-checked', on ? 'true' : 'false'); refreshSave();
    if (dialog.dataset.state === 'failed') setListState('open');
  };
  const candidateRow = (ref, name) => {
    const row = document.createElement('div'), label = document.createElement('span'), box = document.createElement('span'), c = { ref, node: row, on: false };
    row.className = 'story-candidate'; row.setAttribute('role', 'checkbox'); row.setAttribute('aria-checked', 'false'); row.setAttribute('tabindex', '0'); row.dataset.ref = ref;
    label.className = 'story-candidate-name'; label.textContent = name; box.className = 'story-check'; box.setAttribute('aria-hidden', 'true');
    row.appendChild(label); row.appendChild(box);
    row.addEventListener('click', (event) => { if (event.isTrusted) toggle(c, !c.on); });
    row.addEventListener('keydown', (event) => { if (event.isTrusted && event.key === ' ') { event.preventDefault(); toggle(c, !c.on); } });
    return c;
  };
  const loadCandidates = async () => {
    const ask = ++candidatesAsk, b = bridge();
    const found = b ? await fetchRows(() => b.invoke('stories.listCandidates', {}), (index) => b.invoke('stories.listCandidate', { index })) : [];
    if (ask !== candidatesAsk || dialog.hidden) return;
    people.textContent = ''; candidates = found.map((row) => candidateRow(String(row.ref), String(row.name)));
    for (const c of candidates) people.appendChild(c.node);
    empty.hidden = candidates.length > 0; refreshSave();
  };
  const openList = () => {
    if (!dialog.hidden || scrim.hidden || posting || !discard.hidden) return;
    resetList(); dialog.hidden = false; setListState('open'); nameField.focus(); void loadCandidates();
  };
  const closeList = () => { if (listSaving) return; resetList(); newList.focus(); };
  const saveList = async () => {
    const b = bridge(), name = String(nameField.value ?? '').trim(), refs = checkedRefs();
    if (listSaving || name === '' || refs.length === 0 || !b) return;
    listSaving = true; refreshSave(); dialog.setAttribute('aria-busy', 'true'); setListState('saving'); listNote.textContent = '';
    let answer = null;
    try { answer = await b.invoke('stories.createList', { name, refs: refs.join(' ') }); } catch { answer = null; }
    listSaving = false; dialog.removeAttribute('aria-busy'); saves++; dialog.dataset.saves = String(saves);
    if (answer && answer.state === 'saved' && typeof answer.ref === 'string') {
      resetList(); await loadLists(answer.ref);
      const row = rows().find((r) => r.dataset.audience === answer.ref);
      if (row) chooseRow(row, true); else newList.focus();
      return;
    }
    setListState('failed'); listNote.textContent = "Couldn't save the list."; refreshSave();
  };

  /** The focusable controls of the dialog on top, in Tab order (the discard confirm, then the list dialog, while they show). */
  const focusables = () => (!discard.hidden ? [keep, discardButton] : !dialog.hidden ? [nameField, ...candidates.map((c) => c.node), listCancel, listSave]
    : [cancel, tabs.find((t) => t.getAttribute('tabindex') === '0'), ...(kind === 'text' ? [text, fontButton, linkButton, chipRemove, linkInput, linkAdd,
      swatches.find((s) => s.getAttribute('tabindex') === '0')] : [pickButton, caption]), rows().find((r) => r.getAttribute('tabindex') === '0'), newList, post])
    .filter((node) => node && shown(node) && !node.disabled);

  for (const button of openers) button.addEventListener('click', (event) => { if (event.isTrusted) open(button); });
  text.addEventListener('input', () => { refresh(); if (scrim.dataset.state === 'failed') setState('open'); });
  caption.addEventListener('input', () => { if (scrim.dataset.state === 'failed') setState('open'); });
  pickButton.addEventListener('click', (event) => { if (event.isTrusted) void pickMedia(); });
  for (const tab of tabs) tab.addEventListener('click', (event) => { if (event.isTrusted) selectKind(tabs.indexOf(tab), true); });
  tablist.addEventListener('keydown', (event) => {
    const at = tabs.indexOf(event.target), last = tabs.length - 1;
    if (!event.isTrusted || at < 0) return;
    const next = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault(); selectKind((next + tabs.length) % tabs.length, true);
  });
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
  mine.addEventListener('click', (event) => { if (event.isTrusted) chooseRow(mine, true); });
  radios.addEventListener('keydown', (event) => {
    const list = rows(), at = list.indexOf(event.target), last = list.length - 1;
    if (!event.isTrusted || at < 0) return;
    const next = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault(); chooseRow(list[(next + list.length) % list.length], true);
  });
  newList.addEventListener('click', (event) => { if (event.isTrusted) openList(); });
  nameField.addEventListener('input', () => { refreshSave(); if (dialog.dataset.state === 'failed') setListState('open'); });
  listCancel.addEventListener('click', (event) => { if (event.isTrusted) closeList(); });
  listSave.addEventListener('click', (event) => { if (event.isTrusted) void saveList(); });
  post.addEventListener('click', (event) => { if (event.isTrusted) void send(); });
  cancel.addEventListener('click', (event) => { if (event.isTrusted) askClose(); });
  keep.addEventListener('click', (event) => { if (event.isTrusted) { discard.hidden = true; focusMain(); } });
  discardButton.addEventListener('click', (event) => { if (event.isTrusted) close(); });
  // On <body>, not the scrim: a press on the scrim or a non-focusable part of the panel leaves focus on <body>, whose keydown
  // never passes through the scrim; read here, Escape and the Tab wrap still act while the dialog is open.
  document.body.addEventListener('keydown', (event) => {
    if (!event.isTrusted || scrim.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!discard.hidden) { discard.hidden = true; focusMain(); } else if (!dialog.hidden) closeList(); else askClose();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && discard.hidden && dialog.hidden) {
      event.preventDefault(); void send();
    } else if (event.key === 'Tab') {
      const list = focusables(), first = list[0], last = list[list.length - 1], at = list.indexOf(document.activeElement);
      if (!first) return;
      if (at < 0) { event.preventDefault(); first.focus(); } else if (event.shiftKey && at === 0) { event.preventDefault(); last.focus(); } else if (!event.shiftKey && at === list.length - 1) { event.preventDefault(); first.focus(); }
    }
  });
})();
