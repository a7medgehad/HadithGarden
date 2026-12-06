const DEFAULT_COLLECTION = 'riyadussalihin';
const langs = ['en', 'ar', 'fr', 'tr'];

function resolveLanguage(saved, browser = globalThis.chrome?.i18n?.getUILanguage?.()) {
    const base = code => typeof code === 'string' ? code.trim().toLowerCase().split(/[-_]/)[0] : '';
    const preference = base(saved);
    const detected = base(browser);
    return langs.includes(preference) ? preference : langs.includes(detected) ? detected : 'en';
}

async function localJson(path) {
    const response = await fetch(chrome.runtime.getURL(path));
    if (!response.ok) throw new Error(`Unable to load ${path} (HTTP ${response.status})`);
    if (!path.endsWith('.gz')) return response.json();
    return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json();
}

let catalogTask;
const collectionTasks = new Map();
function getCatalog() {
    catalogTask ||= localJson('data/catalog/index.json').catch(error => {
        catalogTask = null;
        throw error;
    });
    return catalogTask;
}

async function getCollection(collection) {
    const catalog = await getCatalog();
    if (!catalog.collections.some(item => item.id === collection)) throw new Error('Unknown collection');
    if (!collectionTasks.has(collection)) {
        const task = localJson(`data/catalog/${collection}.json.gz`).catch(error => {
            collectionTasks.delete(collection);
            throw error;
        });
        collectionTasks.set(collection, task);
    }
    return collectionTasks.get(collection);
}

function localDay(date = new Date()) {
    const p = calendarParts(date);
    return [p.year, String(p.month).padStart(2, '0'), String(p.day).padStart(2, '0')].join('-');
}

function displayLocale(locale) {
    return locale === 'ar' ? 'ar-u-nu-arab' : locale;
}

function readingScale(size) {
    return (Number(size) || 16) / 16;
}

function readingLanguageOverrides(settings) {
    if (settings.hadithTextByLanguage) return settings.hadithTextByLanguage;
    // Older saves always wrote both flags, so only a non-default choice is unambiguous.
    const language = settings.language || 'en';
    if (settings.showArabic === false && settings.showEnglish !== false) {
        return { [language]: { showArabic: false, showEnglish: true } };
    }
    if (settings.showEnglish === false && settings.showArabic !== false) {
        return { [language]: { showArabic: true, showEnglish: false } };
    }
    return {};
}

function hadithTextPreferences(settings, language) {
    const choice = readingLanguageOverrides(settings)[language];
    if (choice?.showArabic || choice?.showEnglish) return choice;
    return { showArabic: true, showEnglish: language !== 'ar' };
}

function displayDigits(text, locale) {
    return locale !== 'ar' ? String(text) : String(text).replace(/[0-9]/g, digit => '\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669'[digit]);
}

function readingProgressText(read, goal, locale, spaced = false) {
    const separator = locale === 'ar' ? ' \u0645\u0646 ' : spaced ? ' / ' : '/';
    return displayDigits(`${read}${separator}${goal}`, locale);
}

function arabicCityName(row) {
    if (row[0] === '292223') return '\u062f\u0628\u064a';
    if (row[0] === '2643743') return '\u0644\u0646\u062f\u0646';
    return row[6]?.find(alias => /^[\u0621-\u063a\u0641-\u065f\u0670\s-]+$/u.test(alias));
}

let zoneIndexTask;
async function locatePlace(latitude, longitude, timeZone) {
    try {
        zoneIndexTask ||= localJson('data/locations/zone-index.json').catch(error => { zoneIndexTask = null; throw error; });
        const index = await zoneIndexTask;
        const zone = canonicalTimeZone(timeZone);
        const codes = index[zone] || [];
        const groups = await Promise.all(codes.map(async code => [code, await localJson(`data/locations/${code}.json.gz`)]));
        return nearestPlace(groups, latitude, longitude, zone);
    } catch { return {}; }
}

function canonicalTimeZone(zone) {
    return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;
}

