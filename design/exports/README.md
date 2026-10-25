# Authored canvas exports

These are the original authored HTML sources from the Private Messenger UI canvas, captured on 2026-10-25.
`provenance.json` records the exact source page URL, capture method and SHA-256 for every file.
The Design system source is also present in the operator-provided `Private Messenger UI.html` download.
The download wraps and rewrites the source to bundle fonts and the preview runtime; these files preserve the
original authoring syntax, token names and values instead.

These sources use the canvas `support.js` / React preview host and are design references. Open the linked canvas
for interactive previews. They are not standalone web pages and are never copied into the production renderer.
DesktopSettings and DesktopFolderMenu are included because the required artboards link to them.

`npm run tokens:import` reads the token table and theme CSS without executing any prototype JavaScript.
