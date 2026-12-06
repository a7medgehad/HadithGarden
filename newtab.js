const el = id => document.getElementById(id);
const panel = el('panel');
const panelContent = el('panelContent');
const themeMedia = matchMedia('(prefers-color-scheme: dark)');
let prefs = {};
let extras = {};
let reader;
let current;
let engine;
let selectedPanel;
let audio;
let textStatusTimer;
let requestedHadith = Promise.resolve();
let haveDisplayed = false;
let tabId;
let lastClock = '';
let locationRequest = 0;
let expandedHadith = false;
let activeAdhkarSection = 'morning';
let adhkarData;
let extrasWrite = Promise.resolve();

function updateReadingPreview() {
    const content = el('readingText');
    const control = el('expandHadith');
    if (expandedHadith) {
        content.classList.remove('preview');
        control.hidden = false;
    } else {
        content.classList.add('preview');
        control.hidden = ['arabicText', 'englishText'].every(id => {
            const text = el(id);
            return text.hidden || text.scrollHeight <= text.clientHeight + 1;
        });
        if (control.hidden) content.classList.remove('preview');
    }
    control.setAttribute('aria-expanded', String(expandedHadith));
    el('expandLabel').textContent = t(expandedHadith ? 'readLess' : 'readMore');
}

function renderReadingSource() {
    const source = reader?.source || { collection: reader?.collection || DEFAULT_COLLECTION, section: '' };
    el('readingSource').textContent = t(source.collection) + (source.section ? ` · ${sectionLabel(source.section)}` : '');
}

function sectionLabel(section) {
    return section === 'introduction' ? t('introduction') : `${t('section')} ${displayDigits(section, lang)}`;
}

async function send(action, details = {}) {
    const result = await chrome.runtime.sendMessage({ action, ...details });
    if (!result?.ok) throw new Error(result?.error || 'Extension message failed');
    return result.value;
}

function button(label, handler) {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = label;
    node.addEventListener('click', handler);
    return node;
}

function field(type, label) {
    const input = document.createElement('input');
    input.type = type;
    input.className = 'field';
    input.setAttribute('aria-label', label);
    input.placeholder = label;
    return input;
}

function feedback(message) {
    clearTimeout(textStatusTimer);
    el('status').textContent = message;
    el('status').hidden = false;
    textStatusTimer = setTimeout(() => { el('status').hidden = true; }, 3500);
}

function on(id, callback) {
    el(id).addEventListener('click', () => Promise.resolve().then(callback).catch(() => feedback(t('error'))));
}

function resetAudio() {
    if (audio) {
        audio.pause();
        audio = null;
    }
    el('play').textContent = t('play');
}

const explanationMap = {
    'riyadussalihin:1': { id: 4560, langs: ['ar', 'en', 'fr', 'tr'] },
    'bukhari:1': { id: 4560, langs: ['ar', 'en', 'fr', 'tr'] }
};

function showHadith(hadith, reset = true) {
    resetAudio();
    current = hadith;
    haveDisplayed = true;
    const ref = [t(hadith.collection), displayDigits(hadith.number || `URN ${hadith.urn}`, lang)].join(' · ');
    el('reference').textContent = ref;
    const { showArabic, showEnglish } = hadithTextPreferences(prefs, lang);
    const ar = showArabic && Boolean(hadith.text.ar);
    const en = showEnglish && Boolean(hadith.text.en);
    el('arabicText').hidden = !ar && (en || !hadith.text.ar);
    el('englishText').hidden = !en && (ar || !hadith.text.en);
    el('arabicText').textContent = hadith.text.ar;
    el('englishText').textContent = hadith.text.en;
    el('grading').textContent = (lang === 'ar' ? hadith.grade.ar : hadith.grade.en) || hadith.grade.ar || hadith.grade.en;
    el('grading').hidden = !el('grading').textContent;
    el('source').href = sourceUrl(hadith);
    el('favorite').checked = reader.favorites.includes(hadith.urn);
    updateReadProgress();
    el('readingError').hidden = true;
    if (reset) expandedHadith = false;
    updateReadingPreview();
    renderReadingSource();
    const explanation = explanationMap[`${hadith.collection}:${hadith.number}`];
    el('explanation').hidden = !explanation;
    if (explanation) {
        const locale = explanation.langs.includes(lang) ? lang : 'en';
        el('explanation').href = `https://hadeethenc.com/${locale}/browse/hadith/${explanation.id}`;
        el('explanation').title = 'HadeethEnc · ' + new Intl.DisplayNames([lang], { type: 'language' }).of(locale);
    }
    el('play').hidden = !hadith.audio?.path;
    el('loopLabel').hidden = el('play').hidden;
    document.getElementById('reader').dataset.urn = hadith.urn;
}