function nearestPlace(groups, latitude, longitude, zone) {
    const rad = Math.PI / 180;
    const distanceTo = row => 12742 * Math.asin(Math.min(1, Math.sqrt(Math.sin((row[3] - latitude) * rad / 2) ** 2 +
        Math.cos(latitude * rad) * Math.cos(row[3] * rad) * Math.sin((row[4] - longitude) * rad / 2) ** 2)));
    let best = Infinity;
    let city;
    let country;
    const zoneMatches = new Map();
    for (const [code, rows] of groups) {
        for (const row of rows) {
            if (!zoneMatches.has(row[5])) zoneMatches.set(row[5], canonicalTimeZone(row[5]) === zone);
            if (!zoneMatches.get(row[5])) continue;
            const distance = distanceTo(row);
            // City centres are points, not boundaries. Prefer a substantial city when distances are similar.
            const score = distance - Math.min(12, Math.log10(Math.max(1, row[7])) * 2);
            if (score < best) {
                best = score;
                country = code;
                city = distance <= 35 ? row : undefined;
            }
        }
    }
    if (!city) return groups.length === 1 ? { code: groups[0][0] } : {};
    // A suburb can be closer than its parent city centre. Use the parent name when GeoNames identifies it by region.
    const parent = groups.find(([code]) => code === country)?.[1].find(row =>
        row[1] === city[2] && row[5] === city[5] && row[7] > city[7] * 4 && distanceTo(row) <= 25);
    if (parent) city = parent;
    return { code: country, id: city[0], city: city[1], cityArabic: arabicCityName(city), approximate: true };
}

function prayerLocation(prefs, locale) {
    const place = prefs.locationData;
    if (place?.city && place.code) {
        const region = new Intl.DisplayNames([locale], { type: 'region' }).of(place.code) || place.country;
        return [locale === 'ar' && place.cityArabic || place.city, region].filter(Boolean).join(locale === 'ar' ? '\u060c ' : ', ');
    }
    if (place?.code && prefs.locationName) {
        const region = new Intl.DisplayNames([locale], { type: 'region' }).of(place.code);
        return `${prefs.locationName} · ${region}`;
    }
    return prefs.locationName;
}

async function resolvePrayerLocation(prefs, locale) {
    const place = prefs.locationData;
    if (locale !== 'ar' || !/^[A-Z]{2}$/.test(place?.code) || !place.city || place.cityArabic) return prayerLocation(prefs, locale);
    try {
        const rows = await localJson(`data/locations/${place.code}.json.gz`);
        const row = rows.find(row => place.id ? row[0] === String(place.id) : row[1] === place.city);
        if (row) return prayerLocation({ ...prefs, locationData: { ...place, cityArabic: arabicCityName(row) } }, locale);
    } catch { /* Keep the saved city when localized data is unavailable. */ }
    return prayerLocation(prefs, locale);
}

function sourceUrl(hadith) {
    if (!hadith.number) return `https://sunnah.com/${hadith.collection}`;
    return `https://sunnah.com/${hadith.collection}:${encodeURIComponent(hadith.number.replace(/\s+/g, ''))}`;
}

function searchText(text) {
    return (text || '').normalize('NFKD').replace(/\p{M}|\u0640/gu, '')
        .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, digit => String(digit.charCodeAt(0) & 15))
        .toLowerCase().replace(/\s+/g, ' ').trim();
}

function collectionSections(rows) {
    const sections = new Set(rows.filter(row => row.text.ar || row.text.en).map(row => String(row.book || '')));
    sections.delete('');
    return sections.size > 1 ? [...sections] : [];
}

function safeLink(value) {
    try {
        const url = new URL(value);
        return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
    } catch {
        return '';
    }
}

function websiteInputUrl(value) {
    const input = value.trim();
    if (!input || /\s/.test(input)) return '';
    const explicit = /^https?:\/\//i.test(input);
    if (!explicit && !/^[^:/?#]+\.[^:/?#]+(?::\d+)?(?:[/?#]|$)/.test(input)) return '';
    try {
        const url = new URL(explicit ? input : `https://${input}`);
        return url.username || url.password ? '' : safeLink(url.href);
    } catch { return ''; }
}

function audioStore() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open('Hadith Garden Audio', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('recordings');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function audioFile(id, file) {
    const db = await audioStore();
    try {
        return await new Promise((resolve, reject) => {
            const txn = db.transaction('recordings', file ? 'readwrite' : 'readonly');
            const store = txn.objectStore('recordings');
            const request = file ? store.put(file, id) : store.get(id);
            txn.oncomplete = () => resolve(request.result);
            txn.onerror = () => reject(txn.error);
            txn.onabort = () => reject(txn.error || new Error('Audio save aborted'));
        });
    } finally {
        db.close();
    }
}
