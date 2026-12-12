# Authored canvas exports

These are the original authored HTML sources from the Private Messenger UI canvas, captured on 2026-10-25.
`provenance.json` records the exact source page URL, capture method and SHA-256 for every file.
The Design system source is also present in the operator-provided `Private Messenger UI.html` download.
The download wraps and rewrites the source to bundle fonts and the preview runtime; these files preserve the
original authoring syntax, token names and values instead.

These sources use the canvas `support.js` / React preview host and are design references. Open the linked canvas
for interactive previews. They are not standalone web pages and are never copied into the production renderer.
DesktopSettings and DesktopFolderMenu are included because the required artboards link to them.

`DesignSystem-monochrome.dc.html` (export id `DesignSystemMonochrome`, MSGR-27.16-DESKTOP) is the CURRENT Design system
artboard, committed byte-exact (sha256 in `provenance.json`): its palette table (33 named colours, among them the monochrome
accent and the `accent-1` / `accent-2` fade stops) and its `--accent-fade` gradient are the source of every colour token.
`DesignSystem.dc.html` stays as captured (the MSGR-12.3-DESKTOP record pins its digest) and still sources the fonts, radii
and spacing, which the two artboards share; its older green accent is no longer read.

`DesktopContactInfo.dc.html` (export id `DesktopContactInfo`, MSGR-30.3-DESKTOP) is the board's Contact info artboard, committed
byte-exact (sha256 in `provenance.json`) for the verified badge only: its seal and check paths, the gradient stops, the 3 and 2.4
stroke weights, the 16 px badge 5 px outside a list avatar's corner and the 6 px name gap are pinned by
`test/verified-badge.test.mjs` against `src/renderer/verified-badge.js` and `verified-badge.css`. Its sample colours are the older
blue palette: the badge takes the committed monochrome tokens instead, so no colour value is read from this file.

`npm run tokens:import` reads the token table and theme CSS without executing any prototype JavaScript.