function advance(details = {}, useDisplayedHadith = false) {
    const run = async () => {
        try {
            const { action = 'next', ...request } = details;
            if (useDisplayedHadith) request.from = current?.urn;
            ({ reader, hadith: current } = await send(action, request));
            showHadith(current);
        } catch (error) {
            console.error('Hadith unavailable:', error.message);
            el('readingErrorText').textContent = t('error');
            el('readingError').hidden = false;
            return false;
        }
        return true;
    };
    requestedHadith = requestedHadith.then(run, run);
    return requestedHadith;
}

function updateTheme() {
    const dark = prefs.theme === 'dark' || (prefs.theme !== 'light' && themeMedia.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.style.setProperty('--reading-size', readingScale(prefs.fontSize));
}

function renderTimeline() {
    el('timeline').replaceChildren(...TIMELINE.map(name => {
        const node = document.createElement('div');
        node.className = 'prayer-time';
        node.dataset.prayer = name;
        const label = document.createElement('span');
        label.textContent = t(name);
        const time = document.createElement('time');
        time.dir = 'auto';
        node.append(label, time);
        return node;
    }));
}

function renderClock() {
    if (!engine) return;
    const now = new Date();
    const { configured, timeZone, enabled, hijriOffset } = engine.settings;
    const zone = timeZone || undefined;
    const minute = String(Math.floor(+now / 60000)) + lang + zone + engine.settings.is24h + hijriOffset;
    if (minute !== lastClock) {
        lastClock = minute;
        if (el('goalBadge').dataset.day !== localDay(now)) updateReadProgress();
        el('clock').textContent = engine.formatTime(now, lang);
        el('date').textContent = new Intl.DateTimeFormat(displayLocale(lang), { dateStyle: 'medium', timeZone: zone }).format(now);
        el('hijri').textContent = new Intl.DateTimeFormat(displayLocale(lang), { calendar: 'islamic-umalqura',
            day: 'numeric', month: 'long', year: 'numeric', timeZone: zone })
            .format(new Date(+now + hijriOffset * 86400000));
    }
    el('prayer').hidden = !enabled;
    el('chooseLocation').hidden = configured;
    el('timeline').hidden = !configured;
    el('adhanTools').hidden = !configured;
    document.querySelector('.next-prayer').hidden = !configured;
    if (!configured) return;
    const next = engine.getNextPrayer(now);
    el('nextPrayer').textContent = next ? t(next.name) : '—';
    const seconds = Math.max(0, Math.ceil((next?.time - now) / 1000)) || 0;
    el('countdown').textContent = next ? displayDigits([Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map(n => String(n).padStart(2, '0')).join(':'), lang) : '—';
    const times = engine.getRawTimes(now);
    for (const tile of el('timeline').children) {
        const name = tile.dataset.prayer;
        tile.querySelector('time').textContent = engine.formatTime(times[name], lang);
        tile.setAttribute('aria-current', String(name === next?.name));
    }
    const muted = engine.settings.globalMute || engine.settings.muteUntil > +now;
    el('mute').textContent = t(muted ? 'unmute' : 'mute');
    el('mute').setAttribute('aria-pressed', String(muted));
}

function listRow(title, detail, callback) {
    const node = button(title, callback);
    if (detail) {
        const secondary = document.createElement('small');
        secondary.textContent = detail;
        node.append(document.createElement('br'), secondary);
    }
    return node;
}

function showPanel(name) {
    selectedPanel = name;
    const settings = name === 'settings';
    panel.classList.toggle('settings-drawer', settings);
    panel.classList.toggle('events-drawer', name === 'events');
    panel.classList.toggle('adhkar-drawer', name === 'adhkar');
    el('panelHeader').hidden = settings;
    if (settings) {
        panel.setAttribute('aria-label', t(name));
        panel.removeAttribute('aria-labelledby');
    } else {
        panel.removeAttribute('aria-label');
        panel.setAttribute('aria-labelledby', 'panelTitle');
    }
    el('panelTitle').textContent = t(name);
    panelContent.replaceChildren();
    if (!panel.open) panel.showModal();
    return panelContent;
}

async function selectHadith(hadith) {
    panel.close();
    await advance({ collection: hadith.collection, urn: hadith.urn });
}

async function collections() {
    const content = showPanel('collections');
    const [catalog, state] = await Promise.all([getCatalog(), send('readerState')]);
    if (selectedPanel !== 'collections') return;
    const source = state.source || { collection: state.collection, section: '' };
    const book = document.createElement('select');
    const section = document.createElement('select');
    const labeled = (key, select) => {
        const group = document.createElement('div');
        const title = document.createElement('label');
        select.id = `reading-${key}`;
        title.htmlFor = select.id;
        title.textContent = t(key);
        select.className = 'field';
        group.className = 'stack'; group.append(title, select);
        return group;
    };
    const sectionControl = labeled('section', section);
    for (const entry of catalog.collections) book.add(new Option(t(entry.id), entry.id));
    book.value = source.collection;
    const info = document.createElement('p');
    info.className = 'drawer-hint'; info.textContent = t('readingChoiceHint');
    const apply = button(t('applyBook'), async () => {
        apply.disabled = true;
        if (await advance({ action: 'setReadingSource', collection: book.value, section: section.value })) {
            if (selectedPanel === 'collections') panel.close();
        } else {
            info.textContent = t('error'); apply.disabled = false;
        }
    });
    apply.className = 'primary';
    let pending = 0;
    async function updateSections(initial = '') {
        const request = ++pending;
        apply.disabled = true;
        section.disabled = true;
        const rows = await getCollection(book.value);
        if (request !== pending || selectedPanel !== 'collections') return;
        const sections = collectionSections(rows);
        section.replaceChildren(new Option(t('allSections'), ''), ...sections.map(value => new Option(sectionLabel(value), value)));
        section.value = sections.includes(initial) ? initial : '';
        sectionControl.hidden = !sections.length;
        section.disabled = false;
        apply.disabled = false;
    }
    book.addEventListener('change', () => updateSections().catch(() => feedback(t('error'))));
    content.append(info, labeled('collection', book), sectionControl, apply);
    await updateSections(source.section);
}

async function search() {
    const content = showPanel('search');
    const catalog = await getCatalog();
    if (selectedPanel !== 'search') return;
    const choice = document.createElement('select');
    choice.className = 'field';
    choice.setAttribute('aria-label', t('collection'));
    for (const entry of catalog.collections) choice.add(new Option(t(entry.id), entry.id));
    choice.value = reader?.source?.collection || reader?.collection || DEFAULT_COLLECTION;
    const input = field('search', t('search'));
    const results = document.createElement('div');
    results.className = 'stack';
    let run = 0;
    let timer;
    async function find() {
        const token = ++run;
        const query = searchText(input.value.trim());
        if (!query) { results.replaceChildren(); return; }
        results.textContent = t('loading');
        try {
            const rows = await getCollection(choice.value);
            if (token !== run || selectedPanel !== 'search') return;
            const reference = /^\d+\s*[a-z]?$/i.test(query);
            const referenceKey = query.replace(/\s/g, '');
            const matching = rows.filter(h => h.text.ar || h.text.en).filter(h => reference
                ? searchText(h.number).replace(/\s/g, '') === referenceKey
                : [h.text.ar, h.text.en, h.chapter?.ar, h.chapter?.en].some(text => searchText(text).includes(query))).slice(0, 35);
            results.replaceChildren(...matching.map(h => listRow(
                (lang === 'ar' ? h.text.ar || h.text.en : h.text.en || h.text.ar).slice(0, 154), displayDigits(h.number, lang), () => selectHadith(h))));
            if (!matching.length) results.textContent = t('noResults');
        } catch { results.textContent = t('error'); }
    }
    input.addEventListener('input', () => { clearTimeout(timer); ++run; timer = setTimeout(find, 160); });
    choice.addEventListener('change', find);
    content.append(choice, input, results);
    input.focus();
}

async function favorites() {
    const content = showPanel('favorites');
    const actions = document.createElement('div');
    actions.className = 'row';
    const file = field('file', t('import'));
    file.hidden = true;
    file.accept = '.json,application/json';
    file.addEventListener('change', async () => {
        try {
            if (!file.files[0] || file.files[0].size > 5 * 1024 * 1024) throw new Error('Invalid file');
            const parsed = JSON.parse(await file.files[0].text());
            if (!Array.isArray(parsed.favorites)) throw new Error('Invalid favorites');
            reader = await send('importFavorites', { favorites: parsed.favorites });
            if (current) el('favorite').checked = reader.favorites.includes(current.urn);
            favorites();
        } catch { feedback(t('error')); }
    });
    actions.append(button(t('import'), () => file.click()), button(t('export'), () => {
        const blob = new Blob([JSON.stringify({ version: chrome.runtime.getManifest().version,
            favorites: reader.favorites }, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url; link.download = 'hadith-garden-favorites.json'; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }), file);
    const rows = document.createElement('div');
    rows.className = 'stack';
    rows.textContent = t('loading');
    content.append(actions, rows);
    const selected = new Set((reader = await send('readerState')).favorites);
    if (selected.size) {
        const { collections } = await getCatalog();
        const found = [];
        for (const entry of collections) {
            if (selectedPanel !== 'favorites') return;
            for (const hadith of await getCollection(entry.id)) {
                if (selected.has(hadith.urn)) found.push(hadith);
            }
        }
        rows.replaceChildren(...found.map(h => listRow((lang === 'ar' ? h.text.ar : h.text.en || h.text.ar).slice(0, 126),
            `${t(h.collection)} · ${h.number}`, () => selectHadith(h))));
        if (found.length) return;
    }
    rows.textContent = t('noResults');
}

function updateReadProgress() {
    if (!reader) return;
    const day = localDay();
    const read = reader.confirmedReads?.[day] || [];
    const marked = read.includes(current?.urn);
    el('markRead').hidden = !current;
    el('markRead').setAttribute('aria-pressed', String(marked));
    el('markReadLabel').textContent = t(marked ? 'markedRead' : 'markRead');
    const badge = el('goalBadge');
    badge.dataset.day = day;
    badge.textContent = readingProgressText(read.length, reader.dailyGoal, lang);
}

async function toggleRead() {
    if (!current) return;
    const { urn, collection } = current;
    const enabled = !(reader.confirmedReads?.[localDay()] || []).includes(urn);
    const control = el('markRead');
    control.disabled = true;
    try {
        const result = await chrome.runtime.sendMessage({ action: 'markRead', urn, collection, enabled });
        if (!result) { feedback(t('reloadTab')); return; }
        if (!result.ok) throw new Error(result.error || 'Could not mark hadith as read');
        reader = result.value;
        updateReadProgress();
        feedback(t(enabled ? 'readCounted' : 'readUndone'));
    } catch (error) {
        feedback(t(/Extension context invalidated|Receiving end does not exist|message port closed/i.test(error.message) ? 'reloadTab' : 'readSaveError'));
    } finally { control.disabled = false; }
}

async function goal() {
    const content = showPanel('goal');
    reader = await send('readerState');
    if (selectedPanel !== 'goal') return;
    const read = reader.confirmedReads?.[localDay()]?.length || 0;
    const card = document.createElement('section');
    card.className = 'goal-summary';
    const count = document.createElement('strong');
    count.id = 'readingProgress'; count.dir = 'auto';
    count.textContent = readingProgressText(read, reader.dailyGoal, lang, true);
    const progress = document.createElement('progress');
    progress.max = reader.dailyGoal; progress.value = Math.min(read, reader.dailyGoal);
    progress.setAttribute('aria-label', t('readToday'));
    const title = document.createElement('h3');
    title.textContent = t(read >= reader.dailyGoal ? 'goalReached' : 'readToday');
    card.append(title, count, progress);
    const help = document.createElement('p');
    help.className = 'drawer-hint'; help.textContent = t('goalHelp');
    const form = document.createElement('form');
    form.className = 'stack';
    const label = document.createElement('label');
    label.htmlFor = 'dailyTarget'; label.textContent = t('dailyTarget');
    const input = field('number', t('dailyTarget'));
    input.id = 'dailyTarget'; input.min = 1; input.max = 20; input.required = true; input.value = reader.dailyGoal;
    const save = document.createElement('button');
    save.type = 'submit'; save.className = 'primary'; save.textContent = t('saveGoal');
    const confirmation = document.createElement('p');
    confirmation.className = 'drawer-hint'; confirmation.setAttribute('role', 'status');
    form.append(label, input, save, confirmation);
    form.addEventListener('submit', async event => {
        event.preventDefault(); save.disabled = true;
        try {
            reader = await send('dailyGoal', { goal: input.value });
            updateReadProgress();
            const nowRead = reader.confirmedReads?.[localDay()]?.length || 0;
            count.textContent = readingProgressText(nowRead, reader.dailyGoal, lang, true);
            progress.max = reader.dailyGoal; progress.value = Math.min(nowRead, reader.dailyGoal);
            title.textContent = t(nowRead >= reader.dailyGoal ? 'goalReached' : 'readToday');
            confirmation.textContent = t('goalSaved');
        } catch { confirmation.textContent = t('error'); }
        finally { save.disabled = false; }
    });
    content.append(card, help, form);
}

async function readExtras() {
    extras = (await chrome.storage.local.get('extras')).extras || {};
    renderLinks();
}

function updateExtras(patch) {
    const write = extrasWrite.then(async () => {
        const stored = (await chrome.storage.local.get('extras')).extras || {};
        const next = { ...stored, ...(typeof patch === 'function' ? patch(stored) : patch) };
        await chrome.storage.local.set({ extras: next });
        extras = next;
        renderLinks();
        return next;
    });
    extrasWrite = write.catch(() => {});
    return write;
}

function renderLinks() {
    const shortcuts = el('shortcuts');
    shortcuts.replaceChildren(...(extras.links || []).flatMap(item => {
        const href = safeLink(item.url);
        if (!href) return [];
        const node = document.createElement('a');
        node.href = href;
        node.textContent = item.name;
        node.rel = 'noopener noreferrer';
        return [node];
    }));
    shortcuts.hidden = !shortcuts.childElementCount;
}

function links() {
    const content = showPanel('links');
    const hint = document.createElement('p'); hint.className = 'drawer-hint'; hint.textContent = t('linksHelp');
    const list = document.createElement('div'); list.className = 'stack';
    const message = document.createElement('p'); message.className = 'drawer-hint'; message.setAttribute('role', 'status');
    function parse(name, url) {
        const href = websiteInputUrl(url.value);
        if (!href) { message.textContent = t('invalidWebsite'); url.focus(); return null; }
        return { name: (name.value.trim() || new URL(href).hostname).slice(0, 40), url: href };
    }
    async function saveLinks(items) {
        try {
            await updateExtras({ links: items });
            if (selectedPanel === 'links') links();
        } catch { message.textContent = t('linkSaveError'); }
    }
    (extras.links || []).forEach((link, i) => {
        const row = document.createElement('div'); row.className = 'row';
        const name = field('text', t('name')); name.value = link.name;
        const url = field('url', t('url')); url.value = link.url;
        url.dir = 'ltr';
        row.append(name, url, button(t('edit'), async () => {
            const item = parse(name, url);
            if (!item) return;
            const updated = [...extras.links]; updated[i] = item;
            await saveLinks(updated);
        }), button(t('remove'), () => saveLinks(extras.links.filter((_, ix) => i !== ix))));
        list.append(row);
    });
    const name = field('text', t('name'));
    const url = field('url', t('url'));
    url.dir = 'ltr'; url.placeholder = 'sunnah.com';
    const add = button(t('add'), async () => {
        const item = parse(name, url);
        if (!item) return;
        if (extras.links?.length >= 20) { message.textContent = t('linkLimit'); return; }
        add.disabled = true;
        try { await saveLinks([...(extras.links || []), item]); }
        finally { add.disabled = false; }
    });
    content.append(hint, list, name, url, add, message);
}

function events() {
    const content = showPanel('events');
    const hint = document.createElement('small'); hint.textContent = t('estimates');
    const { timeZone, hijriOffset } = engine.settings;
    const days = upcomingEvents(new Date(), timeZone, hijriOffset, 366);
    const locale = displayLocale(lang);
    const gregorian = new Intl.DateTimeFormat(locale, { calendar: 'gregory', dateStyle: 'medium', timeZone: 'UTC' });
    const dateOptions = { calendar: 'islamic-umalqura', timeZone: 'UTC', month: 'long', year: 'numeric' };
    const hijri = new Intl.DateTimeFormat(locale, { ...dateOptions, day: 'numeric' });
    const monthName = new Intl.DateTimeFormat(locale, dateOptions);
    function dateList(events, showNames) {
        const list = document.createElement('ul'); list.className = 'event-list';
        for (const evt of events) {
            const item = document.createElement('li');
            if (showNames) { const title = document.createElement('strong'); title.textContent = t(evt.id); item.append(title); }
            const dates = document.createElement('div'); dates.className = 'event-dates';
            for (const [kind, formatted] of [['hijri', hijri.format(evt.hijriDate)], ['gregorian', gregorian.format(evt.when)]]) {
                const cell = document.createElement('div'); cell.className = `event-${kind}`;
                const label = document.createElement('small'); label.textContent = t(kind === 'hijri' ? 'hijriCalendar' : 'gregorianCalendar');
                const date = document.createElement(kind === 'gregorian' ? 'time' : 'bdi');
                if (kind === 'gregorian') date.dateTime = evt.when.toISOString().slice(0, 10);
                date.textContent = formatted; cell.append(label, date); dates.append(cell);
            }
            item.append(dates); list.append(item);
        }
        return list;
    }
    const occasions = document.createElement('section'); occasions.id = 'eventOccasions';
    const fasting = document.createElement('section'); fasting.id = 'eventFasting';
    const groups = [[occasions, 'upcomingOccasions'], [fasting, 'voluntaryFasting']];
    const controls = document.createElement('div'); controls.className = 'event-filters';
    const scroll = document.createElement('div'); scroll.className = 'event-scroll';
    scroll.tabIndex = 0; scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', t('events'));
    for (const [section, key] of groups) {
        section.className = 'event-group'; section.setAttribute('aria-label', t(key));
        section.hidden = section !== occasions;
        const control = button(t(key), () => {
            for (const [group, groupKey] of groups) {
                group.hidden = group !== section;
                el(`filter-${groupKey}`).setAttribute('aria-pressed', String(group === section));
            }
            scroll.scrollTop = 0;
        });
        control.id = `filter-${key}`; control.setAttribute('aria-controls', section.id);
        control.setAttribute('aria-pressed', String(section === occasions));
        controls.append(control); scroll.append(section);
    }
    const months = new Map();
    for (const evt of days.filter(evt => !evt.fasting)) {
        if (!months.has(evt.hijriMonth)) months.set(evt.hijriMonth, []);
        months.get(evt.hijriMonth).push(evt);
    }
    for (const events of months.values()) {
        const title = document.createElement('h3'); title.textContent = monthName.format(events[0].hijriDate);
        occasions.append(title, dateList(events, true));
    }
    const window = document.createElement('small'); window.textContent = t('fastingWindow');
    fasting.append(window);
    for (const key of ['whiteDays', 'weeklyFast']) {
        const title = document.createElement('h3'); title.textContent = t(key);
        fasting.append(title, dateList(days.filter(evt => evt.id === key && evt.days < 30), false));
    }
    content.append(hint, controls, scroll);
}

async function adhkar(type = 'morning', focusSection = false) {
    activeAdhkarSection = type;
    const content = showPanel('adhkar');
    const tabs = document.createElement('nav');
    tabs.className = 'adhkar-tabs';
    tabs.setAttribute('aria-label', t('adhkar'));
    for (const name of ['morning', 'evening', 'custom']) {
        const tab = button(t(name), () => adhkar(name, true));
        tab.setAttribute('aria-pressed', String(name === type));
        tabs.append(tab);
    }
    const overview = document.createElement('div');
    overview.className = 'adhkar-overview';
    const scroll = document.createElement('div');
    scroll.className = 'adhkar-scroll';
    content.append(tabs, overview, scroll);
    if (focusSection) tabs.querySelector('[aria-pressed="true"]').focus();
    overview.textContent = t('loading');
    let rows;
    try {
        if (type === 'custom') rows = extras.customAdhkar || [];
        else {
            adhkarData ||= localJson('data/adhkar.json').catch(error => { adhkarData = null; throw error; });
            rows = (await adhkarData).filter(row => row.type === 0 || row.type === (type === 'morning' ? 1 : 2));
        }
    } catch {
        overview.textContent = t('error');
        overview.append(button(t('retry'), () => adhkar(type, true)));
        return;
    }
    if (!scroll.isConnected || !panel.open) return;

    const todayCounts = (state = extras) => state.adhkarDay === new Date().toDateString() ? state.adhkarCounts || {} : {};
    const keyFor = row => `${type}:${row.id}`;
    const showEnglish = hadithTextPreferences(prefs, lang).showEnglish;
    const message = document.createElement('p');
    message.className = 'adhkar-message';
    message.setAttribute('role', 'status');
    const completed = document.createElement('bdi');
    completed.setAttribute('role', 'status');
    const overviewLabel = document.createElement('span');
    overviewLabel.textContent = t('adhkarCompleted');
    overview.replaceChildren(overviewLabel, completed);
    const refreshOverview = () => {
        const saved = todayCounts();
        completed.textContent = readingProgressText(rows.filter(row => (saved[keyFor(row)] || 0) >= row.count).length, rows.length, lang, true);
    };
    refreshOverview();
    scroll.append(message);
    const handle = async action => {
        message.textContent = '';
        try { await action(); }
        catch { message.textContent = t('error'); }
    };

    const list = document.createElement('ol');
    list.className = 'adhkar-list';
    list.setAttribute('role', 'list');
    rows.forEach((row, index) => {
        const card = document.createElement('li');
        card.className = 'adhkar-card';
        const heading = document.createElement('div');
        heading.className = 'adhkar-card-meta';
        const ordinal = document.createElement('bdi');
        ordinal.textContent = displayDigits(index + 1, lang);
        const progress = document.createElement('progress');
        progress.max = row.count;
        progress.setAttribute('aria-label', `${t('adhkarRepetitions')} ${ordinal.textContent}`);
        const count = document.createElement('bdi');
        count.className = 'adhkar-count';
        heading.append(ordinal, progress, count);
        const text = document.createElement('p');
        text.className = 'adhkar-text';
        text.dir = type === 'custom' ? 'auto' : 'rtl';
        if (type !== 'custom') text.lang = 'ar';
        text.textContent = row.text;
        card.append(heading, text);
        if (showEnglish && row.translation) {
            const translation = document.createElement('p');
            translation.className = 'adhkar-translation';
            translation.lang = 'en';
            translation.dir = 'ltr';
            translation.textContent = row.translation;
            card.append(translation);
        }
        if (showEnglish && row.source) {
            const details = document.createElement('details');
            details.className = 'adhkar-source';
            const summary = document.createElement('summary');
            summary.textContent = t('adhkarSource');
            const source = document.createElement('p');
            source.lang = 'en';
            source.dir = 'ltr';
            source.textContent = row.source;
            details.append(summary, source);
            card.append(details);
        }
        const controls = document.createElement('div');
        controls.className = 'adhkar-controls';
        const key = keyFor(row);
        const saveCount = reset => handle(async () => {
            await updateExtras(stored => {
                const saved = todayCounts(stored);
                return {
                    adhkarDay: new Date().toDateString(),
                    adhkarCounts: { ...saved, [key]: reset ? 0 : Math.min(row.count, (saved[key] || 0) + 1) }
                };
            });
            refreshCount();
            refreshOverview();
        });
        const counter = button('', () => {
            if (counter.getAttribute('aria-disabled') !== 'true') saveCount(false);
        });
        counter.className = 'adhkar-counter';
        const reset = button(t('reset'), () => saveCount(true));
        const refreshCount = () => {
            const value = todayCounts()[key] || 0;
            const done = value >= row.count;
            progress.value = value;
            count.textContent = readingProgressText(value, row.count, lang, true);
            counter.textContent = t(done ? 'adhkarDone' : 'adhkarCount');
            counter.setAttribute('aria-disabled', String(done));
            reset.disabled = value === 0;
            card.classList.toggle('adhkar-done', done);
        };
        refreshCount();
        controls.append(counter, reset);
        if (type === 'custom') controls.append(button(t('remove'), () => handle(async () => {
            await updateExtras(stored => ({ customAdhkar: (stored.customAdhkar || []).filter(item => item.id !== row.id) }));
            if (scroll.isConnected) adhkar(type, true);
        })));
        card.append(controls);
        list.append(card);
    });
    scroll.append(list);
    if (type !== 'custom') return;

    const form = document.createElement('form');
    form.className = 'adhkar-form';
    const input = field('text', t('adhkarPersonalText')); input.maxLength = 500; input.required = true; input.dir = 'auto';
    const count = field('number', t('adhkarRepetitions')); count.min = 1; count.max = 1000; count.value = 1; count.required = true;
    const countLabel = document.createElement('label');
    countLabel.textContent = t('adhkarRepetitions');
    countLabel.append(count);
    const add = document.createElement('button');
    add.type = 'submit'; add.className = 'primary'; add.textContent = t('add');
    if (rows.length >= 40) {
        add.disabled = true;
        message.textContent = t('adhkarLimit');
    }
    form.append(input, countLabel, add);
    form.addEventListener('submit', event => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text || add.disabled) return;
        add.disabled = true;
        handle(async () => {
            try {
                await updateExtras(stored => ({
                    customAdhkar: [...(stored.customAdhkar || []), { id: crypto.randomUUID(), text, count: Number(count.value) }].slice(0, 40)
                }));
                if (scroll.isConnected) adhkar(type, true);
            } finally { add.disabled = false; }
        });
    });
    scroll.insertBefore(form, list);
    if (!rows.length) message.textContent = t('adhkarEmpty');
}

async function renderPrefs() {
    const stored = await chrome.storage.local.get(['settings','prayerSettings']);
    const oldPrefs = prefs;
    prefs = stored.settings || {};
    const language = resolveLanguage(prefs.language);
    const languageChanged = language !== lang;
    const previousText = hadithTextPreferences(oldPrefs, lang);
    setLanguage(language);
    const nextText = hadithTextPreferences(prefs, lang);
    const appearanceChanged = languageChanged || !engine || oldPrefs.fontSize !== prefs.fontSize ||
        previousText.showArabic !== nextText.showArabic || previousText.showEnglish !== nextText.showEnglish;
    if (languageChanged) {
        clearTimeout(textStatusTimer);
        el('status').hidden = true;
    }
    document.title = t('brand');
    updateTheme();
    engine = new HadeethPrayerEngine(stored.prayerSettings);
    const request = ++locationRequest;
    const settings = engine.settings;
    el('location').textContent = settings.configured ? prayerLocation(settings, lang) : '';
    if (settings.configured) resolvePrayerLocation(settings, lang).then(name => {
        if (request === locationRequest) el('location').textContent = name;
    });
    renderTimeline();
    renderClock();
    if (current && appearanceChanged) showHadith(current, false);
    if (panel.open && selectedPanel === 'adhkar' && (languageChanged || previousText.showEnglish !== nextText.showEnglish)) {
        await adhkar(activeAdhkarSection, true);
    }
}

function openSettings(location = false) {
    const content = showPanel('settings');
    const frame = document.createElement('iframe');
    frame.title = t('settings');
    frame.allow = 'geolocation';
    frame.src = 'options.html?panel=1' + (location ? '&location=1' : '');
    content.append(frame);
}

async function share(copyOnly) {
    if (!current) return;
    const text = [current.text.ar, current.text.en, sourceUrl(current)].filter(Boolean).join('\n\n');
    if (!copyOnly && navigator.share) {
        try { await navigator.share({ text }); return; } catch (error) { if (error.name === 'AbortError') return; }
    }
    await navigator.clipboard.writeText(text);
    feedback(t('copied'));
}

on('next', () => advance({ direction: 'next' }, true));
on('previous', () => advance({ direction: 'previous' }, true));
on('retry', () => advance());
on('expandHadith', () => {
    expandedHadith = !expandedHadith;
    updateReadingPreview();
    if (expandedHadith) el('readingText').scrollIntoView({ block: 'start' });
    else el('expandHadith').scrollIntoView({ block: 'nearest' });
});
on('settings', () => openSettings());
on('chooseLocation', () => openSettings(true));
on('closePanel', () => panel.close());
on('collections', collections);
on('search', search);
on('favorites', favorites);
on('goal', goal);
on('markRead', toggleRead);
on('events', events);
on('links', links);
on('adhkar', () => adhkar());
on('copy', () => share(true));
on('share', () => share(false));
on('whatsNew', () => {
    const content = showPanel('whatsNew');
    const version = document.createElement('strong'); version.textContent = chrome.runtime.getManifest().version;
    const notes = document.createElement('p'); notes.textContent = t('newSummary'); content.append(version, notes);
});
on('play', async () => {
    if (audio && !audio.paused) { audio.pause(); el('play').textContent = t('play'); return; }
    if (!current.audio?.path) return;
    audio ||= new Audio(chrome.runtime.getURL(current.audio.path));
    audio.loop = el('loop').checked;
    audio.onended = () => { el('play').textContent = t('play'); };
    await audio.play(); el('play').textContent = t('stop');
});
el('loop').addEventListener('change', () => { if (audio) audio.loop = el('loop').checked; });
el('favorite').addEventListener('change', async () => {
    if (!current) return;
    try { reader = await send('favorite', { urn: current.urn, enabled: el('favorite').checked }); }
    catch { el('favorite').checked = reader.favorites.includes(current.urn); feedback(t('error')); }
});
on('stopAdhan', () => send('stopAdhan'));
async function setMute(muteUntil, globalMute) {
    const stored = (await chrome.storage.local.get('prayerSettings')).prayerSettings || {};
    await chrome.storage.local.set({ prayerSettings: { ...stored, muteUntil, globalMute } });
}
on('mute', () => setMute(0, !(engine.settings.globalMute || engine.settings.muteUntil > Date.now())));
on('mute30', () => setMute(Date.now() + 30 * 60 * 1000, engine.settings.globalMute));
panel.addEventListener('close', () => { selectedPanel = null; panelContent.replaceChildren(); });
window.addEventListener('message', event => {
    if (event.origin === location.origin && event.source === panelContent.querySelector('iframe')?.contentWindow
        && ['garden:saved', 'garden:closed'].includes(event.data?.type)) {
        panel.close();
        if (event.data.type === 'garden:saved') renderPrefs().catch(console.error);
    }
});
chrome.runtime.onMessage.addListener(message => {
    if (message.action === 'garden:activated' && message.tabId === tabId && haveDisplayed) advance();
});
document.addEventListener('visibilitychange', () => {
    if (document.hidden) resetAudio();
    else renderClock();
});
document.addEventListener('keydown', event => {
    if (panel.open || event.altKey || event.ctrlKey || event.metaKey ||
        event.target.closest('input, textarea, select, [contenteditable]')) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        if (event.target.closest('.reading-text')) return;
        const next = (event.key === 'ArrowRight') !== (lang === 'ar');
        advance({ direction: next ? 'next' : 'previous' }, true);
    } else if (event.key === '/') { event.preventDefault(); search(); }
});
themeMedia.addEventListener('change', updateTheme);
window.addEventListener('resize', updateReadingPreview);
document.fonts.ready.then(updateReadingPreview);
chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.settings || changes.prayerSettings) renderPrefs().catch(console.error);
    if (changes.extras) readExtras().catch(console.error);
    if (changes.reader?.newValue && current) {
        reader = changes.reader.newValue;
        el('favorite').checked = reader.favorites.includes(current.urn);
        renderReadingSource();
        updateReadProgress();
    }
});
(async () => {
    setLanguage();
    el('readingErrorText').textContent = t('loading');
    el('readingError').hidden = false;
    el('retry').hidden = true;
    try {
        [tabId] = await Promise.all([send('tabIdentity'), renderPrefs(), readExtras()]);
        await advance();
    } catch (error) {
        console.error(error);
        el('readingErrorText').textContent = t('error');
    } finally { el('retry').hidden = false; }
    setInterval(renderClock, 1000);
})();
