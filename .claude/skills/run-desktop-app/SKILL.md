---
name: run-desktop-app
description: Use when launching the Electron app locally (npm start) to see a change working in the real window.
disable-model-invocation: true
---

!`git status --short`

# run-desktop-app

Launch the app:

```sh
npm start
```

`start` runs `npm run build` (tsc + scripts/copy-ui.mjs) and then `electron .` — the Electron entry is `dist/main/main.js`.

## First run on a fresh clone

```sh
npm ci --ignore-scripts
node node_modules/electron/install.js   # Electron binary is fetched explicitly, not by lifecycle scripts
```

## What you should see

- A single sandboxed window loading the bundled `dist/renderer/index.html` (the "Link desktop to phone" placeholder) via a file: URL.
- No network activity: every request that is not file: or devtools: is cancelled by design. A blank screen plus cancelled requests in devtools usually means a resource was referenced by a non-file: URL — that is the app working as intended, fix the reference, don't relax the filter.
- window.open, navigation away from the exact entrypoint, and all permission prompts are denied. If a change "doesn't work" because of a denial, that is the security boundary doing its job — route the capability through an MSGR-ticketed typed boundary instead.
