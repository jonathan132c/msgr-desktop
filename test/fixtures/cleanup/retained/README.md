# MSGR-14.22-DESKTOP retained pre-fix red run

`prefix-red-cleanup.log` is written by `node test/fixtures/cleanup/prefix-red.mjs` (after `npm run build`): the fixture
self-test `test/fixture-cleanup.test.mjs` run with `MSGR_CLEANUP_SETTLE=off`, the pre-fix cleanup order of
`test/fixtures/sync/harness.mjs` (stop the services, close the store at once, remove its directory). Both cases are red on
the held put that was released after cleanup began: the closed store refused it. The same test is green in `npm test`
(settle every in-flight write, then close, then remove).
