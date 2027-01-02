# Security

Please report vulnerabilities through GitHub **private vulnerability reporting** (Security tab), not in public issues. Include the version, steps to reproduce and the impact.

## Supported versions

| Version | Supported |
|---|---|
| 0.93 | Yes (current) |
| 0.92 | No (historical release) |
| 0.91 | No (historical release) |
| 0.90 and older | No (historical releases) |

## Sensitive local data

The application keeps state in the `data/` folder next to it:

- `data/config.json` may contain an API key for an OpenAI-compatible provider. Remove it before sharing the file or logs.
- `data/hook-secret` is a secret used to derive per-game hook tokens (64 hex characters / 32 random bytes, mode 0600). Do not share it.
- `data/logs/events.jsonl` and `data/fm-journal/*.jsonl` are security and file-operation journals; they may contain game paths and names.
- `data/library.json`, snapshots, presets and translation caches contain game paths and game text.

## Scope notes

- The local HTTP API is bound to `127.0.0.1` and has no user login; `confirm:true` is a safety confirmation, not authentication. Dangerous plan-based operations require a one-time `planId`. Do not expose the port beyond loopback.
- The Eval Bridge (`/api/mv/eval`) is disabled by default and runs arbitrary JavaScript in the game page without a sandbox when Developer Mode is explicitly enabled in the UI.
- Protection mechanisms, threat model and known limitations are documented in [docs/SECURITY-REPORT-093.md](docs/SECURITY-REPORT-093.md) (0.93), with background in [docs/SECURITY-REPORT-092.md](docs/SECURITY-REPORT-092.md) (0.92), [docs/SECURITY-REPORT-091.md](docs/SECURITY-REPORT-091.md) (0.91) and [docs/SECURITY-REPORT-090.md](docs/SECURITY-REPORT-090.md) (0.90).
