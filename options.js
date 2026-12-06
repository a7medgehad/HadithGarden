const el = id => document.getElementById(id);
const form = el('settingsForm');
const inputs = form.elements;
const mode = new URLSearchParams(location.search);
const dialog = el('onboarding');
const media = matchMedia('(prefers-color-scheme: dark)');
let prefs = {};
let prayer;
let extras;
let locationData = {};
let country = '';
let cityRows = [];
let cityRequest = 0;
let previewBusy = false;
let auto = false;
let locationRequest = 0;
const textEdits = new Map();
const embedded = mode.has('panel') && parent !== window;
new ResizeObserver(([entry]) => {
    document.documentElement.style.setProperty('--settings-header-height', `${entry.target.offsetHeight}px`);
}).observe(document.querySelector('.settings-header'));
let toast;

function status(key) {
    el('status').hidden = false;
    el('status').textContent = t(key);
    clearTimeout(toast);
    toast = setTimeout(() => { el('status').hidden = true; }, 4500);
}

function renderTheme() {
    document.documentElement.dataset.theme = inputs.theme.value === 'dark' ||
        inputs.theme.value === 'auto' && media.matches ? 'dark' : 'light';
}

function renderTextPreview() {
    const scale = readingScale(inputs.fontSize.value);
    const formatted = new Intl.NumberFormat(displayLocale(lang), { style: 'percent' }).format(scale);
    const preview = el('previewTitle').parentElement;
    preview.style.setProperty('--reading-size', scale);
    el('fontSizeValue').value = formatted;
    inputs.fontSize.setAttribute('aria-valuetext', formatted);
    el('previewArabic').hidden = !inputs.showArabic.checked;
    el('previewEnglish').hidden = !inputs.showEnglish.checked;
    el('previewEmpty').hidden = inputs.showArabic.checked || inputs.showEnglish.checked;
}

function loadTextChoices() {
    const choice = textEdits.get(lang) || hadithTextPreferences(prefs, lang);
    inputs.showArabic.checked = choice.showArabic;
    inputs.showEnglish.checked = choice.showEnglish;
    renderTextPreview();
}

function updateTextChoice() {
    textEdits.set(lang, { showArabic: inputs.showArabic.checked, showEnglish: inputs.showEnglish.checked });
    renderTextPreview();
}

function locationLabel() {
    const request = ++locationRequest;
    const current = { ...prayer, locationData };
    const name = prayer.configured ? prayerLocation(current, lang) : t('chooseLocation');
    el('locationName').textContent = name;
    el('locationMode').hidden = !prayer.configured;
    el('locationMode').textContent = t(prayer.locationMode === 'auto' ? (locationData.city ? 'gpsNear' : 'gpsCoordinates') : 'manualPlace');
    el('country').value = locationData.code ? new Intl.DisplayNames([lang], { type: 'region' }).of(locationData.code) : locationData.country || '';
    el('city').value = (lang === 'ar' && locationData.cityArabic) || locationData.city || '';
    if (prayer.configured) resolvePrayerLocation(current, lang).then(place => {
        if (request === locationRequest) {
            el('locationName').textContent = place;
            if (lang === 'ar' && el('city').value === locationData.city && document.activeElement !== el('city')) {
                el('city').value = place.split('\u060c ')[0];
            }
        }
    });
}

function updateMethod() {
    const method = inputs.calculationMethod.value;
    prayer = prayerSettings({ ...prayer, locationData, calculationMode: method === 'auto' ? 'auto' : 'manual', calculationMethod: method });
    el('effectiveMethod').hidden = prayer.calculationMode !== 'auto';
    el('effectiveMethod').textContent = `${t('selectedMethod')}: ${t(prayer.calculationMethod)}`;
}

function selectCity(row, code) {
    if (auto) return;
    const region = new Intl.DisplayNames([lang], { type: 'region' }).of(code) || code;
    prayer = prayerSettings({ ...prayer, latitude: row[3], longitude: row[4], timeZone: row[5],
        locationName: `${row[1]}, ${region}`, locationMode: 'manual' });
    locationData = { country: region, city: row[1], cityArabic: arabicCityName(row), code, id: row[0] };
    el('locationStatus').textContent = '';
    locationLabel(); updateMethod();
}

