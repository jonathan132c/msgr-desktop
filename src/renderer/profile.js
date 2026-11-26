'use strict';
// Profile pictures, about and group members (MSGR-15.18-DESKTOP). A classic deferred script wrapped so it adds no global. Its
// only authority is the frozen window.msgr.invoke bridge over profiles.view {ref, index}: a listed chat's (or a group member's)
// display name, about and profile-picture RGBA, by the chat list's opaque row ref and a roster index (no aci, key or URL ever
// crosses). Pictures are raw RGBA painted with putImageData into a canvas.avatar-picture inside the existing avatar square
// (never an image URL: the CSP keeps default-src 'none' with no img-src); without a picture the initials stay. It paints:
//   - every chat row's avatar (#chat-rows), the open chat's header avatar (#conversation-avatar), the details avatar
//     (#details-avatar) and about (#details-about), a group's members (#details-members: avatar + name per active member), and
//     the rail's own profile square (#rail-profile: this account's initials and picture, from the Note to Self row);
//   - again whenever the chat list's revision moves (#chat-rows data-revision: chats.status folds the profile revision in, so a
//     changed name, about or picture shows without a restart) and on every selection change; a move with the same rows (in any
//     order) and an unchanged answer revision asks one probe row instead of every row, and leaves the open chat's details as painted.
// Media protection (media-protection.ts in the main process decides): a `protected` answer clears every painted canvas; a hidden
// page invalidates pending answers and clears pictures at once; a visible page asks again. A 1 s tick asks one ref and clears
// all on `protected`, then refreshes after unlock. Painted RGBA is zeroed after painting. Text is textContent only.
// Signals: #details-members data-state once per details paint ("group" | "person" | "none"), and #chat-rows data-pictures
// (how many row pictures are painted) once per pass.
(() => {
  const by = (id) => document.getElementById(id);
  const rows = by('chat-rows'), head = by('conversation-avatar'), detailsAvatar = by('details-avatar'), about = by('details-about');
  const members = by('details-members'), memberRows = by('details-members-rows'), rail = by('rail-profile'), heading = by('details-title');
  const bridge = window.msgr;
  if (!bridge || !rows || !head) return;
  const str = (v) => (typeof v === 'string' ? v : '');
  const el = (tag, cls) => { const n = document.createElement(tag); n.className = cls; return n; };
  const initials = (title) => {
    const words = title.split(/\s+/).filter((w) => w !== ''), first = (w) => (w === undefined ? '' : Array.from(w)[0].toUpperCase());
    return words.length > 1 ? first(words[0]) + first(words[words.length - 1]) : first(words[0]);
  };
  const view = (ref, index = -1) => bridge.invoke('profiles.view', { ref, index }).catch(() => null);
  // What each painted avatar shows (its answer's width, height and rgba string), so an answer with the same pixels is neither
  // decoded nor repainted again: a chat-list revision moves on every message, not only on a profile change.
  const painted = new Set(), shown = new WeakMap();
  /** Clears `avatar`'s picture (the initials show again). */
  const clear = (avatar) => {
    const canvas = avatar ? Array.from(avatar.children).find((c) => c.className === 'avatar-picture') : null;
    if (canvas) { canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height); canvas.remove(); }
    if (avatar) { delete avatar.dataset.picture; painted.delete(avatar); shown.delete(avatar); }
  };
  const clearAll = () => { for (const a of [...painted]) clear(a); };
  /** Paints one answer's picture into `avatar` (or clears it); false when the answer says `protected`. */
  const paint = (avatar, v) => {
    if (!avatar) return true;
    if (document.hidden || !v || v.state === 'protected') { protect(); return false; }
    const w = v.width, h = v.height;
    if (v.state !== 'ready' || !Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0 || w > 160 || h > 160) { clear(avatar); return true; }
    const same = shown.get(avatar), up = Array.from(avatar.children).find((c) => c.className === 'avatar-picture');
    if (up && painted.has(avatar) && same && same.w === w && same.h === h && same.rgba === v.rgba) return true;
    let bytes;
    try { const raw = atob(str(v.rgba)); bytes = new Uint8ClampedArray(raw.length); for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i); } catch { clear(avatar); return true; }
    if (bytes.length !== w * h * 4) { bytes.fill(0); clear(avatar); return true; }
    let canvas = Array.from(avatar.children).find((c) => c.className === 'avatar-picture');
    if (!canvas) { canvas = el('canvas', 'avatar-picture'); canvas.setAttribute('aria-hidden', 'true'); avatar.appendChild(canvas); }
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d'), img = ctx.createImageData(w, h);
    img.data.set(bytes); ctx.putImageData(img, 0, 0); bytes.fill(0); img.data.fill(0);
    avatar.dataset.picture = 'ready'; painted.add(avatar); shown.set(avatar, { w, h, rgba: v.rgba });
    return true;
  };
  const avatarOf = (row) => Array.from(row.children).find((c) => /(^| )avatar( |$)/.test(c.className)) ?? null;
  const selected = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;
  const write = (node, value) => { if (node && node.textContent !== value) node.textContent = value; };
  const tints = ['orange', 'green', 'blue', 'purple'];

  // The last COMPLETE row pass: its listed refs, the profile revision its answers carried and the own (Note to Self) name.
  let pass = 0, detailPass = 0, guarded = false, last = null;
  const protect = () => { guarded = true; last = null; done = null; pass++; detailPass++; clearAll(); rows.dataset.pictures = '0'; };
  const clearMembers = () => {
    if (!memberRows) return;
    for (const a of [...painted]) if (memberRows.contains(a)) clear(a);
    memberRows.replaceChildren();
  };
  // One pass at a time: a burst of revision moves while a pass runs coalesces into ONE more pass after it, never overlapping batches.
  let running = null, again = false;
  const refresh = () => {
    if (running) { again = true; return running; }
    running = (async () => {
      try { do { again = false; await repaint(); } while (again); } finally { running = null; }
    })();
    return running;
  };
  const repaint = async () => {
    if (document.hidden) { protect(); return; }
    // The listed refs as a set: a message reorders the rows (chats.js moves them in place, avatars and canvases with them).
    const mine = ++pass, list = Array.from(rows.children).filter((r) => r.dataset.ref), key = list.map((r) => r.dataset.ref).sort().join(' ');
    // A chat-list revision moves on every message, not only on a profile change. With the same rows listed (in any order) and
    // the answers' revision unchanged (no profile, roster, name or block input moved), ONE probe answer (the own row, whose name
    // the rail shows, else a row carrying no pixels) stands for the pass: no row's or open member's RGBA crosses IPC again.
    // Anything else (another revision, other rows, protection) runs the full pass.
    const ownRow = list.find((r) => r.dataset.kind === 'noteToSelf');
    // chats.js rewriting a row's initials (a renamed title) drops that row's canvas: then the full pass paints it again.
    const intact = list.every((r) => { const a = avatarOf(r); return !a || !painted.has(a) || Array.from(a.children).some((c) => c.className === 'avatar-picture'); });
    if (last && !guarded && intact && list.length > 0 && last.key === key) {
      const probe = ownRow ?? list.find((r) => r.dataset.kind === 'group') ?? list.find((r) => avatarOf(r)?.dataset.picture !== 'ready') ?? list[0];
      const v = await view(probe.dataset.ref);
      if (mine !== pass || document.hidden) return;
      if (!v || v.state === 'protected') { protect(); return; }
      if (v.revision === last.revision && (!ownRow || str(v.name) === last.name)) { await details(v.revision); return; }
    }
    const answers = await Promise.all(list.map((r) => view(r.dataset.ref)));
    if (mine !== pass || document.hidden) return;
    for (const a of [...painted]) if (![head, detailsAvatar, rail].includes(a) && !rows.contains(a) && !memberRows?.contains(a)) clear(a);
    if (answers.some((v) => !v || v.state === 'protected')) { protect(); return; }
    guarded = false;
    let shown = 0;
    for (let i = 0; i < list.length; i++) { if (!paint(avatarOf(list[i]), answers[i])) return; if (answers[i]?.state === 'ready') shown++; }
    rows.dataset.pictures = String(shown);
    // This account's own square: the Note to Self row is this account's own profile.
    const own = list.findIndex((r) => r.dataset.kind === 'noteToSelf');
    if (rail && own >= 0 && answers[own]?.found === true) {
      const name = str(answers[own].name);
      if (rail.dataset.picture !== 'ready') write(rail, initials(name));
      rail.setAttribute('aria-label', name === '' ? 'Your profile' : `Your profile, ${name}`);
      if (!paint(rail, answers[own])) return;
      if (answers[own].state !== 'ready') write(rail, initials(name));
    } else if (rail) { clear(rail); write(rail, ''); rail.setAttribute('aria-label', 'Your profile'); }
    const revision = answers.find((v) => Number.isInteger(v?.revision))?.revision;
    last = Number.isInteger(revision) ? { key, revision, name: own >= 0 ? str(answers[own]?.name) : '' } : null;
    await details();
  };
  /** The open chat: the header and details avatar, the about line and (a group) its members. */
  // The chat the details last painted: a repaint of the SAME chat keeps its pictures until the answer says otherwise (an
  // unchanged answer repaints nothing); another chat clears them at once, so no previous picture shows meanwhile.
  // `done` is the chat and answer revision of the last COMPLETE details paint: a pass whose probe found that revision unchanged
  // (`unchanged`) leaves the same chat's header, about and members as they are, asking nothing.
  let detailsRow = null, done = null;
  const details = async (unchanged) => {
    const row = selected();
    if (unchanged !== undefined && done && row && row === detailsRow && done.row === row && done.revision === unchanged && !document.hidden) return;
    done = null;
    const mine = pass, detail = ++detailPass;
    if (!row || row !== detailsRow || document.hidden) { clear(head); clear(detailsAvatar); clearMembers(); write(about, ''); }
    detailsRow = document.hidden ? null : row;
    if (!row || document.hidden) {
      if (detailsAvatar) detailsAvatar.hidden = true;
      if (!row) write(heading, 'Details');
      if (members) { members.hidden = true; members.dataset.state = 'none'; }
      return;
    }
    const current = () => mine === pass && detail === detailPass && selected() === row && !document.hidden;
    const v = await view(row.dataset.ref);
    if (!current()) return;
    if (!paint(head, v) || !paint(detailsAvatar, v)) return;
    if (heading) write(heading, row.dataset.kind === 'group' ? 'Group details' : str(v?.name) || str(row.dataset.title) || 'Unknown');
    if (detailsAvatar) {
      detailsAvatar.hidden = !v || v.found !== true || row.dataset.kind === 'group';
      // The initials square takes the row's tint, as ui.js paints the header's, so one person reads the same in both.
      const tint = tints.includes(row.dataset.tint) ? ` tint-${row.dataset.tint}` : '';
      if (detailsAvatar.className !== `avatar details-avatar${tint}`) detailsAvatar.className = `avatar details-avatar${tint}`;
      if (v?.state !== 'ready') write(detailsAvatar, row.dataset.initials || '');
    }
    if (about) { const text = row.dataset.kind === 'group' ? '' : str(v?.about); write(about, text); about.hidden = text === ''; }
    if (!members || !memberRows) return;
    const n = v && row.dataset.kind === 'group' ? Math.max(0, Math.min(1000, Math.round(Number(v.members) || 0))) : 0;
    const complete = () => { if (Number.isInteger(v?.revision)) done = { row, revision: v.revision }; };
    if (n === 0) { clearMembers(); members.hidden = true; members.dataset.state = row.dataset.kind === 'group' ? 'group' : 'person'; complete(); return; }
    const people = await Promise.all(Array.from({ length: n }, (_, index) => view(row.dataset.ref, index)));
    if (!current()) return;
    if (people.some((p) => !p || p.state === 'protected')) { protect(); return; }
    const found = people.filter((p) => p && p.found === true), labels = found.map((p) => str(p.name) || 'Unknown');
    // The same members under the same names keep their rows (paint() skips unchanged pixels); any change rebuilds the panel.
    const kept = Array.from(memberRows.children);
    const same = kept.length === found.length && kept.every((item, i) => item.children[1]?.textContent === labels[i]);
    const made = same ? kept.map((item, i) => ({ item, avatar: item.children[0], p: found[i] })) : found.map((p, i) => {
      const item = el('div', 'details-row member-row'), avatar = el('span', 'avatar avatar-sm'), name = el('span', 'member-name');
      avatar.setAttribute('aria-hidden', 'true'); avatar.textContent = initials(labels[i]); name.textContent = labels[i];
      item.append(avatar, name);
      return { item, avatar, p };
    });
    if (!same) { clearMembers(); memberRows.replaceChildren(...made.map((m) => m.item)); }
    for (const m of made) if (!paint(m.avatar, m.p)) return;
    members.hidden = made.length === 0; members.dataset.state = 'group';
    // Every member answered under the chat's own revision: anything that moved meanwhile shows up as a mismatch next pass.
    if (people.every((p) => p.revision === v.revision)) complete();
  };
  // Re-paint when the list's revision moves (a profile change folds into it) and on every selection change.
  new MutationObserver(() => { void refresh(); }).observe(rows, { attributes: true, attributeFilter: ['data-revision'] });
  rows.addEventListener('click', () => { void Promise.resolve().then(details); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) protect(); else void refresh(); });
  // One ask a second withdraws pixels on a screen lock and repaints after unlock, even though no picture is then showing. It
  // reads only state (a blocked or unlisted row answers found: false yet still reports `protected`), so it asks a row whose answer carries no pixels when one exists (a group, or a person shown
  // without a picture); only a list where every row shows a picture costs one picture's RGBA a second.
  const tick = () => setTimeout(async () => {
    const listed = document.hidden ? [] : Array.from(rows.children).filter((r) => r.dataset.ref);
    const row = listed.find((r) => r.dataset.kind === 'group') ?? listed.find((r) => avatarOf(r)?.dataset.picture !== 'ready') ?? listed[0];
    if (row) { const v = await view(row.dataset.ref); if (!v || v.state === 'protected') protect(); else if (guarded) await refresh(); }
    tick();
  }, 1000);
  tick();
  void refresh();
})();
