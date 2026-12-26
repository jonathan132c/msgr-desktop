# Performance report (msgr-performance-report/1)

Build digest 91e4aa336d38fbe9, Electron 45.0.0. Aggregates: search 615e414c2f933170, transcript 95770efb5d01f8da, messages 8aa84c640d13c18b, startup e09f9e60ff503af0, memory 2369e4d35874e861.

Every target below is a PROPOSAL pending engineering confirmation. An unavailable host, an undefined reference machine or a controlled-only network is INCOMPLETE, never passed.

## Targets

| target | threshold | metric | spec line | producers |
| --- | --- | --- | --- | --- |
| startup | <= 1500 ms | process spawn to the chat list visible (measured layout, not element presence), p95 over warm launches; the first launch of a session is reported apart | 324 | MSGR-16.16-DESKTOP |
| chatOpenPaint | <= 300 ms | row click to the presented frame, warm p95 and the cold first open both judged (MSGR-13.10 artifact) | 326 | MSGR-13.10-DESKTOP |
| scrolling | <= 60 fps (floor 59) | mean frames per second over a programmatic scroll, met at the 59 fps floor of a perfect 60 Hz trace; the single-column run (13.10) AND each of three columns (16.16) | 326 | MSGR-13.10-DESKTOP, MSGR-16.16-DESKTOP |
| search | <= 500 ms | worst warm p95 over the named queries (MSGR-13.3 artifact) | 328 | MSGR-13.3-DESKTOP |
| delivery | <= 1000 ms | send and receive maximum over the controlled relay (MSGR-14.1 artifact); the clause "reaches the phone" over a real network is never measured here | 330 | MSGR-14.1-DESKTOP |
| memory | < 400000000 bytes | peak total working set over every Electron process (app.getAppMetrics), three media-loaded columns and the viewer open, strictly below 400,000,000 bytes (the MiB figure is recorded too) | 334 | MSGR-16.16-DESKTOP |

## Specification conflict (unresolved)

- line 320: "Targets are proposals to confirm with engineering; none has been measured yet."
- line 334: "Under 400 MB with 3 windows open and media loaded."
- line 370: "so the 400 MB budget above stays a hard limit."
- unit: The spec does not say whether "MB" is 10^6 or 2^20 bytes: the harness judges strictly below 400,000,000 bytes and records the MiB figure too.
- decision: unresolved; owner MSGR-16.14-DESKTOP

## Target-host workload (for MSGR-16.14-DESKTOP)

Required hosts: macos-13-plus, windows-10, windows-11, debian-x64, ubuntu-x64.
Reference machine: The spec says "a mid-range laptop" and defines no reference machine; engineering must name one, and the startup target stays target-host-undefined until it does.

### startup

- seed: 5648
- chats: 40
- firstLaunches: 1
- warmLaunches: 20
- window: 1120x760 (the production window)
- freshProcessAndProfile: every launch
- visible: chat rows listed AND a measured rect (height > 0, inside the viewport) with the onboarding route hidden
- coldAfterReboot: not measured by the harness: the attended run must reboot first

### chatOpenPaint

- seed: 4880
- messages: 10000
- opens: 41
- firstOpenCold: reported apart and judged too
- window: 1280x800
- source: MSGR-13.10

### scrolling

- singleColumnPasses: 5
- singleColumnFrames: 240
- perColumnFrames: 240
- columns: 3
- floorFps: 59
- source: MSGR-13.10 single column and MSGR-16.16 each of three columns

### search

- seed: 77875
- messages: 100000
- conversations: 200
- runsPerQuery: 40
- source: MSGR-13.3

### delivery

- runs: 20
- network: controlled in-process relay; the attended run needs a real phone on a real network
- source: MSGR-14.1

### memory

- seed: 5649
- columns: 3
- chatsOnePerColumn: 3
- imagesPerColumn: 4
- textMessagesPerChat: 40
- imageWidth: 800
- imageHeight: 600
- windowWidth: 1700
- windowHeight: 900
- states: thumbnails loaded; image viewer open on one image
- samplesPerState: 12
- sampleIntervalMs: 250
- judged: peak total working set strictly below 400,000,000 bytes

## Outcomes

| target | host | outcome | reason | measured | digest current |
| --- | --- | --- | --- | --- | --- |
| startup | macos-13-plus | incomplete | target-host-undefined | 2590.09 | true |
| chatOpenPaint | macos-13-plus | measured-met | - | 221.3 | true |
| scrolling | macos-13-plus | measured-met | - | 118.53 | true |
| search | macos-13-plus | measured-met | - | 95.19 | true |
| delivery | macos-13-plus | incomplete | controlled-only | 298.21 | true |
| memory | macos-13-plus | measured-missed | - | 729448448 | true |
| startup | windows-10 | incomplete | host-unavailable | - | true |
| chatOpenPaint | windows-10 | incomplete | host-unavailable | - | true |
| scrolling | windows-10 | incomplete | host-unavailable | - | true |
| search | windows-10 | incomplete | host-unavailable | - | true |
| delivery | windows-10 | incomplete | host-unavailable | - | true |
| memory | windows-10 | incomplete | host-unavailable | - | true |
| startup | windows-11 | incomplete | host-unavailable | - | true |
| chatOpenPaint | windows-11 | incomplete | host-unavailable | - | true |
| scrolling | windows-11 | incomplete | host-unavailable | - | true |
| search | windows-11 | incomplete | host-unavailable | - | true |
| delivery | windows-11 | incomplete | host-unavailable | - | true |
| memory | windows-11 | incomplete | host-unavailable | - | true |
| startup | debian-x64 | incomplete | host-unavailable | - | true |
| chatOpenPaint | debian-x64 | incomplete | host-unavailable | - | true |
| scrolling | debian-x64 | incomplete | host-unavailable | - | true |
| search | debian-x64 | incomplete | host-unavailable | - | true |
| delivery | debian-x64 | incomplete | host-unavailable | - | true |
| memory | debian-x64 | incomplete | host-unavailable | - | true |
| startup | ubuntu-x64 | incomplete | host-unavailable | - | true |
| chatOpenPaint | ubuntu-x64 | incomplete | host-unavailable | - | true |
| scrolling | ubuntu-x64 | incomplete | host-unavailable | - | true |
| search | ubuntu-x64 | incomplete | host-unavailable | - | true |
| delivery | ubuntu-x64 | incomplete | host-unavailable | - | true |
| memory | ubuntu-x64 | incomplete | host-unavailable | - | true |

## Release

Blocked; owner MSGR-16.14-DESKTOP. Refusal reasons: threshold-unapproved, conflict-unresolved, evidence-incomplete, host-missing, target-missed. Outstanding: 14 items.
