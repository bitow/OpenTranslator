# Security report — OpenTranslator 0.93

Date: 2 January 2027. Full source audit: [docs/audit-093/SECURITY_AUDIT.md](audit-093/SECURITY_AUDIT.md), independent verification: [docs/audit-093/INDEPENDENT_REVIEW.md](audit-093/INDEPENDENT_REVIEW.md), summary: [FINAL_AUDIT_REPORT.md](FINAL_AUDIT_REPORT.md).

## Threat model (unchanged)

- The HTTP API listens on `127.0.0.1` only; Host validation is loopback-only. There is no user login: the API protects against web pages (CSRF/DNS rebinding/origin abuse) and accidental actions, not against a local process running with the user's rights.
- Game hooks use per-game tokens `X-OT-Hook` derived from `data/hook-secret`; hooks 0.90+ also send `X-OT-Ts`/`X-OT-Nonce` with replay protection.
- Dangerous mutations require confirmation; from 0.93 plan-based operations require a one-time `planId` bound to operation, game, payload/target and TTL (60 s).
- Events are journaled in `data/logs/events.jsonl`.

## Closed in 0.93

| ID | Change |
|---|---|
| SEC-01 | `Origin: null`, foreign localhost ports and browser cross-site requests no longer count as a trusted game page. Bridge endpoints are allowed for them only with a valid hook token (no legacy fallback); other API routes return 403. `chrome-extension://` (NW.js) remains a game-context bridge origin. |
| SEC-02 | `/api/inspector/var-json/rollback` requires `confirm:true`. |
| SEC-03 | `planId` is mandatory and one-time for snapshot restore, preset apply and inspector activation; payload/target/exe mismatch, replay and expiry return `stale_plan` / `plan_required`. UI fetches the plan via dryRun. |
| SEC-05 | Requests without Origin but with `Sec-Fetch-Site: cross-site|same-site` are restricted to bridge paths and require a token; GET side-effect routes are no longer reachable by `<img>` from external sites in modern browsers. |
| SEC-06 | `/api/hook/ready` writes version via `setHookVer` (bounded map) and records `verified:true` only after checking the token. |
| SEC-07 | Eval Bridge `/api/mv/eval` is disabled by default (`config.devMode=false`), returns 403 `dev_disabled`, logs attempts to the security journal, requires `confirm:true`, and is explicitly warned in the UI as non-sandboxed. |
| SEC-08 | File manager atomic writes `fsync` data before `rename`. |
| SEC-10 | Save editor routes (`/api/saves/*`) reject `gameExe` pointing into the OpenTranslator data directory or repository root. |
| SEC-14 | Cover download does not follow redirects (`redirect:'error'`), keeping the host allowlist effective. |

## Residual risks (documented, not hidden)

- **SEC-04 (P2):** `/api/krkr/translate`, `/api/wolf/translate`, `/api/ue/translate`, `/api/godot/build` accept arbitrary `gameDir`/`gameExe` paths without library binding or server confirm. Keep the server bound to loopback; UI flows use library games.
- **SEC-08 (P2):** `/api/launch` can spawn an arbitrary existing `.exe` with arguments; `/api/library` POST accepts a path and may write launcher `.bat`/hook files in its folder. Intended for the local user, but not a security boundary.
- **SEC-09 (P3):** several mutating routes (library remove, trs clear/set, glossary, varloc, collections/themes deletes, config POST, etc.) rely on the absence of untrusted origins rather than `confirm:true`. Tracked for a unified mutation-plan policy.
- **SEC-12 (P3):** `ot_hook_config.json` in a game folder contains `hookToken` in plaintext (file mode 0600 is not enforced on all filesystems).
- **SEC-13 (P3):** `GET /api/config` returns configured engine API keys to the own-origin UI; the settings field holds the key value.
- **SEC-11 (P3):** the native pick-exe temp file/race.
- Local process access, XSS in browser extensions, and malicious game files remain outside the threat model.

## Tests

See [TEST-REPORT-093.md](TEST-REPORT-093.md) (121 suites) and `tests/audit-093.test.js`.
