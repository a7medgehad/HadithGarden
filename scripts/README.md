# Local catalogue maintenance

Use the official `HadithTable.sql.gz` downloaded from Sunnah.com. Before building, prepare `data/locations/` and the two local Adhan recordings as described below. From the repository root:

```sh
/usr/bin/python3 scripts/catalog.py import "$HOME/Downloads/HadithTable.sql.gz"
/usr/bin/python3 scripts/catalog.py maintain
/usr/bin/python3 scripts/catalog.py install-launch-agent
./scripts/build.sh
```

The audit reads the generic password named `Hadith Garden Sunnah.com API` for the current macOS user from the login Keychain. The launch agent runs at login and checks every hour. It enforces the daily quota in Asia/Dubai and retries after the upstream wait. Logs are at `~/Library/Logs/HadithGarden-Catalog.log`. The catalogue database and audit checkpoints are at `~/Library/Application Support/Hadith Garden`. The default installer targets the user’s login session.

A fresh public checkout does not include the maintainer's SQL snapshot, generated city index, or the two owner-supplied Adhan MP3s. For the local Chrome build, provide the general and Fajr recordings at `audio/azan-default.mp3` and `audio/azan-fajr.mp3`, respectively. Confirm redistribution rights before sharing any package containing these files. The public website build needs none of them.

If automated download is refused, move the newer provider download into `~/Library/Application Support/Hadith Garden/incoming/HadithTable.sql.gz` for the launch agent to pick up. The manual import command can read the file directly from Downloads. The import checks a candidate before replacing data. The next packaging run includes the accepted data and recent verified corrections. An installed extension sees catalogue changes after reloading an updated unpacked build.

To recreate the bundled city catalogue, download `cities500.zip` and `admin1CodesASCII.txt` from GeoNames, extract the tab-separated file and run `node scripts/locations.mjs cities500.txt admin1CodesASCII.txt`. The build uses only an explicit runtime file list.

To regenerate the Chrome PNG icons from the SVG marks, run `node scripts/render-icons.cjs` with Playwright available. `HADITH_PLAYWRIGHT` can point to the installed Playwright module and `HADITH_GOOGLE_CHROME` to a local Chrome executable. The release build uses the checked-in PNGs and does not require Playwright.

After `node tests/chrome-e2e.cjs` generates the listing screenshots, use FFmpeg to generate the 440 × 280 promotional tile:

```sh
ffmpeg -y -i assets/garden-dawn.webp -i icons/icon-128.png \
  -filter_complex '[0:v]scale=440:280:force_original_aspect_ratio=increase,crop=440:280,eq=brightness=-0.12[bg];[1:v]scale=118:118[logo];[bg][logo]overlay=(W-w)/2:(H-h)/2' \
  -frames:v 1 -q:v 3 output/playwright/store/small-promo.jpg
```
