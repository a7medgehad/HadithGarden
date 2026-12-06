import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { gzipSync } from 'node:zlib';

const [cityPath, adminPath, out = 'data/locations'] = process.argv.slice(2);
if (!cityPath || !adminPath) throw new Error('Usage: node scripts/locations.mjs cities500.txt admin1CodesASCII.txt');
await mkdir(out, { recursive: true });
const admin = new Map((await readFile(adminPath, 'utf8')).split('\n').map(line => {
    const [key, name] = line.split('\t');
    return [key, name];
}));
const countries = new Map();
const zones = new Map();
for await (const line of createInterface({ input: createReadStream(cityPath), crlfDelay: Infinity })) {
    const [id, name, ascii, names, lat, lng,,, country,, region,,,, population,,, zone] = line.split('\t');
    if (!/^[A-Z]{2}$/.test(country) || !zone || !name) continue;
    if (!zones.has(zone)) {
        try {
            new Intl.DateTimeFormat('en', { timeZone: zone });
            zones.set(zone, true);
        } catch {
            zones.set(zone, false);
        }
    }
    if (!zones.get(zone)) continue;
    if (!countries.has(country)) countries.set(country, []);
    const aliases = [...new Set([ascii, ...names.split(',').filter(n => /[\u0600-\u06ff]/.test(n)), ...names.split(',').slice(0, 5)])]
        .filter(n => n && n !== name).slice(0, 12);
    countries.get(country).push([id, name, admin.get(`${country}.${region}`) || '', +lat, +lng, zone, aliases, +population]);
}
for (const [code, rows] of countries) {
    rows.sort((a,b) => b[7] - a[7] || a[1].localeCompare(b[1]));
    await writeFile(join(out, code + '.json.gz'), gzipSync(JSON.stringify(rows)));
}
await writeFile(join(out, 'countries.json'), JSON.stringify([...countries.keys()].sort()));
console.log(`${[...countries.values()].reduce((n, rows) => n + rows.length, 0)} places in ${countries.size} countries`);
