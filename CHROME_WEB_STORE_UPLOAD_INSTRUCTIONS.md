# Chrome Web Store submission checklist

## Release files

- `dist/hadith-garden-chrome-v1.4.10.zip` is the current release candidate. Do not use the legacy ZIP in the repository root.
- `dist/chrome-v1.4.10-unpacked` is the matching local test package.
- `icons/icon-128.png` is the transparent 128 x 128 store icon bundled in the ZIP. The release also includes smaller PNGs for the Chrome toolbar and browser tabs.
- `dist/hadith-garden-store-media-v1.4.9.zip` contains screenshots from the actual extension, the icon, both promotional tiles, and the bilingual listing copy. Check the [image requirements](https://developer.chrome.com/docs/webstore/images) before uploading.

## Before submitting

1. Confirm authorization to redistribute the bundled Sunnah.com catalogue and the two Kurd Adhan recordings. API access by itself does not establish that authorization. See [Sunnah.com reproduction terms](https://sunnah.com/about) and `RELEASE_QA.md`.
2. Publish the bilingual site and use its publicly readable `/privacy/` page in the Privacy tab. Describe the extension's on-device storage and its user-initiated location use.
3. Use `CHROME_STORE_DESCRIPTION.md` for the English and Arabic listing copy and upload the matching screenshots in the dashboard. Manifest localization alone does not fill the detailed descriptions.

## Review submission

Open the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole/). For an existing item, upload the candidate ZIP to that item. For a first release, add a new item. Complete the listing, privacy, and distribution details, then follow the [official submission guidance](https://developer.chrome.com/docs/webstore/publish). The local build and tests do not constitute store approval.

Single purpose: turn the Chrome New Tab into a personal Islamic reading and prayer dashboard. Declare the actual manifest permissions:

| Permission | Purpose |
| --- | --- |
| `storage` | Keep preferences, reading progress, favorites, location and reminders in the browser profile. |
| `alarms` | Schedule prayer and remembrance reminders and refresh the prayer countdown badge. |
| `offscreen` | Play Adhan audio even when the dashboard is not open. |
| `notifications` | Show opt-in prayer and remembrance notifications. |

Location is requested via the browser when the user clicks **Use my location**. Manual city selection is available without location permission. No website access permission is declared.

## Public site and launch

1. Run `node scripts/build-site.mjs --preview` for a local preview. Do not publish `dist/hadith-garden-site-preview`; it is marked `noindex`.
2. Before submission, set `SITE_URL` to the final public HTTPS address and run `node scripts/build-site.mjs`. Deploy `dist/hadith-garden-site` to that address on a static host. Keep the app's public privacy and support links reachable. A dedicated host root is preferred: on a shared subpath, the site's sitemap can remain in the subpath, but crawl rules come from the host's root `robots.txt`.
3. Once the public listing is live, rebuild with `SITE_URL` unchanged and `STORE_URL` set to the real Chrome Web Store listing. Redeploy and verify both languages, the install link, share preview, and sitemap. The site will not show a store link until one is supplied.
4. Verify the website in [Search Console](https://search.google.com/search-console/about), submit `sitemap.xml`, and inspect both language URLs. Pages have self-canonicals, reciprocal language links, a real FAQ, and structured product information without invented ratings. Google [does not require separate AI-specific markup](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide).
5. Share the Arabic or English page where it is useful: relevant mosque newsletters, study groups and communities that allow recommendations. Show one real demo: select a city, see the next prayer, and open the adhkar panel. Use the store dashboard's aggregate impressions, installs and uninstalls, plus Search Console for site queries, to learn which descriptions and screenshots help. Do not buy reviews, incentivize installs or make ranking claims. Keep the site and listing accurate as features change.

The GitHub Pages workflow builds only the website. It defaults to `https://a7medgehad.github.io/HadithGarden/`. To move to a custom domain, connect it in **Settings → Pages**, enable HTTPS, then set the repository Actions variable `SITE_URL` to its HTTPS URL and run **Hadith Garden website**. Once the live Store listing is ready, set the repository Actions variable `STORE_URL` and rerun the workflow.

Use the [existing public listing](https://chromewebstore.google.com/detail/hadith-garden/hobhdiokpgjknoegmobidndniapmcena), not a new item. Keep the repository Actions variable `STORE_UPDATE_PENDING` set to `true` while the listing serves the older extension. Publish the new English and Arabic copy, updated screenshots and icon with the approved package so visitors see features that are actually available. After verifying the new Store version, remove `STORE_UPDATE_PENDING` and rerun the workflow.