function makeCombobox(input, list, suggestions, select) {
    let active = -1;
    let rows = [];
    let sequence = 0;
    let timer;
    function close() {
        sequence++;
        clearTimeout(timer);
        list.hidden = true;
        rows = [];
        active = -1;
        input.setAttribute('aria-expanded', 'false');
        input.removeAttribute('aria-activedescendant');
    }
    function highlight() {
        [...list.children].forEach((node, i) => node.setAttribute('aria-selected', String(i === active)));
        const node = list.children[active];
        if (node) {
            input.setAttribute('aria-activedescendant', node.id);
            node.scrollIntoView({ block: 'nearest' });
        }
    }
    function choose(index) {
        if (!rows[index]) return;
        const row = rows[index];
        close();
        select(row.value);
    }
    async function render() {
        const current = ++sequence;
        try {
            const result = await suggestions(searchText(input.value.trim()));
            if (current !== sequence || document.activeElement !== input) return;
            rows = result;
            active = -1;
            input.removeAttribute('aria-activedescendant');
            list.replaceChildren(...rows.map((row, i) => {
                const li = document.createElement('li');
                li.id = `${list.id}-${i}`;
                li.setAttribute('role', 'option');
                li.setAttribute('aria-selected', 'false');
                li.textContent = row.label;
                li.addEventListener('pointerdown', event => event.preventDefault());
                li.addEventListener('click', () => choose(i));
                return li;
            }));
            if (!rows.length) {
                const empty = document.createElement('li');
                empty.setAttribute('role', 'presentation');
                empty.textContent = t('noResults');
                list.append(empty);
            }
            list.hidden = false;
            input.setAttribute('aria-expanded', 'true');
        } catch { status('error'); }
    }
    input.addEventListener('input', () => { close(); timer = setTimeout(render, 140); });
    input.addEventListener('focus', render);
    input.addEventListener('blur', close);
    input.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !list.hidden) { event.preventDefault(); event.stopPropagation(); close(); }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!rows.length) { render(); return; }
            active = active < 0 ? (event.key === 'ArrowDown' ? 0 : rows.length - 1)
                : (active + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
            highlight();
        }
        if (event.key === 'Enter' && !list.hidden) {
            event.preventDefault();
            choose(Math.max(0, active));
        }
    });
}

async function loadCities(code) {
    const current = ++cityRequest;
    country = code;
    el('city').disabled = true;
    cityRows = [];
    try {
        const rows = await localJson(`data/locations/${code}.json.gz`);
        if (current !== cityRequest) return false;
        cityRows = rows;
        el('city').disabled = auto;
        return true;
    } catch { if (current === cityRequest) status('error'); return false; }
}

function updateRules() {
    const target = el('prayerRules');
    target.replaceChildren();
    for (const name of TIMELINE) {
        const row = document.createElement('div');
        row.className = 'rule';
        row.dataset.prayer = name;
        const heading = document.createElement('h3');
        heading.textContent = t(name);
        row.append(heading);
        function label(key, input) {
            const node = document.createElement('label');
            const caption = document.createElement('span'); caption.textContent = t(key);
            input.setAttribute('aria-label', t(name) + ' · ' + t(key));
            node.append(caption, input);
            row.append(node);
        }
        function input(type, value, changed) {
            const element = document.createElement('input');
            element.type = type;
            if (type === 'checkbox') element.checked = value;
            else element.value = value;
            element.addEventListener('change', () => changed(type === 'checkbox' ? element.checked : Number(element.value)));
            return element;
        }
        const offset = input('number', prayer.adjustments[name], value => { prayer.adjustments[name] = value; });
        offset.min = -60; offset.max = 60; offset.required = true;
        if (name === 'sunrise') {
            label('offset', offset);
        } else {
            label('notify', input('checkbox', prayer.notifications[name], value => { prayer.notifications[name] = value; }));
            label('adhan', input('checkbox', prayer.audioByPrayer[name], value => { prayer.audioByPrayer[name] = value; }));
            label('offset', offset);
            const voices = document.createElement('select');
            const fallback = name === 'fajr' ? 'fajr' : 'default';
            voices.add(new Option(t(name === 'fajr' ? 'fajrVoice' : 'defaultVoice'), fallback));
            if (name !== 'fajr') voices.add(new Option(t('commonsVoice'), 'commons'));
            for (const voice of prayer.customVoices || []) {
                if (voice.fajr === (name === 'fajr')) voices.add(new Option(voice.name, voice.id));
            }
            voices.add(new Option(t('random'), 'random'));
            voices.value = prayer.voices?.[name] || fallback;
            if (voices.selectedIndex === -1) voices.value = fallback;
            voices.addEventListener('change', () => { prayer.voices = { ...prayer.voices, [name]: voices.value }; });
            label('recording', voices);
            const volume = input('number', Math.round(100 * (prayer.prayerVolume?.[name] ?? prayer.volume)), value => {
                prayer.prayerVolume = { ...prayer.prayerVolume, [name]: value / 100 };
            });
            volume.min = 0; volume.max = 100; volume.required = true;
            label('volume', volume);
            const preview = document.createElement('button');
            preview.type = 'button'; preview.textContent = t('preview');
            preview.addEventListener('click', async () => {
                if (previewBusy || !form.reportValidity()) return;
                previewBusy = true;
                preview.disabled = true;
                try {
                    const result = await chrome.runtime.sendMessage({ action: 'testAdhan', prayer: name, prefs: prayer });
                    if (!result?.ok) status('error');
                } catch { status('error'); }
                finally { preview.disabled = false; previewBusy = false; }
            });
            row.append(preview);
        }
        target.append(row);
    }
}

