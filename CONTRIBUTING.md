# Contributing to Hadith Garden

Bug reports, translation improvements, accessibility fixes, and focused pull requests are welcome in English or Arabic. Search the [existing issues](https://github.com/a7medgehad/HadithGarden/issues) first. For security issues, use the [private reporting process](SECURITY.md).

## Set up and test

Use Node.js 22 and Python 3. The website preview and unit tests work from a fresh checkout without credentials or the hadith dump:

```sh
node --test tests/prayer.test.cjs
python3 -m unittest discover -s tests -p '*_test.py'
node scripts/build-site.mjs --preview
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist/hadith-garden-site-preview
```

Open [the local preview](http://127.0.0.1:8000/) and check both languages. For packaged extension work, first follow [local build prerequisites](scripts/README.md#local-extension-build). Load the versioned unpacked build in Chrome 116 or later. Chrome APIs are not available when serving the extension pages over HTTP.

The browser suites use Playwright. Install it in a separate scratch directory, not in this repository, and point the tests at that installation and your Chrome binary:

```sh
tools_dir="$(mktemp -d)"
npm install --prefix "$tools_dir" playwright
export HADITH_PLAYWRIGHT="$tools_dir/node_modules/playwright"
export HADITH_GOOGLE_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
node tests/site-e2e.cjs
# Run after building the unpacked extension:
node tests/chrome-e2e.cjs
```

Adjust the Chrome executable path if needed. The suites create temporary browser profiles and write ignored artifacts to `output/playwright/`. CI runs unit tests and the website build without proprietary build inputs.

## Open a pull request

1. Create a branch from `main` and keep the change focused.
2. For UI changes, check Arabic RTL and English, a narrow viewport, light and dark themes, and keyboard navigation. Include screenshots without personal information.
3. For content corrections, include the collection, reference or URN, and a reliable source. Do not silently alter translations, grade hadith, or upload third-party data or audio without the applicable rights.
4. Explain what changed and what you tested. Mention limitations clearly and leave versioning and publishing to the release process.

Never commit API keys, raw SQL dumps, local Chrome profile data, private permission correspondence, or build artifacts. See [project and third-party credits](CREDITS.md).
