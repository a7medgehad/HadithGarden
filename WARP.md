# Repository guide for Warp

Follow [CONTRIBUTING.md](CONTRIBUTING.md) for commands, test profiles, and pull requests. For build inputs, packaging, and optional catalogue maintenance, see [scripts/README.md](scripts/README.md).

- `manifest.json` defines the shipped Manifest V3 surfaces. Start with `newtab.*`, `options.*`, `popup.*`, `background.js`, and `offscreen.*`.
- `library.js` and `strings.js` handle catalogue access, preferences, and interface languages. `prayer.js` handles prayer times and Hijri dates.
- `site/` and `scripts/build-site.mjs` build the separate bilingual website.
- Load the generated unpacked directory, not the repository root. Use a disposable profile for tests and never include local data or credentials in a change.
