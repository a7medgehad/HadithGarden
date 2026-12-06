const el = id => document.getElementById(id);
const media = matchMedia('(prefers-color-scheme: dark)');
let prefs = {};
let engine;
let lengths = agendaLengths();
let offset = 0;
let displayedDay;
let request = 0;
let agenda;

function theme() {
    document.documentElement.dataset.theme = prefs.theme === 'dark' || (prefs.theme !== 'light' && media.matches) ? 'dark' : 'light';
}

function label(id, key) {
    const node = el(id);
    node.dataset.i18n = key;
    node.textContent = t(key);
}

function tick() {
    if (!engine?.settings.configured || !engine.settings.enabled) return;
    const now = new Date();
    const next = engine.getNextPrayer(now);
    el('nextSummary').hidden = !next;
    if (next) {
        el('nextName').textContent = t(next.name);
        el('nextTime').textContent = engine.formatTime(next.time, lang);
        el('nextTime').dateTime = next.time.toISOString();
        const seconds = Math.max(0, Math.ceil((next.time - now) / 1000));
        const time = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
        el('countdown').textContent = displayDigits(time.map(n => String(n).padStart(2, '0')).join(':'), lang);
        el('countdown').dateTime = `PT${seconds}S`;
    }
    const day = JSON.stringify(calendarParts(now, engine.settings.timeZone));
    if (day !== displayedDay) renderAgenda(now, day);
    for (const [index, row] of [...el('agenda').children].entries()) {
        const { from, to } = agenda.rows[index];
        const current = !offset && +now >= from && +now < to;
        if (current) row.setAttribute('aria-current', 'time');
        else row.removeAttribute('aria-current');
        row.querySelector('.now').hidden = !current;
    }
    const muted = engine.settings.globalMute || engine.settings.muteUntil > +now;
    label('mute', muted ? 'unmute' : 'mute');
    el('mute').setAttribute('aria-pressed', String(muted));
}

function renderAgenda(now, day = JSON.stringify(calendarParts(now, engine.settings.timeZone))) {
    displayedDay = day;
    agenda = agendaForDay(engine, now, offset, lengths);
    const date = new Date(agenda.start);
    el('day').textContent = offset ? new Intl.DateTimeFormat(lang, { weekday: 'long', timeZone: engine.settings.timeZone }).format(date) : t('today');
    el('date').textContent = new Intl.DateTimeFormat(displayLocale(lang), { dateStyle: 'medium', timeZone: engine.settings.timeZone }).format(date);
    el('date').dateTime = date.toISOString();
    el('today').hidden = !offset;
    el('prevDay').disabled = offset <= -30;
    el('nextDay').disabled = offset >= 30;
    el('agenda').replaceChildren(...agenda.rows.map(row => {
        const item = document.createElement('li');
        item.className = row.name ? 'prayer' : 'free';
        item.dataset.prayer = row.name || '';
        const name = document.createElement('span');
        name.className = 'row-name';
        name.textContent = t(row.name || 'freeTime');
        const current = document.createElement('small');
        current.className = 'now';
        current.textContent = t('now');
        current.hidden = true;
        name.append(current);
        const times = document.createElement('span');
        times.className = 'range';
        for (const [index, at] of [row.from, row.to].entries()) {
            if (index) times.append(' – ');
            const time = document.createElement('time');
            time.dir = 'auto';
            time.dateTime = new Date(at).toISOString();
            time.textContent = engine.formatTime(new Date(at), lang);
            times.append(time);
        }
        item.append(name, times);
        return item;
    }));
    label('empty', 'prayerUnavailable');
    el('empty').hidden = agenda.rows.length > 0;
    for (const row of document.querySelectorAll('.duration')) {
        const key = row.dataset.duration;
        const value = lengths[key];
        row.querySelector('output').textContent = `${displayDigits(value, lang)} ${t('minutes')}`;
        for (const button of row.querySelectorAll('button')) {
            const up = Number(button.dataset.step) > 0;
            button.disabled = up ? value >= 180 : value <= 5;
            button.setAttribute('aria-label', `${t(up ? 'increase' : 'decrease')}: ${t(key === 'regular' ? 'regularPrayer' : 'jummah')}`);
        }
    }
}

async function refresh() {
    const current = ++request;
    const stored = await chrome.storage.local.get(['settings', 'prayerSettings', 'prayerAgenda']);
    if (current !== request) return;
    prefs = stored.settings || {};
    setLanguage(prefs.language);
    document.title = t('brand');
    theme();
    lengths = agendaLengths(stored.prayerAgenda);
    engine = new HadeethPrayerEngine(stored.prayerSettings);
    const settings = engine.settings;
    const enabled = settings.enabled && settings.configured;
    el('planner').hidden = !enabled;
    el('audioActions').hidden = !enabled;
    el('chooseLocation').hidden = !settings.enabled || settings.configured;
    const place = el('place');
    place.textContent = settings.configured ? prayerLocation(settings, lang) : '';
    el('nextSummary').hidden = !enabled;
    if (enabled) { renderAgenda(new Date()); tick(); }
    else {
        label('empty', settings.enabled ? 'gpsTitle' : 'prayerDisabled');
        el('empty').hidden = false;
    }
    if (settings.configured) {
        const name = await resolvePrayerLocation(settings, lang);
        if (current === request) place.textContent = name;
    }
}

function on(id, fn) {
    el(id).addEventListener('click', () => {
        el('status').hidden = true;
        Promise.resolve().then(fn).catch(showError);
    });
}

function showError(error) {
    console.error(error);
    el('status').textContent = t('error');
    el('status').hidden = false;
}

function browseDay(change) {
    offset = change;
    renderAgenda(new Date());
    tick();
}

on('prevDay', () => browseDay(offset - 1));
on('nextDay', () => browseDay(offset + 1));
on('today', () => { browseDay(0); el('prevDay').focus(); });
on('settings', () => chrome.runtime.openOptionsPage());
on('chooseLocation', () => chrome.tabs.create({ url: chrome.runtime.getURL('options.html?location=1') }));
on('openGarden', () => chrome.tabs.create({ url: chrome.runtime.getURL('newtab.html') }));
on('stopAdhan', async () => {
    const response = await chrome.runtime.sendMessage({ action: 'stopAdhan' });
    if (!response?.ok) throw new Error(response?.error || 'Unable to stop Adhan');
});
on('mute', async () => {
    const { prayerSettings: current = {} } = await chrome.storage.local.get('prayerSettings');
    const muted = current.globalMute || current.muteUntil > Date.now();
    await chrome.storage.local.set({ prayerSettings: { ...current, globalMute: !muted, muteUntil: 0 } });
});
for (const button of document.querySelectorAll('[data-step]')) {
    button.addEventListener('click', () => {
        const key = button.closest('.duration').dataset.duration;
        lengths = agendaLengths({ ...lengths, [key]: lengths[key] + Number(button.dataset.step) });
        renderAgenda(new Date());
        tick();
        chrome.storage.local.set({ prayerAgenda: lengths }).catch(showError);
    });
}
media.addEventListener('change', theme);
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.settings || changes.prayerSettings || changes.prayerAgenda)) refresh().catch(showError);
});
refresh().catch(showError);
setInterval(tick, 1000);
