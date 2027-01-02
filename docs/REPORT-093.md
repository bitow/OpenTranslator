# OpenTranslator 0.93 — release report

Date: 2 January 2027. Previous release: 0.92. 0.93 is an audit, security-hardening and stabilization release: no new engines or user-facing modules were added, existing functionality is preserved.

## 1. Goals of 0.93

1. Full repository audit across seven workstreams (security, game runtime, MCenter/data integrity, translation engine, frontend/UX, QA/DevOps, independent reviewer) with confirmed findings separated from risks/recommendations.
2. Fix confirmed P0/P1 defects and selected P2/P3 issues without breaking existing features.
3. Enforce confirmation plans (`planId`), isolate the Eval Bridge behind Developer Mode, tighten Origin/CSRF checks, strict snapshot validation, scheduler limits, atomic file writes.
4. Update tests, documentation and versions; keep the repository and release package free of user/game/test data.

## 2. Implemented

### Security

- Bridge endpoints with `Origin: null`, foreign localhost ports or browser cross-site context require a valid hook token (no legacy fallback); other API routes are closed for them.
- `planId` is mandatory and one-time for snapshot restore, preset apply and inspector activation (bound to operation/exe/payload, 60 s TTL); UI obtains it via dryRun.
- `/api/inspector/var-json/rollback` requires `confirm:true`.
- Eval Bridge (`/api/mv/eval`) is disabled by default; Developer Mode (`config.devMode`) must be enabled explicitly in the UI; attempts are journaled; the UI warns that code runs without a sandbox.
- `/api/hook/ready` records `verified` only with a valid token and bounds the version map.
- Save editor routes reject the application data/repository directory.
- Cover download does not follow redirects.
- File manager atomic write fsyncs data before rename.

### Data integrity (MCenter)

- Strict game IDs (safe positive integers up to 1,000,000), strict item counts (no `Math.floor` of fractions, no `null/true/Infinity → 0/1`), null variables preserved, switch strings `"false"/"0"` parsed as off.
- Foreign/unrecognized self-switch shapes no longer clear all self-switches; explicit empty list still means "none".
- Snapshots report `truncated/omitted`; RGSS snapshot flags truncation; restore of a truncated snapshot returns `partial:true`/`ok:false` with a warning in API and UI.
- Action results from game hooks are classified consistently (`{ok:false}` / RGSS `"error:…"` / `"not supported"` are failures), and restore verification lists self-switch mismatches; `stateDiff` no longer treats missing gold as zero.
- History arguments keep target/applied/failed/snapshotId/planId/page.

### Translation and scheduling

- Request timeout (`TimeoutError`, retryable) is separated from external cancellation; retry/fallback works on timeouts.
- `autotr` does not complete the job or delete the remaining lines on timeout/AbortError.
- Game language is no longer pinned forever from a single short line; only safe on-the-fly detection for the current line, library update via sampling.
- Google batch validates response length (TR-05).
- TRS invalidation clears the in-memory buffer after removing entries.
- Scheduler gained `maxQueue` (default 2000, fast 429 rejection), `dedupeKey` for identical queued tasks and aborts.

### Game runtime

- RGSS: generic window redraw is tied to a translation generation (`GENERIC_GEN`) and refreshed at most every 0.25 s per window, eliminating the permanent ~4 Hz redraw loop.
- Hook version strings updated to 0.93 for MV, NW, RGSS and Ren'Py; Unity Mono/IL2CPP hooks keep build version 0.90 (not rebuilt in 0.93).

### Frontend/UX

- CSP allows loopback ports for the server-restart port check and Steam CDN images for covers.
- Data panels (`#ccBody`, `#mvEvalLog`, `#rvTable`, `#aiChat`) are excluded from the i18n MutationObserver.
- Save editor returns to the Tools container after being mounted in MCenter; map editor honours the selected page; Events resets selection when the map changes.
- Honest statuses for save/translate/OTLoc operations (server `ok:false` is shown as an error, engine error is not shown as "same text", failed OTLoc names are retried).

## 3. Verification

- Automated suites: **121 passed, 0 failed** (`node tests/run-all.js`), including new `tests/audit-093.test.js`.
- Performance micro-benchmarks 0.92 vs 0.93 (7000-entry state): see [FINAL_AUDIT_REPORT.md](FINAL_AUDIT_REPORT.md) §8.
- Live game launches: **not performed in 0.93** (audit release); compatibility matrix carries 0.92 live results with this limitation stated.
- Release package: `OpenTranslator-0.93.zip` — 1557 files; `node tools/check-release.js OpenTranslator-0.93.zip --ver=0.93` — «ИТОГ: пакет полный» (обязательные компоненты на месте, package.json 0.93). SHA-256 и размер публикуются в ассете `OpenTranslator-0.93.zip.sha256` и в описании релиза (внутрь архива хеш не вкладывается).
- Clean package check: archive unpacked outside the repository; no `data/`, no `.git`, no `runtime/mkxp-z/mkxp.json`, no save-like files, 0 personal/game path hits; `node tests/run-all.js` in the unpacked copy — **121 passed, 0 failed**. Windows Defender (`MpCmdRun -Scan -ScanType 3`) — угроз не найдено.
- CI and the published GitHub release (`v0.93`, assets zip + sha256) are verified after publication in the release hand-off; see also [TEST-REPORT-093.md](TEST-REPORT-093.md), [SECURITY-REPORT-093.md](SECURITY-REPORT-093.md), [COMPATIBILITY-093.md](COMPATIBILITY-093.md).

## 4. Known limitations / next release

See [FINAL_AUDIT_REPORT.md](FINAL_AUDIT_REPORT.md) §7 and §12. Key residual items: SEC-04/08/09/12/13, MC-11/12/14/15/25, TR-04/10/14/19, RT-01/04/05/09/10/13/21/29, FE-08/10/11/13/15/20, QA-01/02/03/04/10/19/21; RT-03 (RGSS3 live) and Ren'Py `ready/verified` were not re-verified live.
