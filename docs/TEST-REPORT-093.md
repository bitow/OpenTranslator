# Test report — OpenTranslator 0.93

Date: 2 January 2027. Environment: Windows 11, Node v24.19.0, tests via `node tests/run-all.js`. 0.93 is an audit/hardening release; live game launches were not performed (see the limitation section). Cumulative live history 0.89–0.92: [TEST-HISTORY-089-092.md](TEST-HISTORY-089-092.md).

## 1. Automated suites

Result: **121 passed, 0 failed** (~92 s on Windows 11 / Node 24.19.0).

New in 0.93:

| Suite | Covers |
|---|---|
| `audit-093.test.js` | Regression tests for the audit fixes: strict snapshot IDs/counts/booleans/null variables/self-switch shape/truncated & partial reporting/`stateDiff gold:null`; mandatory one-time `planId` (`plan_required`, `stale_plan`, payload binding); Origin `null`/foreign localhost/cross-site without hook token → 403 and with valid token → 200; Developer Mode for `/api/mv/eval` (403/400/200); saves data-dir guard; TRS invalidation clears the in-memory buffer; scheduler `maxQueue`/dedupe/abort; CSP and UI static checks (i18n skip, save editor container, map editor page, events map reset). |

Updated for the new contracts:

- `async-hooks-090`, `hooks-update-090` — hook version 0.93 for MV/NW/RGSS/Ren'Py; Unity-хуки проверяются как build 0.90 (не пересобирались).
- `audit-fixes2-087`, `cheathist`, `cheatpresets`, `restore-086`, `inspector-matrix-087`, `inspector-security-087` — test request helpers obtain a one-time `planId` via dryRun before `confirm:true` (same flow as the UI).
- `gameinspector-087`, `inspector-graph-why-090` — direct inspector API requires `planId`; legacy no-plan activation now returns `stale_plan`; empty-plan/no-live checks keep their statuses.
- `hook-token-087`, `security`, `misc-086` — Origin `null` without a token is rejected (403); valid token accepted; native no-Origin legacy requests still work.
- `langdetect` — a single line no longer pins `fromLang` in the library record.
- `mv-eval`, `server-090` — Developer Mode enabled explicitly in fixtures; confirm required for `/api/mv/eval`; `var-json/rollback` requires `confirm`.
- `restore-086` — negative item count is dropped with `truncated` instead of becoming 0.
- `version-consistency` — 0.93 versions, README/CHANGELOG links, 0.93 documents.

## 2. Security checks in tests

- `SEC-01` — Origin null/localhost foreign port/cross-site, token, nonce/replay and legacy paths covered by `audit-093`, `security`, `hook-token-087`, `misc-086`.
- `SEC-03` — planId required, payload mismatch, replay, expiry, wrong exe/target covered by `audit-093`, `inspector-graph-why-090`, `inspector-security-087`, `server-090`.
- `SEC-07` — Eval Bridge disabled by default, enabled only via config `devMode`, confirm required.
- `SEC-10` — saves endpoints refuse the data/repository directory.
- `MC-01…09` — unit and HTTP checks in `audit-093` and updated `cheathist`/`restore-086`.

## 3. Limitations (not tested in 0.93)

- No live game launches, no Windows runtime/hook binary execution (MKXP-Z, Unity, UE4SS) in this audit; hook changes are covered by static/VM tests and existing suites.
- RT-03 (RGSS3 live readiness) and Ren'Py `ready/verified` were not re-verified live.
- Performance: micro-benchmarks of `cheathist` 0.92 vs 0.93 are in [FINAL_AUDIT_REPORT.md](FINAL_AUDIT_REPORT.md) §8; HTTP/live latency and load tests were not measured.
- Release package verification (zip, checksum, Defender, CI) is recorded in [REPORT-093.md](REPORT-093.md) after packaging.