async function rememberOnboarding() {
    await chrome.storage.local.set({ gpsOnboardingSeen: true });
    if (dialog.open) dialog.close();
}

async function detect() {
    if (auto) return;
    auto = true;
    el('allowGPS').disabled = true; el('gpsButton').disabled = true; el('manualLocation').disabled = true;
    el('country').disabled = true; el('city').disabled = true;
    el('saveSettingsBtn').disabled = true;
    el('locationStatus').textContent = t('gpsLocating');
    let failed = false;
    try {
        const position = await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject,
            { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }));
        const { latitude, longitude, accuracy } = position.coords;
        if (accuracy > 50000) throw new Error('Location is too imprecise');
        const timeZone = tzlookup(latitude, longitude);
        const locationName = `${latitude.toFixed(3)}, ${longitude.toFixed(3)}`;
        locationData = await locatePlace(latitude, longitude, timeZone);
        prayer = prayerSettings({ ...prayer, latitude, longitude, locationName, locationData, timeZone, locationMode: 'auto' });
        if (locationData.code) await loadCities(locationData.code);
        else { ++cityRequest; country = ''; cityRows = []; }
        el('locationStatus').textContent = '';
        locationLabel(); updateMethod();
    } catch {
        failed = true;
        el('locationStatus').textContent = t('gpsFailed');
    } finally {
        await rememberOnboarding().catch(() => status('error'));
        auto = false;
        el('allowGPS').disabled = false; el('gpsButton').disabled = false; el('manualLocation').disabled = false;
        el('country').disabled = false; el('city').disabled = !cityRows.length;
        el('saveSettingsBtn').disabled = false;
        if (failed) el('country').focus();
    }
}

async function save(event) {
    event.preventDefault();
    if (auto) return;
    if ((!inputs.showArabic.checked && !inputs.showEnglish.checked) ||
        [...textEdits.values()].some(choice => !choice.showArabic && !choice.showEnglish)) return status('textRequired');
    el('saveSettingsBtn').disabled = true;
    el('closeSettingsBtn').disabled = true;
    try {
        const stored = (await chrome.storage.local.get(['settings','prayerSettings','extras']));
        const existing = stored.settings || {};
        const hadithTextByLanguage = { ...readingLanguageOverrides(existing) };
        for (const [language, choice] of textEdits) {
            if (choice.showArabic || choice.showEnglish) hadithTextByLanguage[language] = choice;
        }
        const settings = { ...existing, language: inputs.language.value, theme: inputs.theme.value,
            hadithTextByLanguage, fontSize: Number(inputs.fontSize.value) };
        const currentMute = stored.prayerSettings?.muteUntil ?? prayer.muteUntil;
        const prayerSettingsData = { ...prayer, muteUntil: currentMute, globalMute: inputs.globalMute.checked,
            enabled: inputs.enabled.checked, playAzan: inputs.playAzan.checked, badge: inputs.badge.checked,
            is24h: inputs.is24h.checked, hijriOffset: Number(inputs.hijriOffset.value),
            asrMethod: inputs.asrMethod.value,
            highLatitudeRule: inputs.highLatitudeRule.value, locationData };
        await chrome.storage.local.set({ settings, prayerSettings: prayerSettingsData, gpsOnboardingSeen: true,
            extras: { ...stored.extras, morning: inputs.morning.value, evening: inputs.evening.value, fasting: inputs.fasting.checked } });
        const response = await chrome.runtime.sendMessage({ action: 'reschedule' });
        if (!response?.ok) throw new Error('Schedule unavailable');
        returnHome('saved');
    } catch (error) {
        console.error(error.message);
        status('error');
    } finally { el('saveSettingsBtn').disabled = false; el('closeSettingsBtn').disabled = false; }
}

function returnHome(action) {
    if (embedded) parent.postMessage({ type: `garden:${action}` }, location.origin);
    else location.replace(chrome.runtime.getURL('newtab.html'));
}

