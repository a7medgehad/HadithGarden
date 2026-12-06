importScripts('libs/adhan.min.js', 'libs/timezone.js', 'prayer.js', 'library.js');

const AUDIO_ALARM = 'garden:sync';
const DEFAULT_READER = { collection: DEFAULT_COLLECTION, cursors: {}, favorites: [], confirmedReads: {}, dailyGoal: 5 };
let readingQueue = Promise.resolve();
let schedulingQueue = Promise.resolve();
let playbackQueue = Promise.resolve();
let audioCreation;

function serialize(queue, task) {
    return queue.catch(() => {}).then(task);
}

function readingSource(reader) {
    return reader.source || { collection: reader.collection, section: '' };
}

async function readerSettings() {
    const stored = await chrome.storage.local.get(['reader', 'settings', 'favorites', 'currentIndex', 'userStats']);
    if (stored.reader) return { ...DEFAULT_READER, ...stored.reader };
    const { legacyRiyad } = await getCatalog();
    const riyad = await getCollection(DEFAULT_COLLECTION);
    const oldIndex = Number.isInteger(stored.currentIndex) && stored.currentIndex >= 0 ? stored.currentIndex : 0;
    const first = stored.currentIndex == null ? undefined : legacyRiyad[String(oldIndex + 1)] || riyad[oldIndex]?.urn;
    const stats = stored.userStats || {};
    const last = stats.lastReadDate && new Date(stats.lastReadDate);
    const legacyStats = last && Number.isFinite(+last) ? {
        day: localDay(last), count: Math.max(0, Number(stats.todaysProgress) || 0),
        streak: Math.max(0, Number(stats.currentStreak) || 0)
    } : null;
    const reader = { ...DEFAULT_READER, legacyStats, cursors: first ? { [DEFAULT_COLLECTION]: first } : {},
        favorites: [...new Set((stored.favorites || []).map(id => legacyRiyad[String(id)]).filter(Boolean))],
        dailyGoal: stored.userStats?.dailyGoal || stored.settings?.dailyGoal || 5 };
    await chrome.storage.local.set({ reader });
    return reader;
}

async function readerAction(request) {
    const reader = await readerSettings();
    if (request.action === 'readerState') return reader;
    if (request.action === 'favorite') {
        const set = new Set(reader.favorites);
        if (request.enabled) set.add(String(request.urn));
        else set.delete(String(request.urn));
        reader.favorites = [...set];
    } else if (request.action === 'importFavorites') {
        const { legacyRiyad } = await getCatalog();
        const allowed = new Set((await getCatalog()).collections.map(c => c.id));
        const items = new Set(reader.favorites);
        for (const favorite of request.favorites.slice(0, 50000)) {
            const urn = favorite && typeof favorite === 'object' ? favorite.urn || legacyRiyad[favorite.id] : favorite;
            if (!/^\d{1,12}$/.test(String(urn))) continue;
            if (favorite?.collection && !allowed.has(favorite.collection)) continue;
            items.add(String(urn));
        }
        reader.favorites = [...items];
    } else if (request.action === 'dailyGoal') {
        reader.dailyGoal = Math.max(1, Math.min(20, Math.round(Number(request.goal)) || 5));
    } else if (request.action === 'markRead') {
        const urn = String(request.urn);
        if (!/^\d{1,12}$/.test(urn) || !(await getCollection(request.collection)).some(row => row.urn === urn)) {
            throw new Error('Hadith is unavailable');
        }
        const day = localDay();
        const days = { ...reader.confirmedReads };
        const read = new Set(days[day] || []);
        if (request.enabled) read.add(urn);
        else read.delete(urn);
        if (read.size) days[day] = [...read];
        else delete days[day];
        const dates = Object.keys(days).sort();
        for (const key of dates.slice(0, Math.max(0, dates.length - 90))) delete days[key];
        reader.confirmedReads = days;
    } else {
        const source = readingSource(reader);
        const collection = request.collection || source.collection;
        const section = request.action === 'setReadingSource' ? String(request.section || '') : request.urn ? '' : source.section;
        const rows = (await getCollection(collection)).filter(row => (row.text.ar || row.text.en) && (!section || String(row.book) === section));
        const cursorKey = section ? `${collection}/${section}` : collection;
        const prior = rows.findIndex(row => row.urn === (request.from || reader.cursors[cursorKey]));
        const index = prior < 0 && request.from ? rows.findIndex(row => row.urn === reader.cursors[cursorKey]) : prior;
        const offset = request.direction === 'previous' ? -1 : 1;
        const picked = request.urn ? rows.find(row => row.urn === request.urn)
            : rows[(Math.max(index, offset === -1 ? 0 : -1) + offset + rows.length) % rows.length];
        if (!picked) throw new Error('Hadith is unavailable');
        if (request.action === 'setReadingSource') {
            reader.source = { collection, section };
            reader.collection = collection;
        }
        if (!request.urn) reader.cursors[cursorKey] = picked.urn;
        await chrome.storage.local.set({ reader });
        return { reader, hadith: picked };
    }
    await chrome.storage.local.set({ reader });
    return reader;
}

