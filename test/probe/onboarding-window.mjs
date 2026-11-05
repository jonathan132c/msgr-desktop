// MSGR-12.13-DESKTOP: drives and MEASURES the production window for the onboarding probe (test/probe/onboarding.mjs and the
// relaunched process, test/probe/onboarding-relaunch.mjs). Input is trusted OS-level input sent to the real webContents
// (sendInputEvent mouse clicks at the element's measured centre, insertText into the focused field, a Backspace key), never a
// synthetic DOM event. Visibility is MEASURED in the rendered page (computed display/visibility and a non-empty box for the
// element). Every wait is a MutationObserver re-check of the page's own state on each DOM change, bounded and named; nothing
// sleeps. No Electron import: the caller hands in the webContents and its bounded-wait helper.

/** The measured window state, as a page-side expression (one JSON object). */
const stateSource = `(() => {
  const by = (id) => document.getElementById(id);
  const shown = (id) => { const e = by(id); if (!e) return false; const c = getComputedStyle(e), r = e.getBoundingClientRect();
    return c.display !== 'none' && c.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
  const buttons = (id) => [...(by(id)?.querySelectorAll('button') ?? [])].filter((b) => getComputedStyle(b).display !== 'none').map((b) => b.textContent.trim());
  const next = by('onboarding-next');
  return { view: document.body.dataset.view ?? '', route: by('onboarding')?.dataset.state ?? '', synced: by('sync')?.hidden === false,
    onboarding: shown('onboarding'), username: shown('onboarding-username'), profile: shown('onboarding-profile'), contacts: shown('onboarding-contacts'),
    workspace: shown('workspace'), rail: shown('rail'), link: shown('link'),
    field: by('onboarding-field')?.dataset.state ?? '', value: by('onboarding-name')?.value ?? '', nextDisabled: next?.disabled === true,
    nextText: next?.textContent ?? '', disc: by('onboarding-disc')?.textContent ?? '', help: by('onboarding-help')?.textContent ?? '',
    focus: document.activeElement?.id ?? '', contactsText: by('onboarding-contacts')?.textContent ?? '',
    buttons: { username: buttons('onboarding-username'), profile: buttons('onboarding-profile'), contacts: buttons('onboarding-contacts') } };
})()`;

export function windowDriver(wc, within) {
  const run = (code, name, ms = 20000) => within(wc.executeJavaScript(code), ms, name);
  /** Resolves with the measured state once `want` (an expression over `s`, the state) holds; re-checked on every DOM change and focus move. */
  const until = (want, name, ms = 20000) => run(`new Promise((resolve) => {
    const state = () => ${stateSource};
    const ok = () => { const s = state(); return (${want}); };
    const recheck = () => { if (ok()) done(); };
    const done = () => { o.disconnect(); document.removeEventListener('focusin', recheck, true); resolve(JSON.stringify(state())); };
    const o = new MutationObserver(recheck);
    o.observe(document.documentElement, { attributes: true, childList: true, subtree: true, characterData: true });
    document.addEventListener('focusin', recheck, true);
    recheck();
  })`, name, ms).then(JSON.parse);
  const reload = async (name = 'reload did-finish-load') => {
    const loaded = within(new Promise((r) => wc.once('did-finish-load', r)), 20000, name);
    wc.reload(); await loaded;
  };
  /** A trusted left click at the element's measured centre (an OS-level input event into the real window). */
  const click = async (id, name) => {
    const at = JSON.parse(await run(`(() => { const e = document.getElementById(${JSON.stringify(id)}); e.scrollIntoView({ block: 'center' });
      const b = e.getBoundingClientRect(); return JSON.stringify({ x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }); })()`, name));
    wc.focus();
    wc.sendInputEvent({ type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: 1 });
  };
  /** Focuses the username field, selects what it holds and replaces it with `text` through trusted text input. */
  const type = async (text, name) => {
    wc.focus();
    await run("(() => { const f = document.getElementById('onboarding-name'); f.focus(); f.select(); return document.activeElement.id; })()", name);
    if (text === '') {
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' });
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' });
    } else await wc.insertText(text);
  };
  /** Records every body[data-view] the page shows from now on (read back by views()). */
  const recordViews = () => run(`(() => { const seen = window.__onboardingProbeViews = [document.body.dataset.view ?? ''];
    new MutationObserver(() => seen.push(document.body.dataset.view ?? '')).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
    return seen.length; })()`, 'record the views shown');
  const views = () => run('JSON.stringify(window.__onboardingProbeViews ?? null)', 'views shown').then(JSON.parse);
  return { run, until, reload, click, type, recordViews, views };
}

/** Wraps an onboarding service so every onboarding.status answer the window receives is recorded (main-process side). */
export function observedOnboarding(service, answers) {
  return Object.freeze({ ...service, status: () => { const s = service.status(); answers.push(`${s.state}:${s.step}`); return s; } });
}
