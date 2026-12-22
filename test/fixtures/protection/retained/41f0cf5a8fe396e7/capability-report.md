# Capability report (msgr-capability-report/1)

Build 0.1.0, Electron 45.0.0; probe protection-native (msgr-protection-native/1), sources 41f0cf5a8fe396e7.

A target that was not executed is INCOMPLETE, never passed. Release is blocked until MSGR-16.14-DESKTOP records attended certification.

## macos-13-plus (executed)

Host requirement: macOS 13 or later, Screen Recording permission for the observing process, Touch ID hardware and an operator for the attended auth probe

Commands:
- `npm run protection:native-evidence`
- `npm run auth:native-evidence`
- `npm run protection:report`

Documented bypasses:
- ScreenCaptureKit-based capturers on newer macOS may ignore the window sharing flag
- an external camera or phone pointed at the screen is never excluded
- macOS system screenshot shortcuts do not reach the app, so only content protection covers them

| capability | status | result | API present | evidence | reason |
| --- | --- | --- | --- | --- | --- |
| screenshot-exclusion | unknown | - | - | test/fixtures/protection/retained/41f0cf5a8fe396e7/native-darwin-arm64.json | screen-permission-denied |
| recording-history | unknown | - | - | test/fixtures/protection/retained/41f0cf5a8fe396e7/native-darwin-arm64.json | requires-attended-recorder |
| view-once-window | unknown | - | - | test/fixtures/protection/retained/41f0cf5a8fe396e7/native-darwin-arm64.json | requires-protected-viewer |
| reauth-password | unsupported | - | - | - | electron-45-no-api |
| reauth-touch-id | unknown | - | true | test/fixtures/protection/retained/41f0cf5a8fe396e7/native-auth-darwin-arm64.json | attended-required |
| reauth-windows-hello | unsupported | - | - | - | electron-45-no-api |
| reauth-linux | unsupported | - | - | - | electron-45-no-api |
| credential-storage | observed | storage-only | true | test/fixtures/protection/retained/41f0cf5a8fe396e7/native-auth-darwin-arm64.json | storage-available |

## windows-10 (not executed)

Host requirement: Windows 10 version 2004 or later with an attended operator

Commands:
- `npm run protection:native-evidence`
- `npm run auth:native-evidence`
- `npm run protection:report`

Documented bypasses:
- Windows before 10 version 2004 shows a black window (WDA_MONITOR) instead of excluding it
- Windows Recall and activity history may capture the window
- a remote desktop session or hardware capture is not covered by the window flag

| capability | status | result | API present | evidence | reason |
| --- | --- | --- | --- | --- | --- |
| screenshot-exclusion | unknown | - | - | - | not-observed |
| recording-history | unknown | - | - | - | not-observed |
| view-once-window | unknown | - | - | - | not-observed |
| reauth-password | unsupported | - | - | - | electron-45-no-api |
| reauth-touch-id | unsupported | - | - | - | not-applicable |
| reauth-windows-hello | unsupported | - | - | - | electron-45-no-api |
| reauth-linux | unsupported | - | - | - | electron-45-no-api |
| credential-storage | unknown | - | - | - | not-observed |

## windows-11 (not executed)

Host requirement: Windows 11 with an attended operator

Commands:
- `npm run protection:native-evidence`
- `npm run auth:native-evidence`
- `npm run protection:report`

Documented bypasses:
- Windows before 10 version 2004 shows a black window (WDA_MONITOR) instead of excluding it
- Windows Recall and activity history may capture the window
- a remote desktop session or hardware capture is not covered by the window flag

| capability | status | result | API present | evidence | reason |
| --- | --- | --- | --- | --- | --- |
| screenshot-exclusion | unknown | - | - | - | not-observed |
| recording-history | unknown | - | - | - | not-observed |
| view-once-window | unknown | - | - | - | not-observed |
| reauth-password | unsupported | - | - | - | electron-45-no-api |
| reauth-touch-id | unsupported | - | - | - | not-applicable |
| reauth-windows-hello | unsupported | - | - | - | electron-45-no-api |
| reauth-linux | unsupported | - | - | - | electron-45-no-api |
| credential-storage | unknown | - | - | - | not-observed |

## debian-x64-x11 (not executed)

Host requirement: Debian x64 with an X11 session, Secret Service (libsecret) running, an attended operator

