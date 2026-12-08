# Desktop private-profile evidence

The controlled suites exercise the built native codec, authenticated receive, phone-sync and renderer
paths with synthetic data. The Electron probe measures CSS geometry, samples decoded pixels and
checks utility-process separation. The macOS arm64 report and screenshots use Electron 45.0.0.
Its lock and unlock signals are controlled.

The retained profile TAP manifest and Electron report were produced from the current sources.
After a build, `npm run profile:evidence` records the controlled cases, including the phone and
linked device sending distinct portraits. On a host with a window server,
`npm run profile:ui-evidence` records the rendered geometry and screenshots. Each screenshot is
taken after the renderer has presented a new frame. The profile evidence test checks both source
digests.

The workspace layout report, transcript and search benchmarks, message latency report and
voice-note manifest also have stale digests. Each has its own producer. The Gantry
`source-evidence` phase regenerates every stale digest-keyed set, these included.

- Physical screen lock and unlock on supported release hosts — incomplete.
- Live phone and relay convergence with the signed object service — incomplete.
- Signed installers and operator-attended smoke tests on release hosts — incomplete.
