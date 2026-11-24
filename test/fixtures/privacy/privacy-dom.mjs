// TEST BUILD ONLY (MSGR-16.1-DESKTOP): the Settings > Privacy nodes fixtures/chats/chats-ui.mjs builds for `privacy: true`, and the
// bounded CSS display model its tests read from the shipped workspace.css. Split out of chats-ui.mjs for the file size gate.

/**
 * index.html's Settings > Privacy section (the #privacy-unsynced note and, hidden until synced, #privacy-synced: the two number
 * rows, their hidden radiogroups, the two role=switch buttons) and, outside it, the always-present polite #privacy-live. The
 * section is shown, as Settings shows it (data-settings-only: settings-nav.js, not loaded there). `element` / `tree` are the
 * fixture's DOM builders; every #privacy data-* write calls `notify` (wakes until()).
 */
export function privacyNodes({ element, tree, notify, html }) {
  const row = (id) => { const b = tree(element('button', id), element('span'), element('span', `${id}-value`)); b.setAttribute('aria-expanded', 'false'); return b; };
  const group = (id) => {
    const g = element('div', id), markup = html.match(new RegExp(`<div id="${id}"([^>]*)>`))?.[1];
    if (!markup) throw new Error(`missing privacy chooser ${id}`);
    g.className = markup.match(/class="([^"]*)"/)?.[1] ?? '';
    g.setAttribute('role', 'radiogroup'); g._hidden = /\bhidden\b/.test(markup); return g;
  };
  const toggle = (id) => { const b = element('button', id); b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', 'false'); return b; };
  // MSGR-11.180-DESKTOP: the visible, NON-live failure note (#privacy-note, hidden until a change fails), after the two cards.
  const note = element('p', 'privacy-note'); note.className = 'privacy-note'; note._hidden = true;
  const synced = tree(element('div', 'privacy-synced'), row('privacy-number'), group('privacy-number-options'), row('privacy-find'), group('privacy-find-options'),
    toggle('privacy-rr'), toggle('privacy-ti'), note);
  synced._hidden = true;
  const section = tree(element('section', 'privacy'), element('p', 'privacy-unsynced'), synced);
  const live = element('p', 'privacy-live'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite'); live.setAttribute('aria-atomic', 'true');
  const plain = section.dataset; section.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v); notify(); return true; } });
  return [section, live];
}

/** Privacy's DISPLAY cascade, read from shipped CSS: class/id/[hidden] compounds and descendant selectors only.
 * Author display beats the UA hidden default; importance, specificity and source order decide between author rules.
 * This deliberately bounded CSS model catches timer-options overriding hidden; it is not native browser evidence. */
export function privacyDisplay(node, css) {
  const compound = (n, selector) => /^(?:[.#][\w-]+|\[hidden\])+$/.test(selector)
    && [...selector.matchAll(/([.#])([\w-]+)|(\[hidden\])/g)].every((m) => m[3] ? n.hidden
      : m[1] === '#' ? n.id === m[2] : n.className.split(/\s+/).includes(m[2]));
  const matches = (selector) => {
    const parts = selector.trim().split(/\s+/);
    if (!compound(node, parts.pop())) return false;
    let ancestor = node.parentNode;
    while (parts.length > 0) {
      const part = parts.pop();
      while (ancestor && !compound(ancestor, part)) ancestor = ancestor.parentNode;
      if (!ancestor) return false;
      ancestor = ancestor.parentNode;
    }
    return true;
  };
  let display = node.hidden ? 'none' : 'block', priority = -1;
  for (const rule of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const declaration of rule[2].matchAll(/(?:^|;)\s*display\s*:\s*([\w-]+)\s*(!important)?\s*(?=;|$)/g)) {
      for (const selector of rule[1].split(',')) if (matches(selector)) {
        const weight = (declaration[2] ? 10000 : 0) + (selector.match(/#/g)?.length ?? 0) * 100
          + (selector.match(/\.|\[/g)?.length ?? 0) * 10;
        if (weight >= priority) { display = declaration[1]; priority = weight; }
      }
    }
  }
  return display;
}
