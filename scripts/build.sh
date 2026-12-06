#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
for source in audio/azan-default.mp3 audio/azan-fajr.mp3 data/locations/; do
    if [ ! -e "$source" ]; then
        printf 'Missing local build input: %s. See scripts/README.md.\n' "$source" >&2
        exit 1
    fi
done
version=$(node -p 'require("./manifest.json").version')
mkdir -p dist
stage=$(mktemp -d "$PWD/dist/.build.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
unpacked="$stage/unpacked"
mkdir -p "$unpacked/data"
cp manifest.json background.js library.js strings.js prayer.js fonts.css newtab.{css,html,js} options.{css,html,js} popup.{css,html,js} offscreen.{html,js} LICENSE CREDITS.md PRIVACY_POLICY.md "$unpacked/"
cp -R _locales assets audio icons libs "$unpacked/"
cp data/adhkar.json data/adhkar-LICENSE.txt "$unpacked/data/"
cp -R data/locations "$unpacked/data/"
node scripts/location-index.mjs "$unpacked/data/locations"
/usr/bin/python3 scripts/catalog.py export "$unpacked/data/catalog"
test -s "$unpacked/data/catalog/index.json"
test -s "$unpacked/assets/garden-dawn.webp"
test -s "$unpacked/assets/garden-night.webp"
test -s "$unpacked/audio/azan-classic.ogg"
(
    cd "$unpacked"
    zip -q -r "$stage/release.zip" .
)
unzip -tq "$stage/release.zip"
target="dist/chrome-v$version-unpacked"
backup="$stage/previous"
if [ -d "$target" ]; then mv "$target" "$backup"; fi
if ! mv "$unpacked" "$target"; then
    if [ -d "$backup" ]; then mv "$backup" "$target"; fi
    exit 1
fi
mv "$stage/release.zip" "dist/hadith-garden-chrome-v$version.zip"
printf '%s\n' "$PWD/$target" "$PWD/dist/hadith-garden-chrome-v$version.zip"
