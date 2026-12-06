# Hadith Garden release QA

## 1.4.11 Arabic punctuation

- Keep Uthmanic Hafs for supported Arabic letters and their shaping. Use the bundled Naskh font for the Arabic comma, semicolon, question mark, separators and other characters mapped to placeholders by Hafs.
- The Chrome glyph-selection test reproduced the bad comma on 1.4.10 and passed on 1.4.11. The full Chrome, prayer and catalogue suites passed on the candidate.

## 1.4.10 typography and first-run defaults

- Match Quran Tab's Uthmanic Hafs v2.2 reading font and Readex Pro interface font. Both are bundled locally; Noto Naskh Arabic covers missing Arabic glyphs.
- Default the interface to Chrome's UI language for Arabic, English, French and Turkish. Other languages fall back to English. A saved setting takes precedence.
- Enable the Chrome toolbar countdown by default once prayer times are configured, without overriding a saved opt-out. This local release does not replace the 1.4.9 Store submission.

## 1.4.9 new brand and store media

- Added the emerald book, crescent and garden arch mark in the New Tab header, popup, Chrome toolbar, notifications and Store icon. Checked PNG sizes and transparency, including the simplified toolbar-size artwork.
- Passed the Google Chrome regression suite and captured eight 1280 x 800 listing screenshots across Arabic/English and dawn/night. The release media includes text-free 440 x 280 and 1400 x 560 promo tiles, bilingual copy and the existing Store, homepage, privacy and support links.
- The package contains 44,896 hadith in 15 collections. The publisher confirmed they have permission to publish the catalogue and the owner-supplied Adhan recordings. No separate permission request was sent.

## 1.4.8 adhkar and discoverability

- Verified in Google Chrome that morning, evening and personal adhkar are separate, counters reset and persist when switching sections, and personal entries can be added and removed. Arabic-only display omits both English translation and English source notes, and enabling English shows them with left-to-right text and collapsible notes. Reviewed night, dawn and narrow layouts.
- The full Google Chrome regression suite, nine prayer tests and five catalogue tests passed. The ZIP passed integrity verification, contains the four manifest locales and excludes the public site, credentials and raw SQL.
- Tested the unpublished bilingual site's responsive layout, language and privacy links, metadata, sitemap and opt-in store CTA against local fixtures. English and Arabic store descriptions, screenshots and a promotional tile are prepared; public indexing and Web Store approval have not been verified.

## 1.4.7 countdown and installed-profile fixes

- Verified Chrome's toolbar badge keeps hours and minutes (for example `2h19`). The hover title provides the full localized duration. Reading progress in Arabic uses words between the numbers instead of a slash.
- Reproduced the reading-mark error on the installed profile: new page files were on disk, but Chrome was still running the older 1.4.5 background. Confirmed 1.4.7 in Chrome's extension manager and verified marking/unmarking from the installed New Tab without keeping the test mark.
- Verified a bare hostname can be saved without a label; the default scheme is HTTPS and the hostname becomes its label. Verified rejection of unsupported schemes, and removed the temporary example link after testing in the installed profile.
- The full Google Chrome suite, nine prayer tests, and five catalogue tests passed; the ZIP passed integrity verification.

## 1.4.6 reading goal and Hijri events

- Verified explicit per-day reading marks, undo, duplicate prevention, no increment on browsing, and saving a daily target. Existing target, favorites and old history are retained; automatic browsing is not counted as confirmed reading.
- Verified paired Hijri/Gregorian dates, localized Hijri month groups, a separate 30-day voluntary-fasting list, and fixed category/close controls when scrolling. Checked the Arabic panel in the installed Chrome profile.
- Website shortcuts are now labeled “My website links” and explain where saved links appear. The full Chrome suite, eight prayer tests and five catalogue tests passed. The rebuilt ZIP passed integrity verification.

## 1.4.5 reading language defaults

