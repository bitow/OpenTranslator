# Contributing

- Node.js 18+, no npm dependencies and no build step (CI: Node 20 and 22; zstd features need Node 22.15+)
- Run `node tests/run-all.js` before a pull request and add a test for every bug fix
- UI strings are written in Russian; add translations to `EXTRA` in `public/i18n.js`
- Fixes should work at engine level, not for a single game
- Do not commit game files, `data/`, third-party binaries or code taken from closed-source tools
