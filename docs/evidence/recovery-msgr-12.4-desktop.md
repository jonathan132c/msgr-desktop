# MSGR-12.4-DESKTOP recovery

Merged current origin/main with encrypted-store work, retaining token validation and storage tests. The real Electron probe regenerated the report (31/31 passed). npm run check passed (Windows/Linux launch evidence remains TODO). Commit/push the reviewed merge resolution before returning to review; do not hand-stamp report digests.

Original blocker:

the ticket-implementer could not safely resolve the merge conflict: test/probe/reports/darwin-arm64.json: I removed every conflict marker, but the merged report s sourceDigest is stale and can t be fixed by hand. launchDigest() is a SHA-256 over the launchSources files, and the merge changed several of them: package.json, test/probe/evidence.mjs, and the newly added
