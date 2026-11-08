# MSGR-11.59-DESKTOP: link review follow-up

The ticket's four task strings end mid-sentence. Their named production paths are interpreted as follows; all four
are addressed in the diff, with none declined. The PR review outcome remains pending.

| Nit | Change | Regression coverage |
| --- | --- | --- |
| Network scan misses the main-process WebSocket paths | Detect WebSocket construction, wss literals and ws imports; pin the known hits in link-ports and unlink-ports for both source and compiled code. | test/diagnostics.test.mjs: independent planted socket samples and the complete main-process scan. |
| Waiting depends on the server closing the provisioning socket | Require a timer port, wire an unref'd production timer, and expire unanswered codes locally after codeLifetimeMs. Retire the key, channel and timer together; ignore pending frames after expiry. | test/provisioning.test.mjs: expiry with an open channel, recovery, stop, regeneration, completed link, a pending-frame race and a stale timer during a pending server exchange. The injected-clock lifetime boundary and server-close test remain separate regressions. |
| Secure-storage failure offers an inert Show a new code button | Hide it for failed/store; keep the existing action for recoverable failures. | test/link-capability.test.mjs: store-failure visibility and visible, enabled expired/network/device-limit recovery through the production renderer. |
| Page padding reduces the reference's content width by 48px | Keep 48px 24px padding on the page and put the 980px cap on the centered inner layout. Override shell.css's main cap with max-width: none. Existing named reference variables supply both dimensions. | test/link-capability.test.mjs: parse link.css and shell.css, resolve variables and compute the available content cap using box-model arithmetic. |

For the storage-button nit, the active flow's rejected or uncommitted encrypted write reports `store-write`, with the
same storage-unavailable copy and its working recovery action. `store` identifies the static flow that cannot open
storage or generate a code. This distinction prevents hiding an existing recovery path; capability fields and phone/server
wire formats are unchanged. The commit-failure regression drives both failure cases through the dispatcher and renderer.

## Validation status

Setup, builds and tests were not run in this IMPLEMENT step; the controller owns those commands. No pre-fix red run
or post-fix green run is claimed. The required repository gate is `npm run check`.

The changed main-process, renderer and fixture sources are inputs to `test/probe/evidence.mjs`'s launch digest.
The controller must refresh the retained launch report through `npm run probe` with the pinned Electron runtime
before the gate can accept the current source digest. Reports must come from the real probe, never a digest-only edit.

The layout assertion is deterministic stylesheet arithmetic, not a rendered getBoundingClientRect measurement.
A rendered width measurement remains pending. Deferred original MSGR-12.6 observations also remain pending:
a live phone QR link against the real server, a real phone-produced identity and the unavailable OS/device evidence.
Controlled fixtures and a written procedure do not establish those observations.
