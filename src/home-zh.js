// Nest UK – Traditional Chinese homepage at /zh.
// The homepage is one static file (public/index.html) whose language is switched in the browser, so Google only ever
// indexed it in English (/?lang=zh had canonical "/"). /zh serves the same file with a Chinese <head> (title,
// description, canonical, hreflang, Open Graph); the page script sees the /zh path and starts in Chinese.

const SITE = 'https://nestuk.co.uk';
const TITLE = 'Nest UK｜輸入英國地址，即查治安、水浸風險及學校';
const DESC = '輸入英格蘭、威爾斯或北愛爾蘭任何地址或郵編，在地圖上即睇附近罪案、水浸風險、學校、車站、道路、商店及運動設施，最多三個地址並排比較。租樓買樓前必查。';

const escAttr = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// Pure string rewrite of index.html (no HTMLRewriter, so it can be tested in Node).
export function toZhHome(html) {
  const t = escAttr(TITLE), d = escAttr(DESC);
  return html
    .replace('<html lang="en">', '<html lang="zh-HK">')
    .replace(/<title>[^<]*<\/title>/, '<title>' + t + '</title>')
    .replace(/<meta name="description" content="[^"]*">/, '<meta name="description" content="' + d + '">')
    .replace('<link rel="canonical" href="' + SITE + '/">', '<link rel="canonical" href="' + SITE + '/zh">')
    .replace(/<meta property="og:title" content="[^"]*">/, '<meta property="og:title" content="' + t + '">')
    .replace(/<meta property="og:description" content="[^"]*">/, '<meta property="og:description" content="' + d + '">')
    .replace('<meta property="og:url" content="' + SITE + '/">', '<meta property="og:url" content="' + SITE + '/zh">')
    .replace('<meta property="og:locale" content="en_GB">', '<meta property="og:locale" content="zh_HK">')
    .replace('<meta property="og:locale:alternate" content="zh_HK">', '<meta property="og:locale:alternate" content="en_GB">')
    .replace(/<meta name="twitter:title" content="[^"]*">/, '<meta name="twitter:title" content="' + t + '">')
    .replace(/<meta name="twitter:description" content="[^"]*">/, '<meta name="twitter:description" content="' + d + '">');
}

export async function zhHome(request, env, url) {
  if (url.pathname !== '/zh') return Response.redirect(new URL('/zh' + url.search, url).toString(), 301);   // /zh/ → /zh
  const res = await env.ASSETS.fetch(new Request(new URL('/', url)));   // no conditional headers: always the full file
  if (!res.ok || !(res.headers.get('content-type') || '').includes('text/html')) return res;
  const body = toZhHome(await res.text());
  const headers = new Headers(res.headers);
  headers.delete('content-length'); headers.delete('etag');
  headers.set('content-type', 'text/html; charset=utf-8');
  return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers });
}
