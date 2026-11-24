// MSGR-11.59-DESKTOP N4: the link screen's content width MEASURED in the production window (test/layout/probe.mjs, link
// view, before linking). DesktopLink.dc.html pads its outer container (48 px 24 px) and caps the inner layout at 980 px,
// so at a window wider than 980 + 48 px the layout is exactly 980 px wide; before the fix the cap included the padding
// (932 px). The shipped-CSS rule pin is test/link-capability.test.mjs 'MSGR-11.59 N4'.
export const linkWidthChecks = Object.freeze([
  'MSGR-11.59: at 1280 px the link screen\'s layout is the design\'s 980 px wide, inside the 48 px / 24 px page padding, centred',
]);
export const linkLayoutMax = 980;

export async function probeLinkWidth({ run, check, report }) {
  const m = await run(`(() => { const L = window.__layout, page = L.q('main.link-page'), layout = L.q('.link-layout'), cs = getComputedStyle(page);
    return { view: document.body.dataset.view, width: innerWidth, page: L.box(page), layout: L.box(layout), clientWidth: layout.clientWidth,
      padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft] }; })()`, 'link screen width');
  report.measurements.linkWidth = m;
  check(linkWidthChecks[0], m.view === 'link' && m.width >= linkLayoutMax + 48 && m.layout.shown && m.clientWidth === linkLayoutMax
    && m.layout.w === linkLayoutMax && m.layout.x - m.page.x === 24 && m.page.right - m.layout.right === 24
    && JSON.stringify(m.padding) === JSON.stringify(['48px', '24px', '48px', '24px']) && Math.abs(m.page.x - (m.width - m.page.right)) <= 1, m);
}
