# MSGR-11.131-DESKTOP controller handoff

Status: implementation and regression/probe code written. On 2026-11-10 (darwin-arm64) C0, C1, C2, C3, C5, C6a and C6b ran
green and the behavioral pre-fix run was retained (`msgr-11-131-prefix-red.log`, `msgr-11-131-fixed.log`); the launch
report (C4) on file proves the current launch sources. C7 (`npm run check`) is the workflow's. There is no owned background
process or lifecycle receipt.

Run commands individually from the ticket worktree; freshly build before Node suites that import `dist`. The workflow owns
dependency setup and the full gate. Use `npm ci --ignore-scripts` if setup is needed and explicitly install the pinned
Electron runtime with `node node_modules/electron/install.js` for graphical runs. A window server and working OS secret
storage are required for the launch probe. The probe's existing media phase also requires host process-inspection access.

| Check | Command | Evidence |
| --- | --- | --- |
| C0 | `npm run build` | Fresh production TypeScript/UI output |
| C1 | `node --test test/link-preview-capability.test.mjs` | Draft mismatch, payload-free refusal, repeated/concurrent IPC, shared throttle, cancel bypass, exact interval and failed-fetch retry |
| C2 | `node --test test/link-preview-ui.test.mjs` | Production composer, immediate save, earlier save/revert, failure, cancellation during save, off/stale off, grammar agreement, disabled state, quote+preview Escape |
| C3 | `node --test test/link-preview-messages.test.mjs test/link-preview.test.mjs test/links.test.mjs test/quote-ui.test.mjs test/compose-ui.test.mjs test/boundary.test.mjs test/capabilities.test.mjs test/security.test.mjs test/design-tokens.test.mjs test/lint-coverage.test.mjs` | Encrypted card send/receive, grammar mirror, existing feature/security/token preservation |
| C4 | `npm run probe` | Production window/preload/dispatcher over a real OS-wrapped encrypted store; trusted composer input, measured enabled/loading colors, cursor and token height, usable Remove/Send, ordered Escape; report plus preview offer/loading PNGs |
| C5 | `node --test test/link-preview-fetch.test.mjs` | Existing controlled transport/parser rejection, overall expiry, idle expiry and explicit abort |
| C6a | `npm run layout` | Regenerate real layout report and width PNGs after renderer changes |
| C6b | `node --test test/workspace-layout.test.mjs test/probe-evidence.test.mjs` | Current-source digests, measured preview appearance and screenshot hashes |
| C7 | `npm run check` | Complete repository gate, owned by the workflow |

For behavioral pre-fix evidence, the workflow must run the new named regressions against the baseline production sources
in an isolated checkout, rebuilding there; do not treat setup errors or absent draft/time injection as behavioral reds.
The draft-binding tests explicitly seed authoritative state. The UI harness uses real Messages/draft handlers and encrypted
mailbox writes; its pending-save tests hold the draft boundary response. The disabled-property regression preserves existing
behavior; only the real-window computed-color/cursor check distinguishes the missing pre-fix CSS (its pre-CSS run was not
captured). The pre-fix run restored the seven production sources from the branch base in the worktree, rebuilt, ran C1/C2,
then restored this change and rebuilt; both logs record the commands, exit results and revision.

All five findings are implemented; none is declined. Adding `data-saving` to compose.js is necessary for the approved plan's
earlier-save coordination: without it a no-op explicit save could race an older in-flight write. The new probe uses the
existing production serving seam; it adds no product capability, network authority or test hook to the renderer/preload.
It holds a controlled fetch and uses a controlled parser; it does not establish a real HTTPS transport or worker parse.

Original observations remain pending and are not passed by this procedure, the VM harness or the new Electron fixture:
live iOS/desktop card convergence, real-site network fetching, the real Electron utilityProcess preview parse, and attended
release checks. macOS evidence also does not establish Windows/Linux behavior. If graphical/OS prerequisites are unavailable,
leave those observations and current-digest evidence incomplete; do not edit retained measurements or digest stamps by hand.
