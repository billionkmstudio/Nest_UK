// Tests for the Chinese homepage at /zh (src/home-zh.js) using the real public/index.html. No network.
import fs from 'node:fs';
import worker from '../src/worker.js';
import { toZhHome } from '../src/home-zh.js';
import { sitemapXml } from '../src/seo.js';

let fails = 0; const check = (n, ok, x) => { if (!ok) fails++; console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok ? '' : ' -> ' + JSON.stringify(x))); };
const en = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const zh = toZhHome(en);

check('en homepage has hreflang trio', en.includes('hreflang="en-GB" href="https://nestuk.co.uk/"') && en.includes('hreflang="zh-HK" href="https://nestuk.co.uk/zh"') && en.includes('hreflang="x-default"'));
check('zh: html lang', zh.includes('<html lang="zh-HK">'));
check('zh: canonical /zh', zh.includes('<link rel="canonical" href="https://nestuk.co.uk/zh">') && !zh.includes('<link rel="canonical" href="https://nestuk.co.uk/">'));
check('zh: Chinese title', /<title>Nest UK｜輸入英國地址/.test(zh));
check('zh: Chinese description', /<meta name="description" content="輸入英格蘭/.test(zh));
check('zh: og url + locale', zh.includes('og:url" content="https://nestuk.co.uk/zh"') && zh.includes('og:locale" content="zh_HK"') && zh.includes('og:locale:alternate" content="en_GB"'));
check('zh: twitter title', /twitter:title" content="Nest UK｜/.test(zh));
check('zh: hreflang kept', zh.includes('hreflang="zh-HK" href="https://nestuk.co.uk/zh"'));
check('zh: nothing else changed in size much', Math.abs(zh.length - en.length) < 1000, zh.length - en.length);

const env = { ASSETS: { fetch: async (req) => new URL(req.url).pathname === '/' ? new Response(en, { headers: { 'content-type': 'text/html; charset=utf-8', etag: '"x"' } }) : new Response('nf', { status: 404 }) } };
const r = await worker.fetch(new Request('https://nestuk.co.uk/zh'), env, { waitUntil() {} });
const body = await r.text();
check('worker /zh: 200 Chinese html', r.status === 200 && body.includes('<html lang="zh-HK">'), r.status);
check('worker /zh: security headers, no stale etag', r.headers.get('x-frame-options') === 'SAMEORIGIN' && !r.headers.get('etag'));
const r2 = await worker.fetch(new Request('https://nestuk.co.uk/zh/?q=x'), env, { waitUntil() {} });
check('worker /zh/ redirects to /zh', r2.status === 301 && r2.headers.get('location') === 'https://nestuk.co.uk/zh?q=x', [r2.status, r2.headers.get('location')]);

const D = { county: 'surrey', countyName: 'Surrey', built: '2026-11-22', ranked: [] };
const sm = sitemapXml([D]);
check('sitemap: /zh listed with alternates', sm.includes('<loc>https://nestuk.co.uk/zh</loc><lastmod>2026-11-22</lastmod><xhtml:link'));

console.log(fails ? fails + ' FAILED' : 'all passed'); process.exit(fails ? 1 : 0);
