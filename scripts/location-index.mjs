import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const dir = process.argv[2] || 'data/locations';
const zones = new Map();
const aliases = new Map();
for (const file of (await readdir(dir)).sort()) {
    if (!/^[A-Z]{2}\.json\.gz$/.test(file)) continue;
    const code = file.slice(0, 2);
    const rows = JSON.parse(gunzipSync(await readFile(join(dir, file))));
    for (const timeZone of new Set(rows.map(row => row[5]))) {
        if (!aliases.has(timeZone)) {
            aliases.set(timeZone, new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone);
        }
        for (const key of new Set([timeZone, aliases.get(timeZone)])) {
            if (!zones.has(key)) zones.set(key, new Set());
            zones.get(key).add(code);
        }
    }
}
await writeFile(join(dir, 'zone-index.json'), JSON.stringify(Object.fromEntries([...zones].map(([zone, codes]) => [zone, [...codes]]))));