async function settings() {
    const state = await chrome.storage.local.get(['prayerSettings', 'settings', 'extras']);
    return { prefs: prayerSettings(state.prayerSettings), ui: state.settings || {}, extras: state.extras || {} };
}

const translations = {
    en: { fajr: 'Fajr', dhuhr: 'Dhuhr', asr: 'Asr', maghrib: 'Maghrib', isha: 'Isha', stop: 'Stop Adhan', prayer: 'Prayer time', morning: 'Morning adhkar', evening: 'Evening adhkar', fasting: 'A fasting day is coming up' },
    ar: { fajr: 'الفجر', dhuhr: 'الظهر', asr: 'العصر', maghrib: 'المغرب', isha: 'العشاء', stop: 'إيقاف الأذان', prayer: 'حان وقت الصلاة', morning: 'أذكار الصباح', evening: 'أذكار المساء', fasting: 'اقترب موعد يوم صيام' },
    fr: { fajr: 'Fajr', dhuhr: 'Dhuhr', asr: 'Asr', maghrib: 'Maghrib', isha: 'Isha', stop: 'Arrêter l’adhan', prayer: 'Heure de la prière', morning: 'Adhkar du matin', evening: 'Adhkar du soir', fasting: 'Un jour de jeûne approche' },
    tr: { fajr: 'Sabah', dhuhr: 'Öğle', asr: 'İkindi', maghrib: 'Akşam', isha: 'Yatsı', stop: 'Ezanı durdur', prayer: 'Namaz vakti', morning: 'Sabah zikirleri', evening: 'Akşam zikirleri', fasting: 'Bir oruç günü yaklaşıyor' }
};
const voices = {
    default: 'audio/azan-default.mp3',
    fajr: 'audio/azan-fajr.mp3',
    commons: 'audio/azan-classic.ogg'
};

function chooseVoice(prayer, prefs) {
    const fallback = prayer === 'fajr' ? 'fajr' : 'default';
    const choice = prefs.voices?.[prayer] || fallback;
    const custom = (prefs.customVoices || []).filter(voice => voice.fajr === (prayer === 'fajr')).map(voice => voice.id);
    const choices = [fallback, ...(prayer === 'fajr' ? [] : ['commons']), ...custom];
    return choice === 'random' ? choices[Math.floor(Math.random() * choices.length)] :
        choices.includes(choice) ? choice : fallback;
}

async function offscreen() {
    if (await chrome.offscreen.hasDocument()) return;
    audioCreation ||= chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['AUDIO_PLAYBACK', 'BLOBS'],
        justification: 'Play the selected prayer recording when its alarm fires' }).finally(() => { audioCreation = null; });
    await audioCreation;
}

function playAudio(prayer, prefs, override) {
    playbackQueue = serialize(playbackQueue, async () => {
        const voice = override || chooseVoice(prayer, prefs);
        await offscreen();
        const answer = await chrome.runtime.sendMessage({ target: 'offscreen', action: 'play', prayer,
            file: Object.hasOwn(voices, voice) ? voices[voice] : null, voice,
            volume: prefs.prayerVolume?.[prayer] ?? prefs.volume, playbackId: crypto.randomUUID() });
        if (!answer?.ok) throw new Error(answer?.error || 'Playback did not start');
        return answer;
    });
    return playbackQueue;
}