- Arabic defaults to the original Arabic text only. English retains both texts by default. Explicit display choices are stored separately for each interface language; unambiguous legacy single-language choices remain usable.
- The full Google Chrome suite passed, including the Arabic default, live preview, optional translation, independent English customization, and persistence across new tabs. Reloaded the installed extension without changing its ID and verified the Arabic-only default in the user's Chrome profile.

## 1.4.4 translucent dashboard

- Reviewed all four glass surfaces in Chrome: the reading card, prayer times, quick access, and the clock/date/location strip. Checked dawn, night, desktop and narrow layouts and the forced-colors fallback.
- Sampled text and the composited background across the four surfaces in the 1280 x 800 listing views. Minimum ratios across sampled text regions were 8.24:1 in dawn and 7.94:1 at night.
- The full Google Chrome suite and 12 prayer/catalogue unit tests passed. Reloaded the existing unpacked installation without changing its ID or profile settings, and verified version 1.4.4 and the new glass dashboard in a New Tab.

## 1.4.3 translucent reading card

- Checked the layered blur, reflected rim and text readability in dawn and night themes, in English and Arabic. The reading card falls back to an opaque surface when Chrome reports reduced transparency or forced colors.
- The complete Google Chrome end-to-end suite passed on the unpacked release, along with seven prayer tests and five catalogue tests. The Chrome ZIP passed integrity verification and matches the installed assets.
- Updated the existing unpacked installation in the user's Chrome profile without changing its ID. Verified version 1.4.3, the Arabic New Tab, toolbar prayer planner and settings panel on that profile. Location permission flows used emulated coordinates in the disposable test profile.

## 1.4.2 icon refresh

- The book-and-sprout mark is bundled as SVG and PNG. Chrome's 16, 24, 32, 48, and 128 px assets were generated from the same design, with a simplified mark for smaller sizes and transparent padding in the 128 px listing icon.
- The Chrome suite checks the icon paths and sizes offline, loads the actual New Tab and toolbar popup, and verifies that a transient notification in the previous language clears after a language change.
- Actual 1280 x 800 English and Arabic listing captures are in `output/playwright/store`. See `CHROME_WEB_STORE_UPLOAD_INSTRUCTIONS.md` for the current ZIP and the submission prerequisites below.

## 1.4.1 baseline

## Verified

- Built the versioned ZIP and unpacked directory from the same staging tree. The archive passed its ZIP integrity test.
- Google Chrome end-to-end tests passed against the actual unpacked build in a disposable profile, including offline new-tab rotation, the default single-screen desktop layout at 1512 x 771, mobile-width scrolling, inline expansion, Arabic RTL, the bundled Arabic font, and live text-size preview.
- Verified collection and section selection, persistence across tabs, scoped search, Arabic-Indic reference search, Arabic and English text search, favorites, reminders, and toolbar controls. Opening search results from another book does not change the reading source.
- Tested Chrome's real geolocation API with browser-emulated positions and permission grant/denial. Verified Dubai and Makkah city matching, manual Cairo to current location, regional method changes, and preservation of a manual method. No physical-location accuracy claim is made; the displayed place is an offline nearest-city estimate.
- Verified Fajr and regular Adhan alarms, default recordings, stop and temporary mute, custom audio, service worker restart, and migration. Seven prayer and five catalogue unit tests passed.

## Before public submission

- Confirm written authorization to redistribute the bundled full Sunnah.com catalogue and translations. The API access emails do not establish public redistribution rights. See [Sunnah.com reproduction terms](https://sunnah.com/about).
- Confirm public redistribution rights for the two owner-supplied Kurd Adhan recordings, or replace them with authorized recordings before publishing.
- Update the listing copy for the current release; provide the privacy policy URL and disclose on-device location handling in the Developer Dashboard. See the [Chrome Web Store user data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq).
- This build is for local acceptance until those publication requirements are confirmed. It has not been uploaded to the Chrome Web Store.