form.addEventListener('submit', save);
el('closeSettingsBtn').addEventListener('click', () => returnHome('closed'));
document.addEventListener('keydown', event => {
    if (embedded && event.key === 'Escape' && !dialog.open && !el('closeSettingsBtn').disabled) returnHome('closed');
});
inputs.theme.addEventListener('change', renderTheme);
media.addEventListener('change', renderTheme);
inputs.fontSize.addEventListener('input', renderTextPreview);
inputs.showArabic.addEventListener('change', updateTextChoice);
inputs.showEnglish.addEventListener('change', updateTextChoice);
inputs.language.addEventListener('change', () => { setLanguage(inputs.language.value); loadTextChoices(); locationLabel(); updateMethod(); updateRules(); });
inputs.calculationMethod.addEventListener('change', updateMethod);
el('gpsButton').addEventListener('click', detect);
el('allowGPS').addEventListener('click', detect);
el('manualLocation').addEventListener('click', async () => { await rememberOnboarding(); el('country').focus(); });
dialog.addEventListener('cancel', () => { rememberOnboarding().catch(() => status('error')); });
el('stopPreview').addEventListener('click', () => chrome.runtime.sendMessage({ action: 'stopAdhan' }).catch(() => status('error')));
el('upload').addEventListener('change', async event => {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 20 * 1024 * 1024 || !file.size || !/\.(mp3|wav|ogg|m4a)$/i.test(file.name)) {
        event.target.value = ''; status('error'); return;
    }
    try {
        const id = crypto.randomUUID();
        await audioFile(id, file);
        prayer.customVoices = [...(prayer.customVoices || []), { id, name: file.name, fajr: el('uploadFajr').checked }];
        updateRules();
    } catch { status('error'); }
});
(async () => {
    document.body.classList.toggle('embed', embedded);
    el('releaseVersion').textContent = `v${chrome.runtime.getManifest().version}`;
    ({ settings: prefs = {}, prayerSettings: prayer, extras = {} } = await chrome.storage.local.get(['settings','prayerSettings','extras']));
    prayer = prayerSettings(prayer);
    locationData = prayer.locationData || {};
    inputs.language.value = langs.includes(prefs.language) ? prefs.language : 'en';
    inputs.theme.value = ['light','dark'].includes(prefs.theme) ? prefs.theme : 'auto';
    inputs.fontSize.value = prefs.fontSize || 16;
    for (const key of ['enabled','playAzan','badge','globalMute','is24h']) inputs[key].checked = Boolean(prayer[key]);
    for (const [id, name] of Object.entries(METHODS)) {
        const option = new Option(name, id);
        option.dataset.i18n = id;
        inputs.calculationMethod.add(option);
    }
    for (const key of ['asrMethod','highLatitudeRule','hijriOffset']) inputs[key].value = prayer[key];
    inputs.calculationMethod.value = prayer.calculationMode === 'auto' ? 'auto' : prayer.calculationMethod;
    inputs.morning.value = extras.morning || ''; inputs.evening.value = extras.evening || '';
    inputs.fasting.checked = Boolean(extras.fasting);
    setLanguage(inputs.language.value);
    renderTheme(); loadTextChoices(); locationLabel(); updateMethod(); updateRules();
    const countries = await localJson('data/locations/countries.json');
    makeCombobox(el('country'), el('countryChoices'), async q => {
        const names = new Intl.DisplayNames([lang], { type: 'region' });
        const english = new Intl.DisplayNames(['en'], { type: 'region' });
        return countries.map(code => ({ value: code, label: names.of(code) || code, aliases: [code, english.of(code)] }))
            .filter(item => searchText(item.label).includes(q) || item.aliases.some(a => a && searchText(a).includes(q)))
            .sort((a,b) => a.label.localeCompare(b.label, lang)).slice(0, 50);
    }, async code => {
        el('country').value = new Intl.DisplayNames([lang], { type: 'region' }).of(code);
        el('city').value = '';
        if (await loadCities(code)) el('city').focus();
    });
    makeCombobox(el('city'), el('cityChoices'), async q => cityRows
        .filter(row => [row[1], row[2], ...row[6]].some(value => searchText(value).includes(q)))
        .slice(0, 50).map(row => ({ value: row, label: ((lang === 'ar' && arabicCityName(row)) || row[1]) + (row[2] && row[2] !== row[1] ? ' · ' + row[2] : '') })),
    row => selectCity(row, country));
    if (locationData.code) loadCities(locationData.code);
    const onboarding = await chrome.storage.local.get('gpsOnboardingSeen');
    if (!onboarding.gpsOnboardingSeen && !prayer.configured) dialog.showModal();
    else if (mode.has('location')) el('locationSettings').scrollIntoView();
})().catch(error => { console.error(error); status('error'); });
