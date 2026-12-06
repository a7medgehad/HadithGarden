const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.HADITH_PLAYWRIGHT || 'playwright');
const { version } = require('../manifest.json');
const pkg = path.resolve(`dist/chrome-v${version}-unpacked`);

async function checkArabicPunctuation(context, page) {
    const samples = ['\u060C', '\u061B', '\u061F', '\u066B', '\u06D4', '\u0646\u064E', '\u067E'];
    const selector = '#punctuationProbe';
    const session = await context.newCDPSession(page);
    try {
        await page.locator('#arabicText').evaluate(async (reading, samples) => {
            const probe = document.createElement('div');
            probe.id = 'punctuationProbe';
            probe.className = reading.className;
            probe.lang = 'ar';
            probe.dir = 'rtl';
            for (const sample of samples) {
                const span = document.createElement('span');
                span.textContent = sample;
                probe.append(span);
            }
            reading.after(probe);
            probe.getBoundingClientRect();
            await document.fonts.ready;
        }, samples);
        await session.send('DOM.enable');
        await session.send('CSS.enable');
        const { root } = await session.send('DOM.getDocument');
        const { nodeIds } = await session.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: selector + ' span' });
        assert.equal(nodeIds.length, samples.length);
        for (const [index, nodeId] of nodeIds.entries()) {
            const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
            const expected = index === 5 ? 'KFGQPC HAFS Uthmanic Script' : 'Noto Naskh Arabic';
            assert.ok(fonts.length && fonts.every(font => font.isCustomFont && font.familyName === expected),
                `Expected ${samples[index]} to render with ${expected}: ${JSON.stringify(fonts)}`);
        }
    } finally {
        await page.locator(selector).evaluate(element => element.remove());
        await session.detach();
    }
}

