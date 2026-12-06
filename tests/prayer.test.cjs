const { test } = require('node:test');
const assert = require('node:assert/strict');
const { prayerBadgeText } = require('../prayer.js');

test('Toolbar badge preserves hours and minutes in the compact Chrome badge', () => {
    assert.deepEqual([0, 7, 59, 60, 65, 139, 599, 600, 1081].map(prayerBadgeText),
        ['', '7m', '59m', '1h00', '1h05', '2h19', '9h59', '600m', '1081']);
});
const { HadeethPrayerEngine, prayerSettings, METHODS, upcomingEvents, agendaForDay, agendaLengths } = require('../prayer.js');

test('Toolbar countdown defaults on without resetting a saved opt-out', () => {
    assert.equal(prayerSettings().badge, true);
    assert.equal(prayerSettings({ badge: false }).badge, false);
});

const dubai = { latitude: 25.2048, longitude: 55.2708, timeZone: 'Asia/Dubai', locationName: 'Dubai' };
test('Twelve calculation methods produce valid local prayer instants', () => {
    assert.equal(Object.keys(METHODS).length, 12);
    for (const calculationMethod of Object.keys(METHODS)) {
        const times = new HadeethPrayerEngine({ ...dubai, calculationMethod }).getRawTimes(new Date('2026-12-06T12:00:00Z'));
        assert.ok(times.fajr instanceof Date && times.fajr < times.dhuhr && times.dhuhr < times.isha);
    }
});
test('Dubai date and UTC day differ after local midnight and schedule correctly', () => {
    const engine = new HadeethPrayerEngine(dubai);
    const now = new Date('2026-12-06T21:10:00Z');
    const next = engine.getNextPrayer(now);
    assert.equal(next.name, 'fajr');
    assert.equal(new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Dubai', dateStyle: 'short'}).format(next.time),
        new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Dubai', dateStyle: 'short'}).format(now));
});
test('Isha calculated for the previous day remains upcoming after midnight', () => {
    const engine = new HadeethPrayerEngine({ latitude: 48.8566, longitude: 2.3522, timeZone: 'Europe/Paris' });
    const now = new Date('2026-06-20T23:06:00Z');
    const isha = engine.getRawTimes(now, -1).isha;
    assert.equal(isha.toISOString(), '2026-06-20T23:07:00.000Z');
    assert.deepEqual(engine.getNextPrayer(now), { name: 'isha', time: isha });
    assert.equal(engine.getNextPrayer(isha).name, 'fajr');
    const { rows } = agendaForDay(engine, now);
    const nightPrayer = rows.find(row => row.name === 'isha');
    assert.equal(nightPrayer.from, +isha);
    assert.equal(nightPrayer.to - nightPrayer.from, 35 * 60000);
});
test('Daylight saving, Hanafi Asr, zero coordinates, and adjustments', () => {
    const london = { latitude: 51.5, longitude: -.125, timeZone: 'Europe/London' };
    assert.equal(prayerSettings({ latitude: 0, longitude: 0, timeZone:'UTC' }).configured, true);
    assert.equal(prayerSettings().configured, false);
    const day = new Date('2026-07-10T12:00:00Z');
    const base = new HadeethPrayerEngine(london);
    const modified = new HadeethPrayerEngine({ ...london, asrMethod: 'Hanafi', adjustments: { dhuhr: 5 } });
    assert.equal(modified.getRawTimes(day).dhuhr - base.getRawTimes(day).dhuhr, 300000);
    assert.ok(modified.getRawTimes(day).asr > base.getRawTimes(day).asr);
    const check = new HadeethPrayerEngine({ ...london, is24h: true });
    assert.equal(check.formatTime(new Date('2026-07-10T12:00:00Z')), '13:00');
});
test('Hijri events include estimated fasting dates', () => {
    const events = upcomingEvents(new Date('2026-12-06T12:00:00Z'), 'Asia/Dubai');
    assert.ok(events.length > 0);
    assert.ok(events.some(event => event.fasting));
});

test('Hijri events keep distinct paired civil dates and fasting groups', () => {
    const now = new Date('2026-12-06T21:30:00Z');
    const events = upcomingEvents(now, 'Asia/Dubai', 1, 366);
    const occasion = events.find(event => event.id === 'eidFitr');
    assert.ok(occasion);
    assert.equal(occasion.hijriDate - occasion.when, 86400000);
    assert.equal(occasion.when.getUTCHours(), 0);
    assert.equal(occasion.hijriDate.getUTCHours(), 0);
    assert.ok(events.some(event => event.id === 'whiteDays' && events.some(other => other.id === 'weeklyFast' && other.days === event.days)));
    assert.ok(events.filter(e => e.id === 'weeklyFast').every(e => [1, 4].includes(e.when.getUTCDay())));
});
test('Prayer planning on a local Friday, without moving prayer times', () => {
    const engine = new HadeethPrayerEngine(dubai);
    const now = new Date('2026-12-03T21:00:00Z');
    const { start, end, rows } = agendaForDay(engine, now);
    assert.equal(start, Date.parse('2026-12-03T20:00:00Z'));
    assert.equal(end, Date.parse('2026-12-04T20:00:00Z'));
    assert.deepEqual(rows.filter(r => r.name).map(r => r.name), ['fajr', 'jummah', 'asr', 'maghrib', 'isha']);
    assert.equal(rows[1].to - rows[1].from, 35 * 60000);
    const friday = rows.find(r => r.name === 'jummah');
    assert.equal(friday.from, +engine.getRawTimes(now).dhuhr);
    assert.equal(friday.to - friday.from, 60 * 60000);
    assert.ok(agendaForDay(engine, now, 1).rows.some(r => r.name === 'dhuhr'));
    assert.deepEqual(agendaLengths({ regular: -5, friday: 999 }), { regular: 5, friday: 180 });
});
test('Planner covers a DST day exactly without overlap and handles missing times', () => {
    const engine = new HadeethPrayerEngine({ latitude: 40.7, longitude: -74, timeZone: 'America/New_York' });
    const { start, end, rows } = agendaForDay(engine, new Date('2026-03-08T12:00:00Z'), 0, { regular: 180 });
    assert.equal(end - start, 23 * 3600000);
    assert.equal(rows[0].from, start);
    assert.equal(rows.at(-1).to, end);
    for (const [i, row] of rows.entries()) {
        assert.ok(row.to > row.from);
        if (i) assert.equal(row.from, rows[i - 1].to);
    }
    assert.deepEqual(agendaForDay(new HadeethPrayerEngine(), new Date()).rows, []);
});

test('Regional defaults follow the selected place while manual settings survive location changes', () => {
    assert.equal(prayerSettings(dubai).calculationMethod, 'Dubai');
    assert.equal(prayerSettings({ ...dubai, calculationMethod: 'MuslimWorldLeague' }).calculationMode, 'auto');
    const cairo = { latitude: 30.04, longitude: 31.24, timeZone: 'Africa/Cairo', locationData: { code: 'EG' } };
    assert.equal(prayerSettings(cairo).calculationMethod, 'Egyptian');
    assert.equal(prayerSettings({ ...cairo, calculationMethod: 'Karachi' }).calculationMethod, 'Karachi');
    assert.equal(prayerSettings({ ...cairo, calculationMode: 'manual', calculationMethod: 'MuslimWorldLeague' }).calculationMethod, 'MuslimWorldLeague');
    assert.equal(prayerSettings({ ...cairo, calculationMode: 'auto', calculationMethod: 'Dubai' }).calculationMethod, 'Egyptian');
    assert.equal(prayerSettings({ timeZone: 'Europe/Paris', locationData: {code: 'FR'} }).calculationMethod, 'MuslimWorldLeague');
});
