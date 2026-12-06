const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtemp, mkdir, cp, readFile, rm } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join, resolve, extname } = require('node:path');
const { chromium } = require(process.env.HADITH_PLAYWRIGHT || 'playwright');

(async () => {
    const source = resolve(__dirname, '..');
    const root = await mkdtemp(join(tmpdir(), 'hadith-site-'));
    let server, browser;
    try {
        for (const folder of ['scripts', 'site', 'icons', 'assets']) await mkdir(join(root, folder));
        for (const file of ['scripts/build-site.mjs', 'site/copy.json', 'site/site.css', 'site/share.jpg',
            'icons/icon-128.png', 'assets/garden-dawn.webp', 'assets/fonts']) {
            await cp(join(source, file), join(root, file), { recursive: true });
        }
        const run = (args, env) => execFileSync(process.execPath, ['scripts/build-site.mjs', ...args],
            { cwd: root, env: { PATH: process.env.PATH, ...env }, stdio: 'pipe' });
        assert.throws(() => run([], {}), /Provide a public HTTPS SITE_URL/);
        assert.throws(() => run([], { SITE_URL: 'https://garden.test/', STORE_URL: 'https://example.org/detail/incorrect' }),
            /STORE_URL must be the public Chrome Web Store detail URL/);
        run(['--preview'], {});
        const preview = join(root, 'dist/hadith-garden-site-preview');
        assert.match(await readFile(join(preview, 'ar/index.html'), 'utf8'), /content="noindex"/);
        assert.match(await readFile(join(preview, 'robots.txt'), 'utf8'), /Disallow: \/\n/);
        const siteUrl = 'https://garden.test/hadith/';
        run([], { SITE_URL: siteUrl });
        const production = join(root, 'dist/hadith-garden-site');
        const prelaunch = await readFile(join(production, 'index.html'), 'utf8');
        assert.match(prelaunch, /Not yet available/);
        assert.doesNotMatch(prelaunch, /chromewebstore.google.com|noindex/);
        const storeUrl = 'https://chromewebstore.google.com/detail/hadith-garden/' + 'a'.repeat(32);
        run([], { SITE_URL: siteUrl, STORE_URL: storeUrl, STORE_UPDATE_PENDING: 'true' });
        const mime = { '.html':'text/html; charset=utf-8', '.css':'text/css', '.webp':'image/webp',
            '.png':'image/png', '.woff2':'font/woff2', '.jpg':'image/jpeg' };
        server = createServer(async (req, res) => {
            const path = req.url.slice('/hadith/'.length);
            const file = join(production, path + (path.endsWith('/') || !path ? 'index.html' : ''));
            try {
                const body = await readFile(file);
                res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'text/plain; charset=utf-8' }).end(body);
            } catch { res.writeHead(404).end(); }
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        browser = await chromium.launch({ executablePath: process.env.HADITH_GOOGLE_CHROME });
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        const failures = [];
        page.on('response', response => { if (!response.ok()) failures.push(response.url()); });
        const base = `http://127.0.0.1:${server.address().port}/hadith/`;
        await page.goto(base);
        assert.equal(await page.locator('html').getAttribute('lang'), 'en');
        assert.equal(await page.locator('.install').getAttribute('href'), storeUrl);
        assert.match(await page.locator('.release-note').textContent(), /upcoming update/);
        assert.equal(await page.getByRole('link', { name: 'Report a problem' }).getAttribute('href'),
            'https://github.com/a7medgehad/HadithGarden/issues');
        assert.equal(await page.locator('#faq + article').count(), 1);
        assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'), siteUrl);
        assert.equal(await page.locator('link[hreflang=ar]').getAttribute('href'), siteUrl + 'ar/');
        assert.equal(JSON.parse(await page.locator('script[type="application/ld+json"]').textContent()).about.installUrl, storeUrl);
        await page.screenshot({ path: join(source, 'output/playwright/site-en.png'), fullPage: true });
        await page.getByRole('link', { name: 'العربية', exact: true }).click();
        assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
        assert.equal(await page.locator('.install').getAttribute('href'), storeUrl);
        assert.equal(await page.locator('link[hreflang=en]').getAttribute('href'), siteUrl);
        assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'), siteUrl + 'ar/');
        await page.setViewportSize({ width: 320, height: 750 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.screenshot({ path: join(source, 'output/playwright/site-ar.png') });
        await page.getByRole('link', { name: 'سياسة الخصوصية', exact: true }).click();
        assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'), siteUrl + 'ar/privacy/');
        await page.getByRole('link', { name: 'English', exact: true }).click();
        assert.equal(await page.locator('h1').textContent(), 'Hadith Garden privacy policy');
        const sitemap = await readFile(join(production, 'sitemap.xml'), 'utf8');
        assert.equal((sitemap.match(/<loc>/g) || []).length, 4);
        assert.match(sitemap, /https:\/\/garden.test\/hadith\/ar\/privacy\//);
        assert.deepEqual(failures, []);
        console.log('PASS site: preview noindex, validated production URLs, bilingual navigation, metadata, FAQ, install, privacy, sitemap and responsive RTL');
    } finally {
        await browser?.close();
        if (server) await new Promise(resolve => server.close(resolve));
        await rm(root, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
