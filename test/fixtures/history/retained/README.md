# MSGR-12.8-DESKTOP retained runs

- `prefix-red-provisioning.log`: `node test/fixtures/history/prefix-red.mjs --dist <pre-fix msgr-desktop checkout>/dist`, the
  link flow of the base build (origin/main before this ticket) with a `history` port composed. It linked, but handed nothing
  over: the provisioning channel was closed and the only key the phone's decision is sealed to was discarded, so no
  decision could ever be read (exit 1, RED). This is the regression the provisioning.test.mjs MSGR-12.8 pins guard.
- `prefix-green-provisioning.log`: the same driver over this build (exit 0, GREEN).

The import itself (history-import.ts) is a new path with no pre-fix implementation to run red against. Its regressions go
red inside their own tests instead: the key-disposal scan is first proven to find seeded key bytes; the retry test shows
the re-apply really ran (the writer was called twice, finding 6 then 0 new messages) before asserting each message exists
once; the boundary test reads the producer's manifest to show the older media WAS listed before asserting it was never
requested. Deferred observations stay pending (not established by any fixture here): the live phone consent round trip, a
real iOS archive over the live relay and object store, and the relay keeping the provisioning address deliverable after a link.