function stopAudio() {
    playbackQueue = serialize(playbackQueue, async () => {
        if (await chrome.offscreen.hasDocument()) {
            await chrome.runtime.sendMessage({ target: 'offscreen', action: 'stop' });
        }
    });
    return playbackQueue;
}

async function updateBadge(engine, now = new Date(), locale = 'en') {
    const next = engine.settings.enabled && engine.settings.badge ? engine.getNextPrayer(now) : null;
    const minutes = next ? Math.ceil((next.time - now) / 60000) : 0;
    const hours = Math.floor(minutes / 60);
    const duration = (n, unit) => new Intl.NumberFormat(displayLocale(locale), { style: 'unit', unit, unitDisplay: 'long' }).format(n);
    const title = next ? `Hadith Garden · ${translations[locale]?.[next.name] || translations.en[next.name]} · ${[
        hours ? duration(hours, 'hour') : '', duration(minutes % 60, 'minute')
    ].filter(Boolean).join(' ')}` : 'Hadith Garden';
    await chrome.action.setBadgeText({ text: prayerBadgeText(minutes) });
    await chrome.action.setTitle({ title });
    if (next) await chrome.action.setBadgeBackgroundColor({ color: '#176048' });
}

function reminderTime(hours, minute, timeZone, date = new Date()) {
    const parts = calendarParts(date, timeZone);
    const utc = Date.UTC(parts.year, parts.month - 1, parts.day, hours, minute);
    const fmt = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric',
        hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
    let instant = utc;
    for (let i = 0; i < 3; i++) {
        const p = Object.fromEntries(fmt.formatToParts(instant).map(x => [x.type, Number(x.value)]));
        const delta = utc - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
        if (!delta) break;
        instant += delta;
    }
    return instant;
}

async function reconcile() {
    const { prefs, extras, ui } = await settings();
    const engine = new HadeethPrayerEngine(prefs);
    const now = new Date();
    const expected = new Map();
    if (prefs.enabled) {
        for (const { name, time } of engine.upcoming(now)) {
            if (prefs.notifications[name] || prefs.audioByPrayer[name] && prefs.playAzan) {
                expected.set(`garden:prayer:${name}:${+time}`, +time);
            }
        }
    }
    const zone = prefs.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    for (const [type, time] of [['morning', extras.morning], ['evening', extras.evening],
        ['fasting', extras.fasting && upcomingEvents(now, zone, prefs.hijriOffset, 2)
            .some(event => event.days === 1 && (event.fasting || ['ashura', 'arafah'].includes(event.id))) ? '19:00' : '']]) {
        if (!/^\d{2}:\d{2}$/.test(time || '')) continue;
        const [hour, minute] = time.split(':').map(Number);
        const at = reminderTime(hour, minute, zone, now);
        if (at > +now) expected.set(`garden:reminder:${type}:${at}`, at);
    }
    const alarms = new Map((await chrome.alarms.getAll()).map(a => [a.name, a]));
    for (const [name, alarm] of alarms) {
        if (name.startsWith('azan-') || name.startsWith('garden:') && name !== AUDIO_ALARM && !expected.has(name)
            && alarm.scheduledTime > +now) await chrome.alarms.clear(name);
    }
    for (const [name, when] of expected) {
        if (!alarms.has(name)) await chrome.alarms.create(name, { when });
    }
    if (!alarms.has(AUDIO_ALARM)) await chrome.alarms.create(AUDIO_ALARM, { periodInMinutes: 1 });
    await updateBadge(engine, now, resolveLanguage(ui.language));
}

function schedule() {
    schedulingQueue = serialize(schedulingQueue, reconcile);
    return schedulingQueue;
}