Commands:
- `npm run protection:native-evidence`
- `npm run auth:native-evidence`
- `npm run protection:report`

Documented bypasses:
- X11: any client may read the whole framebuffer, so exclusion does not exist
- Wayland has no window-exclusion API and protection depends on the compositor
- a camera pointed at the screen is never excluded

| capability | status | result | API present | evidence | reason |
| --- | --- | --- | --- | --- | --- |
| screenshot-exclusion | unsupported | - | - | - | no-os-api |
| recording-history | unknown | - | - | - | not-observed |
| view-once-window | unknown | - | - | - | not-observed |
| reauth-password | unsupported | - | - | - | electron-45-no-api |
| reauth-touch-id | unsupported | - | - | - | not-applicable |
| reauth-windows-hello | unsupported | - | - | - | electron-45-no-api |
| reauth-linux | unsupported | - | - | - | electron-45-no-api |
| credential-storage | unknown | - | - | - | not-observed |

## debian-x64-wayland (not executed)

Host requirement: Debian x64 with an Wayland session, Secret Service (libsecret) running, an attended operator

Commands:
- `npm run protection:native-evidence`
- `npm run auth:native-evidence`
- `npm run protection:report`

Documented bypasses:
- X11: any client may read the whole framebuffer, so exclusion does not exist
- Wayland has no window-exclusion API and protection depends on the compositor
- a camera pointed at the screen is never excluded

| capability | status | result | API present | evidence | reason |
| --- | --- | --- | --- | --- | --- |
| screenshot-exclusion | unsupported | - | - | - | no-os-api |
| recording-history | unknown | - | - | - | not-observed |
| view-once-window | unknown | - | - | - | not-observed |
| reauth-password | unsupported | - | - | - | electron-45-no-api |
| reauth-touch-id | unsupported | - | - | - | not-applicable |
| reauth-windows-hello | unsupported | - | - | - | electron-45-no-api |
| reauth-linux | unsupported | - | - | - | electron-45-no-api |
| credential-storage | unknown | - | - | - | not-observed |

## ubuntu-x64-x11 (not executed)

Host requirement: Ubuntu x64 with an X11 session, Secret Service (libsecret) running, an attended operator

Commands:
- `npm run protection:native-evidence`
- `npm run auth:native-evidence`
- `npm run protection:report`

Documented bypasses:
- X11: any client may read the whole framebuffer, so exclusion does not exist
- Wayland has no window-exclusion API and protection depends on the compositor
- a camera pointed at the screen is never excluded

| capability | status | result | API present | evidence | reason |
| --- | --- | --- | --- | --- | --- |
| screenshot-exclusion | unsupported | - | - | - | no-os-api |
| recording-history | unknown | - | - | - | not-observed |
| view-once-window | unknown | - | - | - | not-observed |
| reauth-password | unsupported | - | - | - | electron-45-no-api |
| reauth-touch-id | unsupported | - | - | - | not-applicable |
| reauth-windows-hello | unsupported | - | - | - | electron-45-no-api |
| reauth-linux | unsupported | - | - | - | electron-45-no-api |
| credential-storage | unknown | - | - | - | not-observed |

## ubuntu-x64-wayland (not executed)

Host requirement: Ubuntu x64 with an Wayland session, Secret Service (libsecret) running, an attended operator

Commands:
- `npm run protection:native-evidence`
- `npm run auth:native-evidence`
- `npm run protection:report`

Documented bypasses:
- X11: any client may read the whole framebuffer, so exclusion does not exist
- Wayland has no window-exclusion API and protection depends on the compositor
- a camera pointed at the screen is never excluded

| capability | status | result | API present | evidence | reason |
| --- | --- | --- | --- | --- | --- |
| screenshot-exclusion | unsupported | - | - | - | no-os-api |
| recording-history | unknown | - | - | - | not-observed |
| view-once-window | unknown | - | - | - | not-observed |
| reauth-password | unsupported | - | - | - | electron-45-no-api |
| reauth-touch-id | unsupported | - | - | - | not-applicable |
| reauth-windows-hello | unsupported | - | - | - | electron-45-no-api |
| reauth-linux | unsupported | - | - | - | electron-45-no-api |
| credential-storage | unknown | - | - | - | not-observed |

## Refused observations

- none

## Release

Blocked; certification owner MSGR-16.14-DESKTOP. Outstanding: 50 target and capability records.
