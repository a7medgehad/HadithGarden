import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const copy = JSON.parse(await readFile(join(root, 'site/copy.json'), 'utf8'));
const preview = process.argv.includes('--preview');
const site = new URL(preview ? 'https://hadith-garden.example/' : process.env.SITE_URL || 'invalid:');
if (site.protocol !== 'https:' || site.username || site.password || site.hash || site.search || (!preview && site.hostname.endsWith('.example'))) {
    throw new Error('Provide a public HTTPS SITE_URL without a query string or fragment, or use --preview.');
}
if (!site.pathname.endsWith('/')) site.pathname += '/';
const store = process.env.STORE_URL ? new URL(process.env.STORE_URL) : null;
const pendingUpdate = process.env.STORE_UPDATE_PENDING === 'true';
if (store && (store.origin !== 'https://chromewebstore.google.com' || store.username || store.password ||
    !/^\/detail\/(?:[\w-]+\/)?[a-p]{32}\/?$/.test(store.pathname) || store.search || store.hash)) {
    throw new Error('STORE_URL must be the public Chrome Web Store detail URL without query parameters.');
}
const target = resolve(root, 'dist', preview ? 'hadith-garden-site-preview' : 'hadith-garden-site');
const absolute = path => new URL(path, site).href;
const esc = str => String(str).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const meta = (property, value) => `<meta property="${property}" content="${esc(value)}">`;
const link = (href, label, attributes = '') => `<a href="${esc(href)}" ${attributes}>${esc(label)}</a>`;
const pathFor = (lang, page = '') => (lang === 'ar' ? 'ar/' : '') + page;
const support = 'https://github.com/a7medgehad/HadithGarden/issues';
const routes = [];

for (const [lang, c] of Object.entries(copy)) {
    const other = lang === 'en' ? 'ar' : 'en';
    for (const page of ['', 'privacy/']) {
        const route = pathFor(lang, page);
        routes.push(route);
        const prefix = '../'.repeat(route.split('/').filter(Boolean).length);
        const path = (file = '') => prefix + (file || './');
        const title = page ? c.privacyTitle : c.title;
        const description = page ? c.privacyInfo[0] : c.description;
        const url = absolute(route);
        const schema = {
            '@context': 'https://schema.org',
            '@type': 'WebPage', name: title, description, url, inLanguage: lang,
            ...(!page && { about: { '@type': 'SoftwareApplication', name: c.brand,
                applicationCategory: 'BrowserApplication', ...(store && !preview && { installUrl: store.href }) } })
        };
        const alternates = ['en', 'ar', 'x-default'].map(code =>
            `<link rel="alternate" hreflang="${code}" href="${esc(absolute(pathFor(code, page)))}">`).join('\n');
        const main = page
            ? `<main class="privacy"><h1>${esc(title)}</h1>${c.privacyInfo.map(line => `<p>${esc(line)}</p>`).join('')}
                ${link(path(pathFor(lang)), c.home)}</main>`
            : `<main><section class="hero" aria-labelledby="headline"><div>
                <p class="eyebrow">${esc(c.eyebrow)}</p><h1 id="headline">${esc(c.heading)}</h1><p class="intro">${esc(c.intro)}</p>
                ${!preview && store ? link(store.href, c.install, 'class="install"') : `<p class="pending">${esc(c.pending)}</p>`}
                ${!preview && store && pendingUpdate ? `<p class="release-note">${esc(c.pendingUpdate)}</p>` : ''}
                </div></section><section class="feature-section" aria-labelledby="features"><h2 id="features">${esc(c.featuresLabel)}</h2><div class="features">
                ${c.features.map(([name, body]) => `<article><h3>${esc(name)}</h3><p>${esc(body)}</p></article>`).join('')}
                </div></section><section class="faq" aria-labelledby="faq"><h2 id="faq">${esc(c.faqTitle)}</h2>
                ${c.faq.map(([question, answer]) => `<article><h3>${esc(question)}</h3><p>${esc(answer)}</p></article>`).join('')}
                </section></main>`;
        await mkdir(join(target, route), { recursive: true });
        await writeFile(join(target, route, 'index.html'), `<!doctype html>
<html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${preview ? '<meta name="robots" content="noindex">' : ''}
<link rel="canonical" href="${esc(url)}">
${alternates}
${meta('og:type', 'website')}
${meta('og:title', title)}
${meta('og:description', description)}
${meta('og:url', url)}
${meta('og:image', absolute('share.jpg'))}
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="${path('icon.png')}">
<link rel="stylesheet" href="${path('site.css')}">
<script type="application/ld+json">${JSON.stringify(schema).replace(/</g, '\\u003c')}</script>
</head>
<body>
<header>${link(path(pathFor(lang)), c.brand, 'class="brand"')} ${link(path(pathFor(other, page)), other === 'ar' ? 'العربية' : 'English', `hreflang="${other}" lang="${other}"`)}</header>
${main}
<footer>${link(path(pathFor(lang, 'privacy/')), c.privacy)} ${link(support, c.contact)}</footer>
</body></html>\n`);
    }
}

await writeFile(join(target, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${routes.map(route => `  <url><loc>${esc(absolute(route))}</loc></url>`).join('\n')}
</urlset>\n`);
await writeFile(join(target, 'robots.txt'), preview ? 'User-agent: *\nDisallow: /\n' :
    `User-agent: *\nAllow: /\nSitemap: ${absolute('sitemap.xml')}\n`);
await cp(join(root, 'site/site.css'), join(target, 'site.css'));
await cp(join(root, 'assets/garden-dawn.webp'), join(target, 'garden.webp'));
await cp(join(root, 'site/share.jpg'), join(target, 'share.jpg'));
await cp(join(root, 'icons/icon-128.png'), join(target, 'icon.png'));
await cp(join(root, 'assets/fonts/noto-naskh-arabic.woff2'), join(target, 'naskh.woff2'));
await mkdir(join(target, 'font-license'), { recursive: true });
await cp(join(root, 'assets/fonts/noto-naskh-OFL.txt'), join(target, 'font-license/noto-naskh-OFL.txt'));
console.log(target);