async function fireAlarm(alarm) {
    if (alarm.name === AUDIO_ALARM) return schedule();
    const [, kind, name, epoch] = alarm.name.split(':');
    if (!['prayer', 'reminder'].includes(kind) || !Number.isFinite(+epoch) || Math.abs(alarm.scheduledTime - +epoch) > 1000 || Date.now() - +epoch > 120000) return;
    const { prefs, ui, extras } = await settings();
    const language = resolveLanguage(ui.language);
    const t = translations[language];
    const { firedAlarms = [] } = await chrome.storage.local.get('firedAlarms');
    if (firedAlarms.includes(alarm.name)) return;
    if (kind === 'reminder' && (name === 'fasting' ? !extras.fasting : !extras[name])) return;
    if (kind === 'prayer' && (!prefs.enabled || !prefs.configured || !PRAYERS.includes(name))) return;
    if (kind === 'reminder' && !Object.hasOwn(t, name)) return;
    await chrome.storage.local.set({ firedAlarms: [...firedAlarms.slice(-63), alarm.name] });
    if (kind === 'reminder' || prefs.notifications[name]) {
        await chrome.notifications.create(alarm.name, { type: 'basic', iconUrl: 'icons/icon-128.png',
            title: kind === 'prayer' ? t.prayer : 'Hadith Garden',
            message: kind === 'prayer' ? `${t[name]} · ${prayerLocation(prefs, language) || ''}` : t[name],
            buttons: kind === 'prayer' ? [{ title: t.stop }] : [] }).catch(console.error);
    }
    if (kind === 'prayer' && prefs.playAzan && prefs.audioByPrayer[name] && !prefs.globalMute && prefs.muteUntil <= Date.now()) {
        await playAudio(name, prefs);
    }
}

for (const event of [chrome.runtime.onInstalled, chrome.runtime.onStartup]) {
    event.addListener(() => schedule().catch(console.error));
}
chrome.storage.onChanged.addListener((changes, scope) => {
    if (scope === 'local' && (changes.prayerSettings || changes.extras || changes.settings)) {
        schedule().catch(console.error);
        const s = changes.prayerSettings?.newValue;
        if (s && (!s.enabled || !s.playAzan || s.globalMute || s.muteUntil > Date.now())) stopAudio().catch(console.error);
    }
});
let dispatchQueue = Promise.resolve();
chrome.alarms.onAlarm.addListener(alarm => {
    dispatchQueue = serialize(dispatchQueue, () => fireAlarm(alarm));
    dispatchQueue.catch(console.error);
});
chrome.notifications.onButtonClicked.addListener(id => {
    if (id.startsWith('garden:prayer:')) {
        stopAudio().catch(console.error);
        chrome.notifications.clear(id).catch(console.error);
    }
});
chrome.notifications.onClicked.addListener(id => {
    if (id.startsWith('garden:')) chrome.tabs.create({ url: chrome.runtime.getURL('newtab.html') });
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
    chrome.runtime.sendMessage({ action: 'garden:activated', tabId }).catch(() => {});
});
chrome.runtime.onMessage.addListener((request, sender, send) => {
    if (request.target === 'offscreen') return;
    const handlers = {
        readerState: () => readerAction(request), next: () => readerAction(request), setReadingSource: () => readerAction(request),
        favorite: () => readerAction(request), dailyGoal: () => readerAction(request), markRead: () => readerAction(request),
        importFavorites: () => readerAction(request),
        testAdhan: () => playAudio(request.prayer, prayerSettings(request.prefs), request.voice),
        stopAdhan: () => stopAudio(),
        audioStatus: async () => (await chrome.offscreen.hasDocument())
            ? chrome.runtime.sendMessage({ target: 'offscreen', action: 'status' }) : { playing: false },
        tabIdentity: () => sender.tab?.id,
        reschedule: () => schedule()
    };
    if (!Object.hasOwn(handlers, request.action)) return;
    const run = () => handlers[request.action]();
    const isReader = ['readerState','next','setReadingSource','favorite','dailyGoal','markRead','importFavorites'].includes(request.action);
    const operation = isReader ? (readingQueue = serialize(readingQueue, run)) : Promise.resolve().then(run);
    operation.then(value => send({ ok: true, value })).catch(error => send({ ok: false, error: error.message }));
    return true;
});

schedule().catch(console.error);
