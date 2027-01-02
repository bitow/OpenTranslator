# Contributing

- Node.js 18+, no npm dependencies and no runtime build step (CI: Node 20 and 22; zstd features need Node 22.15+)
- Run `node tests/run-all.js` before a pull request and add a test for every bug fix (120 standalone suites)
- UI strings are written in Russian; add new translations to `EXTRA` in `public/i18n.js` and keep en/ja/zh/hi parity (`node tests/i18n.test.js`). The main `DICT` block is produced by an external helper; `EXTRA` is where later additions are kept
- Fixes should work at engine level, not for a single game
- Do not commit game files, `data/`, third-party binaries or code taken from closed-source tools

## Version and release

- The version is kept in sync in `package.json`, `README.md`, `README.ru.md`, `CHANGELOG.md`, `CHANGELOG.ru.md`, the server, hook scripts, UI/API version output and `tests/version-consistency.test.js`; run that test after any version change. Unity hook sources and binaries keep their build version (0.90) until rebuilt (not rebuilt in 0.93). Do not bump the version without the maintainer's approval.
- Release archive naming: `OpenTranslator-<version>.zip` plus `OpenTranslator-<version>.zip.sha256`; the archive includes third-party runtimes from `docs/RUNTIME.md`. Validate a package with `node tools/check-release.js <zip> --ver=<version>` (the zip is packed outside the repository; there is no packer in `tools/`).
- Releases and tags are created by the maintainer. Do not push tags or create GitHub Releases without permission.
- Engine compatibility matrix: `docs/COMPATIBILITY-093.md`; test protocol: `docs/TEST-REPORT-093.md`; live test history 0.89–0.92: `docs/TEST-HISTORY-089-092.md`; security model and residual risks: `docs/SECURITY-REPORT-093.md`; release report: `docs/REPORT-093.md`; inspiration and licenses: `docs/INSPIRATION-AND-THIRD-PARTY.md`; historical task list: `docs/TODO-090.md`.

## Documentation

- Update `CHANGELOG.md` and `CHANGELOG.ru.md` together. The 0.93 section is grouped as Added / Fixed / Security / Changed (Russian headings in `CHANGELOG.ru.md`); older sections keep their original grouping.
- Keep claims backed by code or tests. Distinguish automated tests from live game runs; do not present planned features as finished.
- Never commit API keys, `data/hook-secret`, logs or game data. See [SECURITY.md](SECURITY.md).
