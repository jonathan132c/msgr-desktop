'use strict';
// Screenshot dot (MSGR-33.8-DESKTOP): the ONE shared component for "this person allows screenshots". A person's avatar whose profile
// flag is on (decided in the main process: chats.list / chats.contact / profiles.view `allowsShots`; this script never asks) wears one
// small dot at its top-left corner, named "Allows screenshots". It holds NO authority (no bridge, network or storage) and writes only DOM
// it makes: create() builds one dot node, mark(avatar, on, label, rest) keeps an avatar showing exactly one dot or none. Colour, ring,
// size and corner are NOT here: shots-dot.css is the dot's one theme file. The node is built with DOM APIs only, never an inline style
// (CSP style-src 'self'). Its one global, window.msgrShotsDot, is frozen, non-writable and non-configurable, loaded after
// verified-badge.js and before chats.js; callers run mark() AFTER anything that rewrites the avatar's text and after
// msgrVerifiedBadge.mark, which it defers to (data-verified) so the two never fight over the host's role and name.
(() => {
  const name = 'Allows screenshots';
  const isDot = (child) => typeof child.getAttribute === 'function' && child.getAttribute('data-shots-dot') !== null;
  const set = (target, attribute, value) => { if (target.getAttribute(attribute) !== value) target.setAttribute(attribute, value); };
  const drop = (target, attribute) => { if (target.getAttribute(attribute) !== null) target.removeAttribute(attribute); };
  /** One dot: an image named "Allows screenshots" (its host is lifted out of aria-hidden / role img while it shows). */
  const create = () => {
    const dot = document.createElement('span');
    dot.className = 'shots-dot'; dot.setAttribute('data-shots-dot', ''); dot.setAttribute('role', 'img'); dot.setAttribute('aria-label', name);
    return dot;
  };
  /**
   * Makes `avatar` show exactly one dot (on) or none, idempotently: safe after chats.js rewrote the avatar's text (which removes
   * children), and it never stacks a second dot. While on, the host is a role=group named `label` (", verified" when the verified
   * badge is on it) so the dot is neither excluded (aria-hidden) nor flattened into an image's presentational children. When off it
   * returns to `rest`: 'hidden' (decorative, aria-hidden) or 'img' (an image named `label`), or the verified badge's own state.
   */
  const mark = (avatar, on, label, rest) => {
    const have = Array.from(avatar.children).filter(isDot), verified = avatar.dataset.verified === 'true';
    if (on === true) {
      if (have.length === 0) avatar.append(create()); else for (const extra of have.slice(1)) extra.remove();
      set(avatar, 'role', 'group'); set(avatar, 'aria-label', verified ? `${label}, verified` : label); drop(avatar, 'aria-hidden');
    } else {
      for (const old of have) old.remove();
      if (verified) { set(avatar, 'role', 'img'); set(avatar, 'aria-label', `${label}, verified`); drop(avatar, 'aria-hidden'); }
      else if (rest === 'img') { set(avatar, 'role', 'img'); set(avatar, 'aria-label', label); drop(avatar, 'aria-hidden'); }
      else { set(avatar, 'aria-hidden', 'true'); drop(avatar, 'role'); drop(avatar, 'aria-label'); }
    }
    const flag = String(on === true);
    if (avatar.dataset.shots !== flag) avatar.dataset.shots = flag;
  };
  Object.defineProperty(window, 'msgrShotsDot', { value: Object.freeze({ create, mark }), writable: false, enumerable: false, configurable: false });
})();
