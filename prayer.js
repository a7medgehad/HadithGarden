const PRAYERS = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'];

function prayerBadgeText(minutes) {
    if (!Number.isInteger(minutes) || minutes <= 0) return '';
    if (minutes < 60) return `${minutes}m`;
    if (minutes < 600) return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`;
    return minutes < 1000 ? `${minutes}m` : String(minutes);
}
const TIMELINE = ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'];
const METHODS = {
    MuslimWorldLeague: 'Muslim World League', Egyptian: 'Egyptian General Authority',
    Karachi: 'Karachi', UmmAlQura: 'Umm al-Qura', Dubai: 'Dubai',
    MoonsightingCommittee: 'Moonsighting Committee', NorthAmerica: 'North America (ISNA)',
    Kuwait: 'Kuwait', Qatar: 'Qatar', Singapore: 'Singapore', Tehran: 'Tehran', Turkey: 'Turkey'
};
const methodDefaults = { enabled: true, playAzan: true, volume: .8, timeZone: '', locationName: '',
    calculationMethod: 'MuslimWorldLeague', asrMethod: 'Standard', highLatitudeRule: 'MiddleOfTheNight',
    is24h: false, muteUntil: 0, globalMute: false, badge: false, hijriOffset: 0 };

const REGIONAL_METHODS = {
    AE: 'Dubai', EG: 'Egyptian', SA: 'UmmAlQura', PK: 'Karachi', BD: 'Karachi', IN: 'Karachi', AF: 'Karachi',
    US: 'NorthAmerica', CA: 'NorthAmerica', KW: 'Kuwait', QA: 'Qatar', SG: 'Singapore', IR: 'Tehran', TR: 'Turkey'
};
const ZONE_COUNTRIES = {
    'Asia/Dubai': 'AE', 'Africa/Cairo': 'EG', 'Asia/Riyadh': 'SA', 'Asia/Karachi': 'PK', 'Asia/Dhaka': 'BD',
    'Asia/Kolkata': 'IN', 'Asia/Calcutta': 'IN', 'Asia/Kabul': 'AF', 'Asia/Kuwait': 'KW', 'Asia/Qatar': 'QA',
    'Asia/Singapore': 'SG', 'Asia/Tehran': 'IR', 'Europe/Istanbul': 'TR', 'Asia/Istanbul': 'TR'
};

function regionalMethod(place, zone) {
    const region = place?.code || ZONE_COUNTRIES[zone];
    return REGIONAL_METHODS[region] || methodDefaults.calculationMethod;
}

function prayerSettings(input = {}) {
    const result = { ...methodDefaults, ...input };
    result.notifications = Object.fromEntries(PRAYERS.map(name => [name, input.notifications?.[name] ?? true]));
    result.audioByPrayer = Object.fromEntries(PRAYERS.map(name => [name, input.audioByPrayer?.[name] ?? true]));
    result.adjustments = Object.fromEntries(TIMELINE.map(name => [name, Math.max(-60, Math.min(60, Number(input.adjustments?.[name]) || 0))]));
    const configured = Number.isFinite(input.latitude) && Math.abs(input.latitude) <= 90
        && Number.isFinite(input.longitude) && Math.abs(input.longitude) <= 180;
    const legacyMakkah = input.latitude === 21.4225 && input.longitude === 39.8262
        && input.locationName === 'Makkah' && !input.locationMode;
    result.configured = configured && !legacyMakkah;
    result.timeZone = input.timeZone || '';
    if (!result.timeZone && result.configured) {
        try {
            const lookup = typeof tzlookup === 'function' ? tzlookup : require('./libs/timezone.js');
            result.timeZone = lookup(input.latitude, input.longitude);
        } catch {
            result.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        }
    }
    if (result.timeZone) {
        try { new Intl.DateTimeFormat('en', {timeZone: result.timeZone}); }
        catch { result.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone; }
    }
    const validMethod = Object.hasOwn(METHODS, input.calculationMethod);
    result.calculationMode = validMethod && (input.calculationMode === 'manual' ||
        !input.calculationMode && input.calculationMethod !== methodDefaults.calculationMethod) ? 'manual' : 'auto';
    result.calculationMethod = result.calculationMode === 'manual' ? input.calculationMethod
        : regionalMethod(result.locationData, result.timeZone);
    return result;
}

function calendarParts(date, timeZone, calendar = 'gregory') {
    const formatter = new Intl.DateTimeFormat('en', { calendar, numberingSystem: 'latn',
        timeZone: timeZone || undefined, year: 'numeric', month: 'numeric', day: 'numeric' });
    return Object.fromEntries(formatter.formatToParts(date).filter(p => ['year','month','day'].includes(p.type))
        .map(p => [p.type, Number(p.value)]));
}

class HadeethPrayerEngine {
    constructor(settings = {}) {
        this.settings = prayerSettings(settings);
        this.cache = new Map();
    }

    getRawTimes(date = new Date(), dayOffset = 0) {
        const s = this.settings;
        if (!s.configured) return null;
        const local = calendarParts(date, s.timeZone);
        const calendar = new Date(local.year, local.month - 1, local.day + dayOffset, 12);
        const key = [calendar.getFullYear(), calendar.getMonth(), calendar.getDate()].join('/');
        if (!this.cache.has(key)) {
            const library = typeof adhan === 'undefined' ? require('./libs/adhan.min.js') : adhan;
            const method = Object.hasOwn(METHODS, s.calculationMethod) ? s.calculationMethod : 'MuslimWorldLeague';
            const params = library.CalculationMethod[method]();
            params.madhab = s.asrMethod === 'Hanafi' ? library.Madhab.Hanafi : library.Madhab.Shafi;
            params.highLatitudeRule = library.HighLatitudeRule[s.highLatitudeRule] || library.HighLatitudeRule.MiddleOfTheNight;
            params.polarCircleResolution = library.PolarCircleResolution?.AqrabBalad;
            params.adjustments = { ...params.adjustments, ...s.adjustments };
            const times = new library.PrayerTimes(new library.Coordinates(s.latitude, s.longitude), calendar, params);
            if (this.cache.size >= 5) this.cache.clear();
            this.cache.set(key, Object.fromEntries(TIMELINE.map(name => [name, times[name]])));
        }
        return this.cache.get(key);
    }

    upcoming(date = new Date()) {
        return [-1, 0, 1].flatMap(offset => {
            const times = this.getRawTimes(date, offset);
            return PRAYERS.flatMap(name => {
                const time = times?.[name];
                return time > date ? [{ name, time }] : [];
            });
        }).sort((a, b) => a.time - b.time);
    }

    getNextPrayer(date = new Date()) {
        return this.upcoming(date)[0] || null;
    }

    formatTime(date, locale = 'en') {
        if (!date || !Number.isFinite(date.getTime())) return '--:--';
        return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-u-nu-arab' : locale, { timeZone: this.settings.timeZone || undefined, hour: 'numeric',
            minute: '2-digit', hourCycle: this.settings.is24h ? 'h23' : 'h12' }).format(date);
    }
}

function agendaLengths(options = {}) {
    const duration = (value, fallback) => Number.isFinite(value) ? Math.max(5, Math.min(180, Math.round(value))) : fallback;
    return { regular: duration(options?.regular, 35), friday: duration(options?.friday, 60) };
}

function agendaForDay(engine, now, offset = 0, options) {
    const zone = engine.settings.timeZone;
    const local = calendarParts(now, zone);
    const utcDay = Date.UTC(local.year, local.month - 1, local.day + offset);
    const formatter = new Intl.DateTimeFormat('en', { timeZone: zone || undefined, year: 'numeric', month: 'numeric', day: 'numeric' });
    const midnight = target => {
        // Find the first instant of the civil day, even when clocks skip midnight.
        const localDay = at => {
            const p = Object.fromEntries(formatter.formatToParts(at).map(({ type, value }) => [type, Number(value)]));
            return Date.UTC(p.year, p.month - 1, p.day);
        };
        let low = target - 86400000;
        let high = target + 86400000;
        while (high - low > 1) {
            const mid = Math.floor((low + high) / 2);
            if (localDay(mid) < target) low = mid;
            else high = mid;
        }
        return high;
    };
    const start = midnight(utcDay), end = midnight(utcDay + 86400000);
    const friday = new Date(utcDay).getUTCDay() === 5;
    const lengths = agendaLengths(options);
    const starts = [offset - 1, offset, offset + 1].flatMap(day => {
        const times = engine.getRawTimes(now, day);
        return PRAYERS.map(name => ({ name, from: +times?.[name] }));
    }).filter(({ from }) => from >= start && from < end).sort((a, b) => a.from - b.from);
    const rows = [];
    let cursor = start;
    for (const [index, { name, from }] of starts.entries()) {
        if (cursor < from) rows.push({ from: cursor, to: from });
        const jummah = friday && name === 'dhuhr';
        const to = Math.min(from + (jummah ? lengths.friday : lengths.regular) * 60000, starts[index + 1]?.from ?? end);
        if (to > from) rows.push({ name: jummah ? 'jummah' : name, from, to });
        cursor = to;
    }
    if (rows.length && cursor < end) rows.push({ from: cursor, to: end });
    return { start, end, rows };
}

function upcomingEvents(date, timeZone, offset = 0, days = 40) {
    const islamic = [
        [1, 1, 'hijriYear'], [1, 10, 'ashura'], [8, 15, 'midShaban'], [9, 1, 'ramadan'],
        [9, 27, 'ramadan27'], [10, 1, 'eidFitr'], [12, 9, 'arafah'], [12, 10, 'eidAdha']
    ];
    const local = calendarParts(date, timeZone);
    const hijri = new Intl.DateTimeFormat('en', { calendar: 'islamic-umalqura', numberingSystem: 'latn',
        timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' });
    const events = [];
    for (let i = 0; i < days; i++) {
        // Treat dates as local civil days, independent of daylight-saving clock changes.
        const when = new Date(Date.UTC(local.year, local.month - 1, local.day + i));
        const hijriDate = new Date(Date.UTC(local.year, local.month - 1, local.day + i + offset));
        const parts = Object.fromEntries(hijri.formatToParts(hijriDate).map(({type, value}) => [type, Number(value)]));
        const { year, month, day } = parts;
        const entry = { when, hijriDate, hijriMonth: `${year}-${month}`, days: i };
        for (const [m, d, id] of islamic) if (month === m && day === d) events.push({ id, ...entry });
        if (month === 9 || month === 10 && day === 1 || month === 12 && [10, 11, 12, 13].includes(day)) continue;
        if ([1, 4].includes(when.getUTCDay())) events.push({ id: 'weeklyFast', ...entry, fasting: true });
        if ([13, 14, 15].includes(day)) events.push({ id: 'whiteDays', ...entry, fasting: true });
    }
    return events;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { HadeethPrayerEngine, prayerSettings, regionalMethod, calendarParts, upcomingEvents, agendaForDay, agendaLengths, prayerBadgeText, PRAYERS, METHODS };
}
