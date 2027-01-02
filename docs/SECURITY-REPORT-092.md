# Security report — OpenTranslator 0.92

Date: 2 January 2027. Scope: 0.92 changes plus regression checks of the 0.90/0.91 security model. This is a local loopback application (no login); it protects against other web pages, accidental actions and malformed input, not against a local process running with the same user rights.

## 1. Model (unchanged from 0.90/0.91)

- Server binds `127.0.0.1` only; Host/Origin checks reject cross-site requests; own-origin UI requests are allowed after hook verification.
- Per-game hook token (`X-OT-Hook`, stored per game in `data/hook-secret`), replay protection (`X-OT-Ts` + `X-OT-Nonce`, nonce cache fail-closed), token-bucket rate limits (`server/security.js`).
- Dangerous actions require explicit `confirm:true` and produce an audit event in `data/logs/events.jsonl`.
- File-manager/editor writes create verified backups (size/SHA-256), use atomic temp+rename, validate paths against traversal; map writes refuse unknown keys/ids and create a byte-checked backup before writing.
- `planId` transaction checks for inspector actions; hooks run asynchronous translation (no sync XHR/HTTP).

## 2. New in 0.92

### Response headers

`sendJson` now sets: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Access-Control-Allow-Origin` (own origin when known, otherwise `*` for hook requests), `Access-Control-Allow-Headers: Content-Type, X-OT-Hook, X-OT-Ts, X-OT-Nonce`, `Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS`.

Static UI responses add `Permissions-Policy: geolocation=(), microphone=(), camera=()` and, for HTML documents, a Content-Security-Policy: `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`. `unsafe-inline` for scripts/styles is kept deliberately for the early theme bootstrap and style attributes; `object-src`, `base-uri` and `frame-ancestors` are locked down.

### Save editor (`/api/saves/*`)

- IDs are opaque base64 identifiers mapped by the server to files inside the detected save directories only; path traversal and symlink escapes are rejected (`invalid_input`/`traversal` → 400, `forbidden` → 403, `not_found` → 404, `too_large` → 413).
- Read is allowed without confirmation; write and restore require `confirm:true` and always back up the previous file first (`/api/saves/backups`, `/api/saves/restore`).
- Parsers only decode supported formats (MV/MZ LZString/JSON, RGSS Marshal, Ren'Py zip, generic JSON); unsupported/corrupt files are reported read-only and never overwritten.
- Routes `/api/saves/*` are classified with cheat/file-manager routes for rate limiting and origin checks.

### Map editor (`/api/maps/*`)

- `mapId` must be an integer 1..9999; file path is built by the module and checked against the game directory (including realpath).
- `patchMap` validates every key (allow-list), coordinates, event ids, page structure, limits on counts/sizes; supports `dryRun`; a real write requires `confirm:true`, creates a `.otbak` copy verified byte-for-byte, writes atomically and re-reads the result.
- RGSS map files are read-only; live actions use existing confirmed cheat actions (`map.eventMove`, `map.tpEvent`, etc.). `/api/maps/*` is in the cheat/file-manager group.

### Cache invalidation (`/api/trs/fingerprint`, `/api/trs/invalidate`)

- Fingerprint is SHA-1 over text, source and target languages and cache record format version (`v:2`); legacy records without `fp` are flagged, mismatches detected.
- Invalidation requires `confirm:true` unless `dryRun:true`; a backup `<cache>.otbak-<ts>` is created before changing/removing the file; the cache file is rewritten atomically or removed only when no records remain; no backup when nothing matches.

### AI assistant / engine timeout

- `aiTimeoutMs` raised to 300 000 ms (client `AI_TIMEOUT_MS`, server `aiAsk` and OpenAI chat timeout). This fixes false timeouts while a local model loads; it does not remove timeout protection.

### Modular server

- Domain routes in `server/routes/*` are invoked before the main `/api/` handler; each module's errors are caught and returned as JSON 500 without crashing the process. Invalid/malformed input returns 400/413 as defined by the module.
- New static file names (`events.js`, `msglog.js`, `mapeditor.js`, `saveeditor.js`, `compat.js`, `fingerprint.js`) are served from `public/` with the same no-store/no-sniff headers.

## 3. Verification

- `tests/ui-092.test.js`: headers/CSP presence, modular requires, AI timeout config.
- `tests/fingerprint-092.test.js`, `saveeditor-092.test.js`, `mapeditor-092.test.js`, `msglog-092.test.js`, `compat-092.test.js`: mutation guards (confirm/dryRun), traversal/limits, backup and restore paths, allow-lists.
- Existing suites (`security-090`, `security`, `audit-fixes2-087`, `hook-token-087`, `inspector-security-087`) passed in the 120-suite run.
- Live clean-stand checks: `/api/trs/invalidate` without confirm → `confirm_required`; `/api/maps/read` read-only/editable flags correct; `/api/msglog/clear` requires confirmation; security headers observed in API responses; no token values are written to reports or logs.

## 4. Residual risks / notes

- CSP allows `'unsafe-inline'` for scripts and styles; moving to nonces/hashes is future work.
- Local processes with the same user rights can read `data/hook-secret` and config; this is outside the threat model.
- Save/map writes are inherently destructive; safety relies on `confirm:true`, backups and the UI's explicit warnings. Users should keep their own backups.
- Unity/UE loaders (BepInEx, MelonLoader, UE4SS, mkxp-z) may trigger antivirus warnings; that is expected for DLL injection/loaders.
- `hook-secret` and tokens must never be copied into release packages, docs or reports; the release audit checks for user data and secrets.
