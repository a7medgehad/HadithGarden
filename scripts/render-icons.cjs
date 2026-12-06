const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { chromium } = require(process.env.HADITH_PLAYWRIGHT || 'playwright');

async function renderIcons() {
    const icons = path.resolve(__dirname, '..', 'icons');
    const browser = await chromium.launch({ executablePath: process.env.HADITH_GOOGLE_CHROME });
    try {
        const page = await browser.newPage({ viewport: { width: 128, height: 128 }, deviceScaleFactor: 1 });
        for (const size of [16, 24, 32, 48, 128]) {
            const source = size < 48 ? 'logo-small.svg' : 'logo.svg';
            await page.goto(pathToFileURL(path.join(icons, source)).href);
            await page.locator('svg').evaluate((svg, size) => {
                svg.setAttribute('width', size);
                svg.setAttribute('height', size);
                if (size === 128) svg.setAttribute('viewBox', '-17.3333 -17.3333 162.6667 162.6667');
            }, size);
            await page.locator('svg').screenshot({ path: path.join(icons, `icon-${size}.png`), omitBackground: true });
        }
    } finally {
        await browser.close();
    }
}

renderIcons().catch(error => { console.error(error); process.exitCode = 1; });