async function measureDashboardContrast(page) {
    const targets = ['#arabicText', '#englishText', '#reference', '#date', '#hijri', '#location', '#prayerTitle', '#countdown',
        '.prayer-time span', '.prayer-time time', '#quickAccessTitle'];
    const sample = await page.evaluate(selectors => selectors.flatMap(selector => {
        const element = document.querySelector(selector);
        if (!element?.textContent || !element.getClientRects().length) return [];
        const range = document.createRange();
        range.selectNodeContents(element);
        const color = getComputedStyle(element).color.match(/\d+/g).slice(0, 3).map(Number);
        const box = element.getBoundingClientRect();
        return [...range.getClientRects()].map(rect => ({ selector, color,
            left: Math.max(box.left, rect.left), right: Math.min(box.right, rect.right),
            top: Math.max(box.top, rect.top), bottom: Math.min(box.bottom, rect.bottom) }));
    }), targets);
    await page.evaluate(selectors => {
        for (const selector of selectors) document.querySelector(selector)?.style.setProperty('color', 'transparent', 'important');
    }, targets);
    let screenshot;
    try { screenshot = await page.screenshot({ animations: 'disabled', scale: 'css' }); }
    finally {
        await page.evaluate(selectors => {
            for (const selector of selectors) document.querySelector(selector)?.style.removeProperty('color');
        }, targets);
    }
    return page.evaluate(async ({ image, sample }) => {
        const pixels = new Image();
        pixels.src = 'data:image/png;base64,' + image;
        await pixels.decode();
        const canvas = new OffscreenCanvas(pixels.width, pixels.height);
        const context = canvas.getContext('2d');
        context.drawImage(pixels, 0, 0);
        const { data } = context.getImageData(0, 0, pixels.width, pixels.height);
        const luminance = rgb => rgb.reduce((value, channel, i) => {
            const x = channel / 255;
            return value + [0.2126, 0.7152, 0.0722][i] * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
        }, 0);
        const ratios = {};
        for (const { selector, color, left, right, top, bottom } of sample) {
            const foreground = luminance(color);
            for (let y = Math.max(0, Math.ceil(top)); y < Math.min(bottom, pixels.height); y += 3) {
                for (let x = Math.max(0, Math.ceil(left)); x < Math.min(right, pixels.width); x += 3) {
                    const index = (y * pixels.width + x) * 4;
                    const background = luminance([data[index], data[index + 1], data[index + 2]]);
                    const ratio = (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
                    ratios[selector] = Math.min(ratios[selector] ?? Infinity, ratio);
                }
            }
        }
        return ratios;
    }, { image: screenshot.toString('base64'), sample });
}

async function openGoogleChrome(profile, executablePath) {
    const child = spawn(executablePath, [
        '--headless=new', '--user-data-dir=' + profile, '--remote-debugging-pipe',
        '--remote-debugging-port=0', '--enable-unsafe-extension-debugging',
        '--no-first-run', '--no-default-browser-check', '--lang=en', '--window-size=1440,900',
        'about:blank'
    ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    try {
        const result = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Chrome extension load timed out')), 10000);
            let pending = '';
            child.on('error', error => { clearTimeout(timer); reject(error); });
            child.stdio[4].on('data', data => {
                pending += data.toString();
                let split;
                while ((split = pending.indexOf('\0')) >= 0) {
                    const message = JSON.parse(pending.slice(0, split));
                    pending = pending.slice(split + 1);
                    if (message.id !== 1) continue;
                    clearTimeout(timer);
                    if (message.error) reject(new Error(message.error.message));
                    else resolve(message.result);
                }
            });
        });
        child.stdio[3].write(JSON.stringify({
            id: 1, method: 'Extensions.loadUnpacked', params: { path: pkg }
        }) + '\0');
        const { id } = await result;
        const [port, endpoint] = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
        const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`);
        return { context: browser.contexts()[0], extensionId: id, close: async () => {
            const exited = once(child, 'exit');
            child.stdio[3].write('{"id":2,"method":"Browser.close"}\0');
            await exited;
        } };
    } catch (error) {
        child.kill();
        throw error;
    }
}

(async () => {
    const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'hadith-garden-e2e-'));
    const screenshots = path.resolve('output/playwright');
    await fs.mkdir(screenshots, { recursive: true });
    const listing = path.join(screenshots, 'store');
    await fs.mkdir(listing, { recursive: true });
    const session = process.env.HADITH_GOOGLE_CHROME
        ? await openGoogleChrome(profile, process.env.HADITH_GOOGLE_CHROME)
        : await chromium.launchPersistentContext(profile, {
        executablePath: process.env.HADITH_CHROMIUM || undefined,
        headless: process.env.HADITH_HEADED !== '1',
        args: ['--disable-extensions-except=' + pkg, '--load-extension=' + pkg],
        locale: 'en', viewport: { width: 1440, height: 900 }
        }).then(context => ({ context, close: () => context.close() }));
    const { context } = session;
    context.setDefaultTimeout(10000);
    const errors = [];
    const track = page => page.on('pageerror', error => errors.push(error.message));
    context.on('page', track);
    const log = message => console.log('PASS ' + message);
    const wait = (page, predicate, value) => page.waitForFunction(predicate, value, { timeout: 8000 });
    const glassStyles = page => page.locator('.lens').evaluateAll(cards => cards.map(card => {
        const css = getComputedStyle(card);
        return { fill: css.backgroundColor, layers: css.backgroundImage, filter: css.backdropFilter };
    }));
    async function checkContrast(page, theme) {
        await page.evaluate(() => scrollTo(0, 0));
        const ratios = await measureDashboardContrast(page);
        const translationVisible = await page.locator('#englishText').isVisible();
        assert.equal(Object.keys(ratios).length, translationVisible ? 11 : 10);
        for (const [selector, ratio] of Object.entries(ratios)) assert.ok(ratio >= 4.5, `${theme} ${selector}: ${ratio.toFixed(2)}:1`);
        log(`${theme} glass contrast measured at ${Math.min(...Object.values(ratios)).toFixed(2)}:1 or higher`);
    }
    try {
        const isGardenWorker = worker => {
            const url = new URL(worker.url());
            return url.pathname === '/background.js' && (!session.extensionId || url.hostname === session.extensionId);
        };
        const worker = context.serviceWorkers().find(isGardenWorker)
            || await context.waitForEvent('serviceworker', { predicate: isGardenWorker, timeout: 10000 });
        const base = new URL(worker.url()).origin === 'null'
            ? 'chrome-extension://' + new URL(worker.url()).hostname : new URL(worker.url()).origin;
        const page = context.pages()[0];
        track(page);
        await context.setOffline(true);
        await page.emulateMedia({ colorScheme: 'light' });
        await page.goto('chrome://newtab/');
        await page.locator('#reader[data-urn]').waitFor();
        assert.equal(await page.evaluate(() => chrome.i18n.getUILanguage().split('-')[0]), 'en');
        assert.equal(await page.locator('html').getAttribute('lang'), 'en');
        const dawnGlass = await glassStyles(page);
        assert.equal(dawnGlass.length, 4);
        for (const style of dawnGlass) {
            assert.match(style.filter, /blur\(/);
            assert.match(style.layers, /radial-gradient.*linear-gradient/);
            assert.match(style.fill, /rgba\(.+, 0\.28\)/);
        }
        const accessibility = await context.newCDPSession(page);
        await accessibility.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-transparency',value:'reduce'}]});
        if (await page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches)) {
            for (const style of await glassStyles(page)) {
                assert.equal(style.filter, 'none');
                assert.match(style.fill, /^rgb\(/);
            }
        }
        await accessibility.send('Emulation.setEmulatedMedia', {features:[{name:'forced-colors',value:'active'}]});
        assert.ok((await glassStyles(page)).every(style => style.filter === 'none'));
        await accessibility.send('Emulation.setEmulatedMedia', {features:[]});
        await accessibility.detach();
        assert.match(page.url(), /^(chrome:\/\/new-?tab(?:-page)?\/|chrome-extension:\/\/)/);
        assert.equal(await page.evaluate(() => chrome.runtime.id), new URL(base).hostname);
        assert.deepEqual(await page.evaluate(async () => {
            const manifest = chrome.runtime.getManifest();
            const icons = { ...manifest.icons, ...manifest.action.default_icon };
            return Promise.all(Object.entries(icons).map(async ([size, file]) => {
                const image = new Image(); image.src = chrome.runtime.getURL(file);
                await image.decode();
                return [Number(size), image.naturalWidth, image.naturalHeight];
            }));
        }), [16, 24, 32, 48, 128].map(size => [size, size, size]));
        const mainLogo = page.locator('.masthead img');
        await mainLogo.evaluate(img => img.decode());
        assert.equal(await mainLogo.getAttribute('src'), 'icons/logo.svg');
        assert.equal(await page.locator('link[rel=icon][sizes="16x16"]').getAttribute('href'), 'icons/icon-16.png');
        log('new brand mark and Chrome icons decode offline at the declared sizes');
        const first = await page.locator('#reader').getAttribute('data-urn');
        assert.match(first, /^\d+$/);
        assert.match(await page.locator('#reference').innerText(), / · 1$/);
        assert.ok(await page.locator('#arabicText').innerText());
        assert.ok(await page.locator('#englishText').innerText());
        assert.match(await page.locator('#source').getAttribute('href'), /sunnah\.com\/riyadussalihin:/);
        const second = await context.newPage();
        await second.goto('chrome://newtab/');
        await second.locator('#reader[data-urn]').waitFor();
        assert.notEqual(await second.locator('#reader').getAttribute('data-urn'), first);
        assert.match(await second.locator('#reference').innerText(), / · 2$/);
        const firstTab = await page.evaluate(async () => (await chrome.runtime.sendMessage({action:'tabIdentity'})).value);
        const secondTab = await second.evaluate(async () => (await chrome.runtime.sendMessage({action:'tabIdentity'})).value);
        assert.notEqual(firstTab, secondTab);
        await worker.evaluate(ids => chrome.tabs.update(ids[1], {active:true}).then(() => chrome.tabs.update(ids[0], {active:true})), [firstTab,secondTab]);
        await wait(page, urn => document.querySelector('#reader').dataset.urn !== urn, first);
        log('offline new-tab override, second tab and foreground rotation');
        await second.close();
        await page.locator('#search').click();
        await page.getByRole('searchbox').fill('1');
        const result = page.locator('#panelContent .stack button').first();
        await result.click();
        await wait(page, () => document.querySelector('#source').href.endsWith(':1'));
        assert.match(await page.locator('#explanation').getAttribute('href'), /hadeethenc\.com/);
        await page.locator('#favorite').check();
        await page.locator('#favorites').click();
        await page.locator('#panelContent .stack button').first().waitFor();
        const download = page.waitForEvent('download');
        await page.getByRole('button', { name:'Export', exact:true }).click();
        assert.equal((await download).suggestedFilename(), 'hadith-garden-favorites.json');
        await page.locator('#panelContent input[type=file]').setInputFiles({
            name:'favorites.json', mimeType:'application/json', buffer:Buffer.from('{"favorites":[{"id":2}]}')
        });
        await wait(page, async () => (await chrome.storage.local.get('reader')).reader.favorites.length === 2);
        await page.locator('#closePanel').click();
        await page.locator('#copy').click();
        await page.getByText("Copied with its reference", {exact:true}).waitFor();
        await page.locator('#share').click();
        assert.equal(await page.locator('#goalBadge').innerText(), '0/5');
        await page.locator('#markRead').click();
        await wait(page, () => document.querySelector('#goalBadge').textContent === '1/5');
        assert.equal(await page.locator('#markRead').getAttribute('aria-pressed'), 'true');
        await page.getByText('Added to today’s reading', {exact:true}).waitFor();
        await page.locator('#markRead').click();
        await wait(page, () => document.querySelector('#goalBadge').textContent === '0/5');
        await page.locator('#markRead').click();
        await wait(page, () => document.querySelector('#goalBadge').textContent === '1/5');
        await page.evaluate(async () => {
            const { collection, urn } = current;
            await chrome.runtime.sendMessage({ action:'markRead', collection, urn, enabled:true });
        });
        assert.equal(await page.locator('#goalBadge').innerText(), '1/5');
        await page.locator('#goal').click();
        assert.equal(await page.locator('#readingProgress').innerText(), '1 / 5');
        await page.getByRole('spinbutton', { name:'Hadiths per day' }).fill('8');
        await page.getByRole('button', { name:'Save goal' }).click();
        await wait(page, async () => (await chrome.storage.local.get('reader')).reader.dailyGoal === 8);
        await page.getByText('Goal saved', {exact:true}).waitFor();
        assert.equal(await page.locator('#readingProgress').innerText(), '1 / 8');
        await page.locator('#closePanel').click();
        log('search, sourced explanation, favorite, import, export, copy, share and reading goal');

        await page.locator('#search').click();
        await page.getByRole('searchbox').fill('4');
        await page.locator('#panelContent .stack button').first().click();
        await wait(page, () => document.querySelector('#source').href.endsWith(':4'));
        assert.equal(await page.locator('#goalBadge').innerText(), '1/8');
        assert.equal(await page.locator('#markRead').getAttribute('aria-pressed'), 'false');
        const fullText = () => page.locator('#readingText').evaluate(node => ['#arabicText', '#englishText'].every(selector => {
            const text = node.querySelector(selector);
            return getComputedStyle(text).overflowY === 'visible' &&
                text.textContent.length > 0 && getComputedStyle(text).webkitLineClamp === 'none';
        }));
        const expand = page.locator('#expandHadith');
        await expand.waitFor();
        assert.equal(await fullText(), false);
        assert.equal(await expand.getAttribute('aria-expanded'), 'false');
        await expand.press('Enter');
        assert.ok(await fullText());
        assert.equal(await expand.getAttribute('aria-expanded'), 'true');
        const fonts = await page.evaluate(async () => {
            await Promise.all([
                document.fonts.load('30px "Uthmanic Hafs"', 'الحمد لله'),
                document.fonts.load('16px "Readex Pro"', 'Hadith Garden')
            ]);
            await document.fonts.ready;
            const clean = name => name.replace(/["']/g, '');
            return {
                loaded: [...document.fonts].filter(font => font.status === 'loaded').map(font => clean(font.family)),
                arabic: clean(getComputedStyle(document.querySelector('#arabicText')).fontFamily.split(',')[0]),
                english: clean(getComputedStyle(document.querySelector('#englishText')).fontFamily.split(',')[0])
            };
        });
        assert.equal(fonts.arabic, 'Uthmanic Hafs');
        assert.equal(fonts.english, 'Readex Pro');
        assert.ok(fonts.loaded.includes('Uthmanic Hafs') && fonts.loaded.includes('Readex Pro'), JSON.stringify(fonts));
        await checkArabicPunctuation(context, page);
        log('Arabic punctuation and non-Hafs letters use the bundled Naskh fallback; shaped Arabic remains Hafs');
        await page.setViewportSize({width:390,height:720});
        assert.ok(await fullText());
        assert.ok(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight && document.documentElement.scrollWidth <= innerWidth));
        await expand.press('Enter');
        assert.equal(await fullText(), false);
        await page.setViewportSize({width:1512,height:771});
        log('keyboard-expandable full bilingual hadith, loaded Uthmanic Hafs and Readex Pro, responsive single-page scroll');

        const freshPopup = await context.newPage();
        const popupUrl = await worker.evaluate(() => chrome.action.getPopup({}));
        assert.equal(popupUrl, base + '/popup.html');
        await freshPopup.goto(popupUrl);
        await freshPopup.locator('#chooseLocation').waitFor();
        await freshPopup.close();

        await page.locator('#settings').click();
        const frame = page.frameLocator('#panelContent iframe');
        await frame.locator('#onboarding').waitFor();
        await frame.locator('#manualLocation').click();
        const textSize = frame.locator('#fontSize');
        const font = node => node.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
        const previewArabic = frame.locator('#previewArabic');
        const previewEnglish = frame.locator('#previewEnglish');
        const originalArabicSize = await font(previewArabic);
        const originalEnglishSize = await font(previewEnglish);
        const storedSize = await page.evaluate(async () => (await chrome.storage.local.get('settings')).settings?.fontSize);
        await textSize.press('End');
        assert.ok(await font(previewArabic) > originalArabicSize);
        assert.ok(await font(previewEnglish) > originalEnglishSize);
        assert.equal(await textSize.getAttribute('aria-valuetext'), '156%');
        assert.equal(await page.evaluate(async () => (await chrome.storage.local.get('settings')).settings?.fontSize), storedSize);
        await frame.locator('input[name=showEnglish]').uncheck();
        assert.equal(await previewEnglish.isVisible(), false);
        await frame.locator('input[name=showEnglish]').check();
        assert.equal(await previewEnglish.isVisible(), true);
        assert.deepEqual(await page.evaluate(() => [
            hadithTextPreferences({language:'ar',showArabic:true,showEnglish:true}, 'ar'),
            hadithTextPreferences({language:'en',showArabic:false,showEnglish:true}, 'en'),
            hadithTextPreferences({language:'en',showArabic:false,showEnglish:true}, 'ar')
        ]), [
            {showArabic:true,showEnglish:false}, {showArabic:false,showEnglish:true}, {showArabic:true,showEnglish:false}
        ]);
        await frame.locator('#country').fill('emirates');
        await frame.locator('#countryChoices').getByRole('option').first().waitFor();
        await frame.locator('#country').press('ArrowDown');
        await frame.locator('#country').press('Enter');
        await frame.locator('#city').fill('Dubai');
        await frame.locator('#cityChoices').getByRole('option', { name:/^Dubai/ }).first().click();
        const method = frame.locator('select[name=calculationMethod]');
        assert.equal(await method.inputValue(), 'auto');
        assert.match(await frame.locator('#effectiveMethod').innerText(), /Dubai/);
        await frame.locator('select[name=theme]').selectOption('dark');
        await frame.locator('select[name=language]').selectOption('ar');
        assert.equal(await previewArabic.isVisible(), true);
        assert.equal(await previewEnglish.isVisible(), false);
        await frame.locator('input[name=is24h]').check();
        assert.equal(await frame.locator('input[name=badge]').isChecked(), true);
        await frame.locator('input[name=morning]').fill('07:10');
        await frame.locator('input[name=evening]').fill('23:59');
        await frame.locator('input[name=fasting]').check();
        await textSize.press('End');
        await textSize.press('ArrowDown');
        const savedPreviewSizes = [await font(previewArabic), await font(previewEnglish)];
        await page.screenshot({path:path.join(screenshots,'text-size-live-rtl.png')});
        await page.evaluate(() => feedback(t('copied')));
        assert.equal(await page.locator('#status').textContent(), 'Copied with its reference');
        await frame.locator('#saveSettingsBtn').click();
        await page.locator('#panel').waitFor({state:'hidden'});
        await wait(page, () => document.documentElement.dir === 'rtl' && document.documentElement.dataset.theme === 'dark');
        const nightGlass = await glassStyles(page);
        for (const [index, style] of nightGlass.entries()) {
            assert.match(style.filter, /blur\(/);
            assert.match(style.fill, /rgba\(.+, 0\.29\)/);
            assert.notEqual(style.layers, dawnGlass[index].layers);
        }
        log('four translucent panels in dawn and night, with contrast-mode fallback');
        assert.equal(await page.locator('#status').isVisible(), false);
        assert.equal(await page.evaluate(async () => (await chrome.storage.local.get('prayerSettings')).prayerSettings.calculationMethod), 'Dubai');
        assert.equal(await font(page.locator('#arabicText')), savedPreviewSizes[0]);
        assert.equal(await page.locator('#englishText').isVisible(), false);
        assert.equal(await page.locator('#goalBadge').innerText(), '١ من ٨');
        assert.equal(await page.locator('#goalBadge').evaluate(node => getComputedStyle(node).direction), 'rtl');
        assert.equal(await page.evaluate(async () => (await chrome.storage.local.get('settings')).settings.fontSize), 24);
        log('Arabic-only default, bilingual English default, and live text sizing');
        assert.match(await page.locator('#location').innerText(), /^دبي،/);
        assert.equal(await page.locator('h1').innerText(), 'جنة الأحاديث');
        assert.match(await page.locator('#countdown').innerText(), /^[٠-٩]{2}:[٠-٩]{2}:[٠-٩]{2}$/);
        assert.equal(await page.locator('.timeline time').count(), 6);
        await page.evaluate(() => scrollTo(0, 0));
        await page.screenshot({path:path.join(screenshots,'night-rtl.png')});
        await page.setViewportSize({width:1280,height:800});
        await page.locator('#search').click();
        await page.getByRole('searchbox').fill('١٧');
        await page.locator('#panelContent .stack button').first().click();
        await wait(page, () => document.querySelector('#source').href.endsWith('riyadussalihin:17'));
        await checkContrast(page, 'Night');
        await page.screenshot({path:path.join(listing,'new-tab-ar.jpg'),quality:94,scale:'css'});
        await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
        await page.screenshot({path:path.join(listing,'new-tab-ar-dawn.jpg'),quality:94,scale:'css',animations:'disabled'});
        await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
        await page.setViewportSize({width:1512,height:771});
        const popup = await context.newPage();
        await popup.setViewportSize({width:366,height:600});
        await popup.goto(popupUrl);
        await popup.locator('#planner').waitFor();
        await popup.locator('.identity img').evaluate(img => img.decode());
        assert.equal(await popup.locator('html').getAttribute('dir'), 'rtl');
        assert.match(await popup.locator('#place').innerText(), /^دبي،/);
        assert.equal(await popup.locator('#agenda .prayer').count(), 5);
        assert.equal(await popup.locator('#agenda [aria-current=time]').count(), 1);
        await popup.screenshot({path:path.join(screenshots,'popup-night-rtl.png')});
        const originalDate = await popup.locator('#date').getAttribute('datetime');
        await popup.locator('#nextDay').press('Enter');
        assert.notEqual(await popup.locator('#date').getAttribute('datetime'), originalDate);
        assert.equal(await popup.locator('#agenda [aria-current=time]').count(), 0);
        await popup.locator('#prevDay').click();
        assert.equal(await popup.locator('#date').getAttribute('datetime'), originalDate);
        await popup.locator('#prevDay').click();
        await popup.locator('#today').click();
        assert.equal(await popup.locator('#date').getAttribute('datetime'), originalDate);
        await popup.locator('summary').click();
        await popup.locator('[data-duration=regular] [data-step="5"]').click();
        await popup.locator('[data-duration=friday] [data-step="-5"]').click();
        await wait(popup, async () => {
            const { prayerAgenda } = await chrome.storage.local.get('prayerAgenda');
            return prayerAgenda?.regular === 40 && prayerAgenda?.friday === 55;
        });
        await popup.reload();
        await popup.locator('summary').click();
        assert.match(await popup.locator('[data-duration=regular] output').innerText(), /٤٠/);
        await popup.locator('#mute').click();
        await wait(popup, () => document.querySelector('#mute').getAttribute('aria-pressed') === 'true');
        await popup.locator('#mute').click();
        await wait(popup, () => document.querySelector('#mute').getAttribute('aria-pressed') === 'false');
        log('toolbar popup, missing location, RTL agenda, day navigation, current row, planning duration persistence and mute');

        await page.locator('#settings').click();
        await frame.locator('#closeSettingsBtn').waitFor();
        await page.setViewportSize({width:1280,height:800});
        await page.screenshot({path:path.join(listing,'settings-ar.jpg'),quality:94,scale:'css'});
        await page.setViewportSize({width:1512,height:771});
        await frame.locator('select[name=language]').selectOption('en');
        await textSize.press('Home');
        assert.ok(await font(previewArabic) < originalArabicSize);
        await frame.locator('a[href="#reminderSettings"]').click();
        const saveRect = await frame.locator('#saveSettingsBtn').boundingBox();
        const closeRect = await frame.locator('#closeSettingsBtn').boundingBox();
        assert.equal(saveRect.y, closeRect.y);
        assert.ok(saveRect.y < 120);
        assert.equal(await page.locator('#panelHeader').isVisible(), false);
        await page.screenshot({path:path.join(screenshots,'settings-actions.png')});
        await frame.locator('#closeSettingsBtn').click();
        await page.locator('#panel').waitFor({state:'hidden'});
        assert.equal(await page.locator('html').getAttribute('lang'), 'ar');
        assert.equal(await font(page.locator('#arabicText')), savedPreviewSizes[0]);
        assert.equal(await page.locator('#englishText').isVisible(), false);
        await page.locator('#adhkar').click();
        await page.locator('.adhkar-card').first().waitFor();
        assert.equal(await page.locator('.adhkar-translation, .adhkar-source').count(), 0);
        assert.equal(await page.locator('.adhkar-count').first().textContent(), '٠ من ١');
        assert.equal(await page.locator('.adhkar-text').first().getAttribute('dir'), 'rtl');
        await page.screenshot({path:path.join(screenshots,'adhkar-ar.png')});
        const beforeAdhkarAr = page.viewportSize();
        await page.setViewportSize({width:1280,height:800});
        await page.screenshot({path:path.join(listing,'adhkar-ar.jpg'),quality:94,scale:'css'});
        await page.locator('#closePanel').click();
        await page.locator('#events').click();
        await page.locator('.event-list li').first().waitFor();
        await page.screenshot({path:path.join(listing,'events-ar.jpg'),quality:94,scale:'css'});
        await page.setViewportSize(beforeAdhkarAr);
        await page.locator('#closePanel').click();
        await page.locator('#settings').click();
        await frame.locator('input[name=showEnglish]').check();
        assert.equal(await previewEnglish.isVisible(), true);
        await frame.locator('select[name=language]').selectOption('en');
        await frame.locator('input[name=showArabic]').uncheck();
        await frame.locator('select[name=language]').selectOption('ar');
        assert.equal(await previewEnglish.isVisible(), true);
        await frame.locator('#saveSettingsBtn').click();
        await page.locator('#panel').waitFor({state:'hidden'});
        await page.locator('#englishText').waitFor();
        await page.locator('#adhkar').click();
        await page.locator('.adhkar-translation').first().waitFor();
        assert.equal(await page.locator('.adhkar-translation').first().getAttribute('dir'), 'ltr');
        const arabicSource = page.locator('.adhkar-source').first();
        assert.equal(await arabicSource.locator('p').isVisible(), false);
        await arabicSource.locator('summary').press('Enter');
        assert.equal(await arabicSource.locator('p').isVisible(), true);
        await page.locator('#closePanel').click();
        assert.equal(await font(page.locator('#englishText')), savedPreviewSizes[1]);
        const preferredTab = await context.newPage();
        await preferredTab.goto('chrome://newtab/');
        await preferredTab.locator('#reader[data-urn]').waitFor();
        assert.equal(await preferredTab.locator('#englishText').isVisible(), true);
        await preferredTab.close();
        await page.locator('#settings').click();
        await frame.locator('select[name=language]').selectOption('fr');
        assert.equal(await frame.getByRole('heading',{name:'Paramètres'}).count(), 1);
        await frame.locator('select[name=language]').selectOption('tr');
        assert.equal(await frame.getByRole('heading',{name:'Ayarlar'}).count(), 1);
        await frame.locator('select[name=language]').selectOption('en');
        assert.equal(await previewArabic.isVisible(), false);
        assert.equal(await previewEnglish.isVisible(), true);
        await frame.locator('input[name=showArabic]').check();
        await frame.locator('select[name=theme]').selectOption('light');
        await textSize.fill('16');
        await frame.locator('#saveSettingsBtn').click();
        await page.locator('#panel').waitFor({state:'hidden'});
        await wait(page, () => document.documentElement.dataset.theme === 'light');
        assert.equal(await page.locator('#arabicText').isVisible(), true);
        assert.equal(await page.locator('#englishText').isVisible(), true);
        log('saved text overrides stay separate per language and survive a new tab');
        await wait(popup, () => document.documentElement.dataset.theme === 'light' && document.documentElement.lang === 'en');
        assert.ok(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await popup.screenshot({path:path.join(screenshots,'popup-dawn.png')});
        const openedOptions = context.waitForEvent('page');
        await popup.locator('#settings').click();
        const fromPopup = await openedOptions;
        await fromPopup.waitForURL(base + '/options.html');
        await fromPopup.locator('#closeSettingsBtn').click();
        await fromPopup.waitForURL(base + '/newtab.html');
        await fromPopup.close();
        const openedGarden = context.waitForEvent('page');
        await popup.locator('#openGarden').click();
        const garden = await openedGarden;
        await garden.locator('#reader[data-urn]').waitFor();
        await garden.close();
        await popup.close();
        await page.locator('#search').click();
        await page.getByRole('searchbox').fill('١٤');
        await page.locator('#panelContent .stack button').first().click();
        await wait(page, () => document.querySelector('#source').href.endsWith(':14'));
        await page.evaluate(() => scrollTo(0, 0));
        assert.ok(await page.evaluate(() => {
            const reader = document.querySelector('#reader').getBoundingClientRect();
            const prayer = document.querySelector('#prayer').getBoundingClientRect();
            const dock = document.querySelector('.dock').getBoundingClientRect();
            return reader.right <= prayer.left && Math.abs(reader.top - prayer.top) < 1 &&
                Math.max(reader.bottom, prayer.bottom, dock.bottom) <= innerHeight;
        }));
        log('at 1512 x 771, full hadith 14, prayer controls and quick access fit together on desktop');
        await page.locator('#search').click();
        await page.getByRole('searchbox').fill('repentance a hundred times');
        await page.locator('#panelContent .stack button').first().click();
        await wait(page, () => document.querySelector('#source').href.endsWith(':14'));
        await page.locator('#search').click();
        await page.getByRole('searchbox').fill('الأَعْمَالُ بِالنِّيَّاتِ');
        await page.locator('#panelContent .stack button').first().waitFor();
        await page.locator('#closePanel').click();
        await page.locator('#collections').click();
        const book = page.getByLabel('Hadith collection');
        await book.selectOption('bukhari');
        await page.getByLabel('Section', { exact: true }).selectOption('2');
        await page.getByRole('button', { name: 'Use this book' }).click();
        await wait(page, () => document.querySelector('#readingSource').textContent.includes('Section 2'));
        await wait(page, () => document.querySelector('#source').href.includes('bukhari:'));
        await page.locator('#search').click();
        await page.getByLabel('Hadith collection').selectOption('muslim');
        await page.getByRole('searchbox').fill('1');
        await page.locator('#panelContent .stack button').first().click();
        await wait(page, () => document.querySelector('#source').href.endsWith('muslim:1'));
        const fromBook = await context.newPage();
        await fromBook.goto('chrome://newtab/');
        await wait(fromBook, () => document.querySelector('#source').href.includes('bukhari:'));
        assert.match(await fromBook.locator('#readingSource').innerText(), /Section 2/);
        assert.ok(await fromBook.evaluate(async () => {
            const source = document.querySelector('#reader').dataset.urn;
            return (await getCollection('bukhari')).find(row => row.urn === source).book === '2';
        }));
        await fromBook.close();
        await page.locator('#collections').click();
        await book.selectOption('muslim');
        await page.getByRole('button', { name: 'Use this book' }).click();
        await wait(page, () => document.querySelector('#readingSource').textContent === 'Sahih Muslim');
        await page.locator('#collections').click();
        await book.selectOption('riyadussalihin');
        await page.getByRole('button', { name: 'Use this book' }).click();
        await wait(page, () => document.querySelector('#readingSource').textContent === 'Riyad as-Salihin');
        log('Arabic and English search, exact reference, offline book/section preference, new tab and unrelated search result');
        await page.screenshot({path:path.join(screenshots,'dawn-desktop.png')});
        await page.setViewportSize({width:1280,height:800});
        await page.locator('#search').click();
        await page.getByRole('searchbox').fill('repentance a hundred times');
        await page.locator('#panelContent .stack button').first().click();
        await wait(page, () => document.querySelector('#source').href.endsWith('riyadussalihin:14'));
        await checkContrast(page, 'Dawn');
        await page.screenshot({path:path.join(listing,'new-tab-en.jpg'),quality:94,scale:'css'});
        await page.locator('#settings').click();
        await frame.locator('#closeSettingsBtn').waitFor();
        await page.screenshot({path:path.join(listing,'settings-en.jpg'),quality:94,scale:'css'});
        await frame.locator('#closeSettingsBtn').click();
        await page.locator('#panel').waitFor({state:'hidden'});
        await page.setViewportSize({width:390,height:844});
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.screenshot({path:path.join(screenshots,'dawn-narrow.png')});
        await page.setViewportSize({width:1440,height:900});
        log('GPS onboarding manual branch, country/city keyboard selection, Save, Dubai timetable, RTL, four locales and responsive themes');

        await page.locator('#adhkar').click();
        const morningCard = page.locator('.adhkar-card').first();
        const counter = morningCard.locator('.adhkar-counter');
        await counter.click();
        await morningCard.getByText('1 / 1', {exact:true}).waitFor();
        assert.equal(await counter.getAttribute('aria-disabled'), 'true');
        assert.match(await page.locator('.adhkar-overview bdi').innerText(), /^1 \/ /);
        await page.getByRole('button',{name:'Evening',exact:true}).click();
        await morningCard.getByText('0 / 1', {exact:true}).waitFor();
        await page.getByRole('button',{name:'Morning',exact:true}).click();
        await morningCard.getByText('1 / 1', {exact:true}).waitFor();
        await morningCard.getByRole('button',{name:'Reset',exact:true}).click();
        await morningCard.getByText('0 / 1', {exact:true}).waitFor();
        await page.screenshot({path:path.join(screenshots,'adhkar-en.png')});
        await page.setViewportSize({width:1280,height:800});
        await page.screenshot({path:path.join(listing,'adhkar-en.jpg'),quality:94,scale:'css'});
        await page.setViewportSize({width:320,height:700});
        assert.ok(await page.locator('.adhkar-scroll').evaluate(element => element.scrollWidth <= element.clientWidth));
        await page.setViewportSize({width:1440,height:900});
        await page.getByRole('button',{name:'My adhkar',exact:true}).click();
        await page.locator('#panelContent input[type=text]').fill('Personal reminder');
        await page.getByRole('button',{name:'Add',exact:true}).click();
        await page.getByText('Personal reminder',{exact:true}).waitFor();
        await page.getByRole('button',{name:'Remove',exact:true}).click();
        await page.getByText('Personal reminder',{exact:true}).waitFor({state:'detached'});
        await page.locator('#closePanel').click();
        await page.locator('#events').click();
        const groups = page.locator('.event-group');
        assert.equal(await groups.count(), 2);
        assert.equal(await groups.first().isVisible(), true);
        assert.equal(await groups.last().isVisible(), false);
        assert.ok(await groups.first().locator('h3').count() > 1);
        assert.equal(await groups.first().locator('.event-hijri').count(), await groups.first().locator('.event-gregorian').count());
        assert.match(await groups.first().locator('time').first().getAttribute('datetime'), /^\d{4}-\d{2}-\d{2}$/);
        assert.match(await groups.first().locator('.event-hijri').first().innerText(), /AH/);
        await page.setViewportSize({width:1280,height:800});
        await page.screenshot({path:path.join(listing,'events-en.jpg'),quality:94,scale:'css'});
        await page.setViewportSize({width:1440,height:900});
        await page.getByRole('button', {name:'Voluntary fasting'}).press('Enter');
        assert.equal(await groups.first().isVisible(), false);
        assert.equal(await groups.last().isVisible(), true);
        assert.equal(await groups.last().locator('h3').count(), 2);
        assert.ok(await groups.last().locator('.event-dates').count());
        await page.locator('.event-scroll').evaluate(region => { region.scrollTop = region.scrollHeight; });
        assert.ok((await page.locator('#closePanel').boundingBox()).y < 80);
        await page.getByRole('button', {name:'Upcoming occasions'}).click();
        await page.screenshot({path:path.join(screenshots,'hijri-events.png')});
        await page.locator('#closePanel').click();
        await page.locator('#links').click();
        await page.getByRole('heading',{name:'My website links'}).waitFor();
        await page.getByText(/Your links appear under Quick access/).waitFor();
        await page.getByRole('textbox',{name:'Website URL'}).fill('javascript:alert(1)');
        await page.getByRole('button',{name:'Add',exact:true}).click();
        await page.getByText('Enter a website address, for example sunnah.com.', {exact:true}).waitFor();
        await page.getByRole('textbox',{name:'Website URL'}).fill('sunnah.com');
        await page.getByRole('button',{name:'Add',exact:true}).click();
        await page.locator('#shortcuts a').waitFor();
        assert.equal(await page.locator('#shortcuts a').getAttribute('href'), 'https://sunnah.com/');
        assert.equal(await page.locator('#shortcuts a').innerText(), 'sunnah.com');
        assert.deepEqual(await page.evaluate(() => ['example.com/path','https://example.com','http://example.com','file:///tmp/item','https://name:secret@example.com'].map(websiteInputUrl)),
            ['https://example.com/path','https://example.com/','http://example.com/','','']);
        await page.locator('#closePanel').click();
        await page.locator('#whatsNew').click();
        await page.getByText(version,{exact:true}).waitFor();
        await page.locator('#closePanel').click();
        log('adhkar counter, custom adhkar, Hijri events, shortcuts and update notes');

        const options = await context.newPage();
        await options.goto(base + '/options.html');
        await options.locator('#saveSettingsBtn').click();
        await options.waitForURL(base + '/newtab.html');
        await options.close();
        const scheduled = await worker.evaluate(() => chrome.alarms.getAll());
        assert.ok(scheduled.some(a => a.name.startsWith('garden:prayer:fajr:')));
        const eveningIsAhead = await worker.evaluate(() => {
            const now = new Date();
            return reminderTime(23, 59, 'Asia/Dubai', now) > now;
        });
        assert.equal(scheduled.some(a => a.name.startsWith('garden:reminder:evening:')), eveningIsAhead);
        const badge = await worker.evaluate(async () => {
            const now = new Date();
            await updateBadge({settings:{ enabled:true, badge:true }, getNextPrayer: () => ({name:'asr', time:+now + 139 * 60000})}, now, 'ar');
            const badge = { text: await chrome.action.getBadgeText({}), title: await chrome.action.getTitle({}) };
            await schedule();
            return badge;
        });
        assert.equal(badge.text, '2h19');
        assert.match(badge.title, /العصر.*١٩/);
        assert.ok(await worker.evaluate(() => chrome.action.getBadgeText({})));
        const audioStatus = () => page.evaluate(async () => (await chrome.runtime.sendMessage({action:'audioStatus'})).value);
        const schedule = async name => worker.evaluate(async name => {
            const when = Date.now()+1500;
            await chrome.alarms.create(`garden:prayer:${name}:${when}`, {when});
        }, name);
        const checkAudio = async (prayer, voice) => {
            await schedule(prayer);
            await wait(page, async arg => {
                const s = (await chrome.runtime.sendMessage({action:'audioStatus'})).value;
                return s?.playing && s.prayer === arg[0] && s.voice === arg[1] && s.time > 0;
            }, [prayer,voice]);
        };
        await checkAudio('fajr','fajr');
        await page.locator('#stopAdhan').click();
        assert.equal((await audioStatus()).playing, false);
        await checkAudio('dhuhr','default');
        await page.locator('#mute30').click();
        await wait(page, async () => !(await chrome.runtime.sendMessage({action:'audioStatus'})).value?.playing);
        await schedule('isha');
        await wait(page, async () => ((await chrome.storage.local.get('firedAlarms')).firedAlarms || []).some(name => name.startsWith('garden:prayer:isha:')));
        assert.equal((await audioStatus()).playing, false);
        const zero = await page.evaluate(async () => chrome.runtime.sendMessage({action:'testAdhan', prayer:'fajr', prefs:{prayerVolume:{fajr:0}}}));
        assert.equal(zero.value.volume, 0);
        await page.locator('#stopAdhan').click();
        const chosen = await page.evaluate(async () => chrome.runtime.sendMessage({action:'testAdhan', prayer:'dhuhr', prefs:{voices:{dhuhr:'commons'}}}));
        assert.equal(chosen.value.voice, 'commons');
        await page.locator('#stopAdhan').click();
        await page.locator('#settings').click();
        await frame.locator('#upload').setInputFiles(path.join(pkg,'audio/azan-classic.ogg'));
        const voiceSelect = frame.locator(".rule[data-prayer=dhuhr] select");
        await voiceSelect.locator("option").filter({hasText:'azan-classic.ogg'}).waitFor({state:'attached'});
        await voiceSelect.selectOption({label:'azan-classic.ogg'});
        await frame.locator(".rule[data-prayer=dhuhr] button").click();
        await wait(page, async () => {
            const s = (await chrome.runtime.sendMessage({action:'audioStatus'})).value;
            return s?.playing && /^[0-9a-f-]{36}$/.test(s.voice);
        });
        await frame.locator('#stopPreview').click();
        await frame.locator('#saveSettingsBtn').click();
        await page.locator('#panel').waitFor({state:'hidden'});
        log('custom upload and alternative recording playback');
        log('standalone settings redirect, real alarms and audio progression for Fajr and Dhuhr, stop, temporary mute, volume zero, badge and adhkar scheduling');
        for (const granted of [false, true]) {
            const geo = await context.newPage();
            await worker.evaluate(() => chrome.storage.local.remove(['gpsOnboardingSeen','prayerSettings']));
            const cdp = await context.newCDPSession(geo);
            await cdp.send('Browser.setPermission', {permission:{name:'geolocation'}, setting:granted ? 'granted' : 'denied', origin:base});
            await cdp.send('Emulation.setGeolocationOverride', {latitude:25.2,longitude:55.27,accuracy:25});
            await geo.goto(base + '/options.html');
            await geo.locator('#allowGPS').click();
            await geo.locator('#onboarding').waitFor({state:'hidden'});
            if (granted) {
                assert.match(await geo.locator('#locationName').innerText(), /Dubai, United Arab Emirates/);
                assert.match(await geo.locator('#effectiveMethod').innerText(), /Dubai/);
                await geo.locator('#saveSettingsBtn').click();
                await geo.waitForURL(base+'/newtab.html');
                await wait(geo, async () => (await chrome.storage.local.get('prayerSettings')).prayerSettings.timeZone === 'Asia/Dubai');
                await geo.locator('#settings').click();
                const panel = geo.frameLocator('#panelContent iframe');
                const location = panel.locator('#locationName');
                const placeMethod = panel.locator('select[name=calculationMethod]');
                await panel.locator('#country').fill('Egypt');
                await panel.getByRole('option', {name:'Egypt',exact:true}).click();
                await panel.locator('#city').fill('Cairo');
                await panel.getByRole('option', {name:/^Cairo/}).first().click();
                assert.match(await location.innerText(), /Cairo, Egypt/);
                assert.match(await panel.locator('#effectiveMethod').innerText(), /Egyptian/);
                await placeMethod.selectOption('Karachi');
                await cdp.send('Emulation.setGeolocationOverride', {latitude:21.4225,longitude:39.8262,accuracy:25});
                await panel.locator('#gpsButton').click();
                await panel.getByText(/Makkah|Mecca/i).first().waitFor();
                assert.equal(await placeMethod.inputValue(), 'Karachi');
                await placeMethod.selectOption('auto');
                assert.match(await panel.locator('#effectiveMethod').innerText(), /Umm al-Qura/);
                await panel.locator('#saveSettingsBtn').click();
                await geo.locator('#panel').waitFor({state:'hidden'});
                const saved = await geo.evaluate(async () => (await chrome.storage.local.get('prayerSettings')).prayerSettings);
                assert.equal(saved.locationMode, 'auto');
                assert.equal(saved.locationData.code, 'SA');
                assert.equal(saved.latitude, 21.4225);
                assert.equal(saved.calculationMethod, 'UmmAlQura');
            } else {
                assert.match(await geo.locator('#locationStatus').innerText(), /Location unavailable/);
                await geo.locator('#countryChoices').waitFor();
            }
            await geo.close();
        }
        log('native Chrome geolocation API grant and denial with emulated coordinates, offline city lookup, manual-to-current switch, override and regional defaults');
        await page.close();
        // Drain any foreground-rotation request before resetting the migration fixture.
        await worker.evaluate(() => readingQueue);
        await worker.evaluate(() => chrome.storage.local.set({
            prayerSettings:{latitude:25.2048,longitude:55.2708,locationName:'Legacy Dubai',badge:true},
            currentIndex:4,favorites:[1],userStats:{dailyGoal:7,todaysProgress:3,currentStreak:4,lastReadDate:new Date().toISOString()}
        }));
        await worker.evaluate(() => chrome.storage.local.remove('reader'));
        const upgrade = await context.newPage();
        await upgrade.goto(base + '/newtab.html');
        await upgrade.locator('#reader[data-urn]').waitFor();
        const upgraded = await worker.evaluate(async () => {
            const {reader} = await chrome.storage.local.get('reader');
            return reader;
        });
        assert.equal(upgraded.dailyGoal,7);
        assert.equal(upgraded.legacyStats.streak,4);
        assert.deepEqual(upgraded.favorites,['1700010']);
        assert.match(await upgrade.locator('#location').innerText(), /Legacy Dubai/);
        await upgrade.locator('#goal').click();
        assert.equal(await upgrade.locator('#readingProgress').innerText(), '0 / 7');
        const devtools = await context.newCDPSession(upgrade);
        const targets = (await devtools.send('Target.getTargets')).targetInfos;
        const service = targets.find(target => target.type === 'service_worker' && target.url.startsWith(base));
        assert.ok(service);
        const stopped = await devtools.send('Target.closeTarget',{targetId:service.targetId});
        assert.equal(stopped.success, true);
        await wait(upgrade, async () => (await chrome.runtime.sendMessage({action:'reschedule'}).catch(()=>null))?.ok);
        const resumed = context.serviceWorkers().find(isGardenWorker);
        assert.ok(resumed);
        assert.ok((await resumed.evaluate(() => chrome.alarms.getAll())).some(a => a.name.startsWith('garden:prayer:fajr:')));
        log('legacy favorite, streak, goal and timezone migration, plus schedule across worker restart');
        const browserLocale = async (file, locale, expected) => {
            const surface = await context.newPage();
            await surface.addInitScript(value => {
                if (chrome.i18n) chrome.i18n.getUILanguage = () => value;
            }, locale);
            await surface.goto(base + '/' + file);
            await wait(surface, language => document.documentElement.lang === language, expected);
            assert.equal(await surface.locator('html').getAttribute('dir'), expected === 'ar' ? 'rtl' : 'ltr');
            return surface;
        };
        await resumed.evaluate(() => chrome.storage.local.set({ settings: {}, gpsOnboardingSeen: true }));
        const arabicDefault = await browserLocale('newtab.html', 'ar-AE', 'ar');
        await arabicDefault.locator('#reader[data-urn]').waitFor();
        assert.equal(await arabicDefault.locator('#englishText').isVisible(), false);
        const arabicSettings = await browserLocale('options.html', 'ar-AE', 'ar');
        assert.equal(await arabicSettings.locator('select[name=language]').inputValue(), 'ar');
        await arabicSettings.close();
        const arabicPopup = await browserLocale('popup.html', 'ar-AE', 'ar');
        await arabicPopup.locator('#planner').waitFor();
        await arabicPopup.close();
        await arabicDefault.close();
        const unsupported = await browserLocale('newtab.html', 'de-DE', 'en');
        await unsupported.locator('#reader[data-urn]').waitFor();
        assert.equal(await unsupported.locator('#englishText').isVisible(), true);
        await unsupported.close();
        await resumed.evaluate(async () => {
            const { prayerSettings } = await chrome.storage.local.get('prayerSettings');
            await chrome.storage.local.set({ settings: { language: 'en' }, prayerSettings: { ...prayerSettings, badge: false } });
        });
        const savedEnglish = await browserLocale('newtab.html', 'ar-AE', 'en');
        await savedEnglish.locator('#reader[data-urn]').waitFor();
        assert.equal(await savedEnglish.locator('#englishText').isVisible(), true);
        await savedEnglish.close();
        const savedSettings = await browserLocale('options.html', 'ar-AE', 'en');
        assert.equal(await savedSettings.locator('input[name=badge]').isChecked(), false);
        await savedSettings.close();
        log('fresh English Chrome, emulated Arabic across all surfaces, unsupported locale fallback, and saved language and badge preferences');
        assert.deepEqual(errors, []);
    } finally {
        await session.close();
        await fs.rm(profile, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
