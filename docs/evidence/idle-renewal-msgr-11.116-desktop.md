# MSGR-11.116-DESKTOP renewal correction and coverage

The socket-renewal nit is **addressed in the diff** (not declined): `src/main/idle-expiry.ts` `renewingPorts()` no
longer renews the idle clock when a watch socket's `opened` signal fires. Before, `socket.opened` called `renew()`
at once, so a socket the relay accepted and then closed 4403/4401 had already renewed `lastUseAt`; the ended-path
guard (`end.kind !== 'revoked'`) only prevented a second renewal.

## Production behavior after the change

- `opened` only marks the socket in use (`inUse()` true). It asks for no renewal.
- A socket renews once, at its end, when it opened and the end is NOT a revocation (`end.opened && end.kind !==
  'revoked'`, unchanged).
- While a socket stays open, the idle expiry's periodic check (`createIdleExpiry` `inUse`, wired in `main.ts`,
  hourly) records use, as before.
- A linked probe renews, a refused upgrade or a network/revoked probe renews nothing (unchanged).

So a socket that opens and is then closed 4403/4401 by the relay renews through neither the opened nor the ended
path. Trade-off: renewal for an authenticated session moves from its open to its first periodic check or its
non-revocation end. A session shorter than one check interval that ends without a close event (process killed)
records no use. The 45-day window has whole-day granularity, so this changes no warning or expiry date in practice.

## Regressions (red against the pre-fix `renewingPorts`, green after)

| Regression | Controlled coverage |
|---|---|
| R1, `test/idle-expiry.test.mjs` | Open, await the socket's `opened` signal (`inUse()` true proves the wrapper's reaction ran), assert zero renewals, then 4403 / 4401, still zero. |
| R2, `test/idle-expiry.test.mjs` | Production `renewingPorts` + `createIdleExpiry`: opened then 4403 persists nothing, a later check advances only `highWater` (`lastUseAt` unchanged). Separately, the periodic check still renews while a socket is open. |
| R3, `test/idle-expiry.test.mjs` | An ordinary socket renews exactly once, at its non-revocation end. Refused upgrades and network/revoked probes renew nothing, a linked probe renews. |
| R4, `test/unlink.test.mjs` | The production unlink service over the real encrypted store: opened then 4403 / 4401 asks for no renewal (harness `renewCalls`), persists only the initialization, then one shared wipe and no reconnect. |
| MSGR-12.10 AC2, `test/unlink.test.mjs` | Updated: after refused upgrades, an authenticated socket renews through the periodic check while open and at its network end, not when it opens. |

Every asynchronous assertion waits on a named, bounded signal (`within`, harness `signals().next`).

Live relay timing, a real phone revocation and the actual hourly OS timer were not observed. These fixtures do not
establish them.
