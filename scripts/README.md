# Build and maintenance

## Local extension build

The release build is maintained on macOS with Bash, Node.js 22, `/usr/bin/python3`, ZIP, and unzip. The public checkout does not include the catalogue database or all build inputs:

1. Obtain the official `HadithTable.sql.gz` from [Sunnah.com](https://sunnah.com/developers) and import it using the command below.
2. Download the [GeoNames exports](https://download.geonames.org/export/dump/) `cities500.zip` and `admin1CodesASCII.txt`. Extract `cities500.txt`, then run `node scripts/locations.mjs cities500.txt admin1CodesASCII.txt` with the actual paths to the files.
3. Supply authorized regular and Fajr MP3 recordings at `audio/azan-default.mp3` and `audio/azan-fajr.mp3`. Keep third-party inputs out of Git and check the [credits and redistribution terms](../CREDITS.md) before sharing a build.

```sh
/usr/bin/python3 scripts/catalog.py import "$HOME/Downloads/HadithTable.sql.gz"
./scripts/build.sh
```

Use **Load unpacked** at `chrome://extensions/` and select the generated `dist/chrome-v<version>-unpacked` directory. The matching Store ZIP is `dist/hadith-garden-chrome-v<version>.zip`. The version comes from `manifest.json`. Do not zip the repository root: the build stages an explicit list of runtime files.

Importing and building do not require an API key or a scheduled job. The public website and unit tests need none of the above inputs; see the [contribution guide](../CONTRIBUTING.md).

## Optional catalogue maintenance

Maintainers with Sunnah.com API access can run `/usr/bin/python3 scripts/catalog.py maintain` manually or run `/usr/bin/python3 scripts/catalog.py install-launch-agent` to install the scheduled macOS job.

The audit reads the generic password named `Hadith Garden Sunnah.com API` for the current macOS user from the login Keychain. The launch agent runs at login and checks every hour. It enforces the daily quota in Asia/Dubai and retries after the upstream wait. Logs are at `~/Library/Logs/HadithGarden-Catalog.log`. The catalogue database and audit checkpoints are at `~/Library/Application Support/Hadith Garden`. The default installer targets the user’s login session.

If automated download is refused, move the newer provider download into `~/Library/Application Support/Hadith Garden/incoming/HadithTable.sql.gz` for the launch agent to pick up. The manual import command can read the file directly from Downloads. The import checks a candidate before replacing data. The next packaging run includes the accepted data and recent verified corrections. An installed extension sees catalogue changes after reloading an updated unpacked build.

## Icons and listing media

To regenerate the Chrome PNG icons from the SVG marks, run `node scripts/render-icons.cjs` with Playwright available. `HADITH_PLAYWRIGHT` can point to the installed Playwright module and `HADITH_GOOGLE_CHROME` to a local Chrome executable. The release build uses the checked-in PNGs and does not require Playwright.

After `node tests/chrome-e2e.cjs` generates the listing screenshots, run the FFmpeg-based art script for both promotional tiles and the website's share preview. It crops the existing dawn artwork without adding logos or text.

```sh
bash scripts/render-store-art.sh
```
