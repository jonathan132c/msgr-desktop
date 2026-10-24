# Messenger Desktop

Linked-device Messenger app for macOS 13+, Windows 10/11 and Linux (Debian/Ubuntu x64 first).
One Electron/TypeScript application. The phone owns registration and backup recovery keys.

## Development

Use Node 22 or newer. Install with `npm ci --ignore-scripts`, then run
`node node_modules/electron/install.js` to download the pinned Electron runtime.
Run `npm run check` for the gate and `npm start` for the local application.

This repository starts with a sandboxed local-only window and a development placeholder.
Linking, encrypted storage, messaging, calls and signed distribution are specified work;
this initial shell implements none of those features. It holds no account credentials.
The renderer has no Node, network, preload or IPC authority. Network/crypto capabilities
must be introduced behind reviewed typed boundaries by the corresponding tickets.

The MSGR board is the implementation source of truth. The full desktop spec lives under
`docs/product/desktop-spec.md`. Shared design exports are maintained on the MSGR board.
Gantry scaffold generation configures agent roles, hooks and proof gates for this stack.

The initial scaffold generated its agents, skills, hooks, domain-review workflow and CI.
The project check and applicable kit validators pass, and the local Electron window launches.
The native bootstrap was stopped during semantic review after repeatedly queuing syntax lint
and log readback behind a device test. Its CI reconciliation and native readiness receipt
remain incomplete; the generated setup is not yet certified operationally ready.

License: AGPL-3.0-only, consistent with the other MSGR repositories.
