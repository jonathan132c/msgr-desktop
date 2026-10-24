---
name: run-desktop
description: Use when launching the Electron shell locally to see a change running in the real app (npm start: build, then electron .).
disable-model-invocation: true
---

!`node --version && ls dist/main 2>/dev/null || echo 'no build yet'`

Launch the msgr-desktop shell locally. Side effects: may download the Electron binary, opens a GUI window.

1. If `node_modules` is missing: `npm ci --ignore-scripts` (Node >= 22 required).
2. If the Electron binary was never fetched (`--ignore-scripts` skips it): `node node_modules/electron/install.js`.
3. `npm start` — builds (tsc + copy-ui), then runs `electron .`, loading `src/renderer/index.html` over a file: URL.

What you should see: a single sandboxed window showing the "Link desktop to phone" placeholder. There is no login, no network, and no devtools-driven state — the shell is local-only by design.

Close the window or Ctrl+C the process when done; do not leave it running in the background while tests run.

---

npm start builds first, so it always runs fresh dist output. The shell is local-only; a window that reaches the network is a bug.
