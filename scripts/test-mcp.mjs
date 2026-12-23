// Tests for the MCP server (/mcp) with stubbed upstreams and caches (no network). Uses the real school tiles.
import fs from 'node:fs';
import vm from 'node:vm';
import worker from '../src/worker.js';
import { scoreCrime, monthList } from '../src/crime-score.js';
import { buildRents, toMonth } from './build-rents.mjs';

let fails = 0; const check = (n, ok, x) => { if (!ok) fails++; console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok ? '' : ' -> ' + JSON.stringify(x))); };

/* ---------- the score matches the site's own code ---------- */
const html = fs.readFileSync('public/index.html', 'utf8');
const core = html.slice(html.indexOf('/*CORE:START*/'), html.indexOf('/* ---------- flood ---------- */'));
const site = vm.runInNewContext(core + '\n;({ analyse, CATS })', {});
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const months = monthList('2026-10', 12), kinds = Object.keys(site.CATS);
let same = true, detail = null;
for (let t = 0; t < 60; t++) {
  const raw = {}, size = [3, 40, 300][t % 3];
  for (const m of months) raw[m] = rnd() < .08 ? null : Array.from({ length: Math.floor(size * (rnd() < .1 ? .05 : .7 + rnd() * .6)) }, () => ({ c: kinds[Math.floor(rnd() * kinds.length)], la: 51.3 + (rnd() - .5) * .014, ln: -.7 + (rnd() - .5) * .022, s: '' }));
  const a = site.analyse({ geo: { lat: 51.3, lng: -.7 }, months, raw, capped: true }, 600, 'balanced'), b = scoreCrime(51.3, -.7, months, raw, 600);
  if (!a !== !b) { same = false; detail = [t, !!a, !!b]; continue; }
  if (!a) continue;
  const A = [a.overall, a.total, a.effMonths, a.failedMonths, ...['home', 'vehicle', 'person', 'nuisance'].flatMap(g => [a.groups[g].count, a.groups[g].score])];
  const B = [b.score, b.total, b.monthsUsed, b.monthsFailed, ...['home', 'vehicle', 'person', 'nuisance'].flatMap(g => [b.groups[g].count, b.groups[g].score])];
  if (A.join() !== B.join()) { same = false; detail = [t, A, B]; }
}
check('crime score equals the site on 60 random areas', same, detail);

/* ---------- stubs ---------- */
const store = new Map(); let calls = [], down = '', pending = [];
globalThis.caches = { default: { async match(r) { const v = store.get(r.url); return v && v.clone(); }, async put(r, v) { store.set(r.url, v); } } };
const J = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
const pc = (postcode, lat, lng, d, c, lad, country = 'England') => ({ postcode, latitude: lat, longitude: lng, admin_district: d, admin_county: c, country, codes: { admin_district: lad } });
const PC = { 'GU1 3UW': pc('GU1 3UW', 51.2362, -.5704, 'Guildford', 'Surrey', 'E07000209'), 'M1 1AE': pc('M1 1AE', 53.4808, -2.2426, 'Manchester', null, 'E08000003'), 'EH1 1YZ': pc('EH1 1YZ', 55.9533, -3.1883, 'City of Edinburgh', null, 'S12000036', 'Scotland') };
const pl = (name_1, local_type, county_unitary, district_borough, region, outcode, latitude, longitude) => ({ name_1, local_type, county_unitary, district_borough, region, country: 'England', outcode, latitude, longitude });
const PL = {
  camberley: [pl('Camberley', 'Town', 'Surrey', 'Surrey Heath', 'South East', 'GU15', 51.33936, -.74377)],
  richmond: [pl('Richmond', 'Town', 'North Yorkshire', null, 'Yorkshire and the Humber', 'DL10', 54.4041, -1.7373), pl('Richmond', 'Suburban Area', null, 'Sheffield', 'Yorkshire and the Humber', 'S13', 53.3643, -1.4026), pl("Richmond's Green", 'Hamlet', 'Essex', 'Uttlesford', 'Eastern', 'CM6', 51.9364, .3598), pl('Richmond upon Thames', 'Other Settlement', 'Greater London', 'Richmond upon Thames', 'London', 'TW9', 51.4596, -.3064)],
};
globalThis.fetch = async u => {
  u = new URL(String(u)); calls.push(u.href);
  if (down && u.host.includes(down)) return J({}, 500);
  if (u.host === 'api.postcodes.io') {
    const p = decodeURIComponent(u.pathname);
    if (p === '/places') return J({ result: PL[u.searchParams.get('q').toLowerCase()] || [] });
    if (p === '/postcodes') return J({ result: [pc('X', 0, 0, 'Surrey Heath', 'Surrey', 'E07000214')] });
    if (p === '/outcodes/GU15') return J({ result: { outcode: 'GU15', latitude: 51.3357, longitude: -.7368, admin_district: ['Bracknell Forest', 'Surrey Heath'] } });
    const r = PC[p.replace('/postcodes/', '')]; return r ? J({ result: r }) : J({ error: 'x' }, 404);
  }
  if (u.pathname.includes('crime-last-updated')) return J({ date: '2026-10-01' });
  if (u.pathname.includes('crimes-street')) return J(Array.from({ length: 20 }, (_, i) => ({ category: i % 2 ? 'burglary' : 'violent-crime', location: { latitude: '51.2363', longitude: '-0.5705', street: { name: 'x' } } })));
  if (u.host === 'landregistry.data.gov.uk') return u.pathname.includes('2026-10') ? J({ result: { primaryTopic: { refMonth: '2026-10', averagePrice: 512345.6, averagePriceDetached: 900000, percentageAnnualChange: 1.2 } } }) : J({}, 404);
  return J({}, 404);
};
let rents = null; const points = [];
const env = {
  EVENTS: { writeDataPoint: p => points.push(p) },
  ASSETS: { async fetch(r) { const p = 'public' + new URL(r.url).pathname; if (p.endsWith('rents.json')) return rents ? J(rents) : J({}, 404); return fs.existsSync(p) ? new Response(fs.readFileSync(p)) : J({}, 404); } },
};
const http = async (body, headers = {}, init = {}) => {
  pending = [];
  const r = await worker.fetch(new Request('https://nestuk.co.uk/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body), ...init }), env, { waitUntil: p => pending.push(p) });
  await Promise.all(pending);
  const t = await r.text(); return { s: r.status, h: r.headers, j: t ? JSON.parse(t) : null };
};
const rpc = (method, params = {}, h) => http({ jsonrpc: '2.0', id: 1, method, params }, h);
const look = async place => (await rpc('tools/call', { name: 'area_summary', arguments: { place } })).j.result;

/* ---------- the tool ---------- */
let x = await look('gu1 3uw'); let d = x.structuredContent;
check('postcode found', !x.isError && d.place === 'GU1 3UW' && d.council === 'Guildford, Surrey', x);
check('crime: 12 months, 240 a year', d.crime.crimesPerYear === 240 && d.crime.period === '2025-11 to 2026-10' && d.crime.monthsUsed === 12, d.crime);
check('schools: real tiles agree with the published Guildford page', d.schools.nearestStatePrimary[0].name === 'Pewley Down Infant School' && d.schools.statePrimaryWithin1Mile === 4, d.schools);
check('house price: newest published month', d.housePrices.averagePrice === 512346 && d.housePrices.month === '2026-10', d.housePrices);
check('rent not loaded: says so and links to ONS', d.rent.available === false && d.rent.onsPage.endsWith('/E07000209/'), d.rent);
check('text block is the same JSON', JSON.stringify(d) === x.content[0].text);
check('under the free plan limit of 50 upstream calls', calls.length < 50, calls.length);
calls = []; await look('GU1 3UW');
check('repeat lookup only asks for the postcode', calls.length === 1, calls);
rents = { v: 1, month: '2026-11', areas: { E07000209: { n: 'Guildford', r: [1500, 1000, 1300, 1700, 2200], a: 5.5 } } };
d = (await look('GU1 3UW')).structuredContent;
check('rent loaded', d.rent.averageMonthlyRent === 1500 && d.rent.byBedrooms.bed4plus === 2200, d.rent);
d = (await look('GU15')).structuredContent; check('outcode', d.council === 'Surrey Heath, Surrey' && d.caveats.some(c => c.includes('centre of GU15')), d);
d = (await look('Camberley')).structuredContent; check('place name', d.place === 'Camberley, Surrey Heath, Surrey' && d.fullReport.includes('q=Camberley%2C+Surrey'), d);
x = await look('Richmond'); check('ambiguous name lists choices, London one included', x.isError && /Sheffield/.test(x.content[0].text) && /upon Thames/.test(x.content[0].text), x);
d = (await look('Richmond, North Yorkshire')).structuredContent; check('qualified name', d && d.place === 'Richmond, North Yorkshire', d);
x = await look('Nowhereville'); check('unknown place', x.isError, x);
x = await look('GU9 9ZZ'); check('unknown postcode', x.isError && /not found/.test(x.content[0].text), x);
d = (await look('M1 1AE')).structuredContent; check('Greater Manchester: no crime figure', d.crime.available === false && d.schools.available, d.crime);
d = (await look('EH1 1YZ')).structuredContent; check('Scotland: no crime, schools or rent', !d.crime.available && !d.schools.available && !d.rent.available, d);
for (const k of [...store.keys()]) if (k.includes('/mcp/')) store.delete(k);
down = 'police.uk'; d = (await look('GU1 3UW')).structuredContent;
check('police.uk down: other sections still answer', !d.crime.available && d.schools.available && d.housePrices.available, d);
check('failure is not cached', ![...store.keys()].some(k => k.includes('/mcp/crime'))); down = '';
x = (await rpc('tools/call', { name: 'area_summary', arguments: {} })).j.result; check('missing argument', x.isError, x);
check('usage count holds no place', points.length > 5 && !/GU1|camberley|richmond/i.test(JSON.stringify(points)), points);

/* ---------- protocol ---------- */
let r = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Claude AI', version: '1' } });
check('legacy initialize echoes the version', r.j.result.protocolVersion === '2025-06-18' && r.j.result.serverInfo.name === 'nest-uk' && !r.h.get('mcp-session-id'), r);
r = await rpc('initialize', { protocolVersion: '1999-01-01' }); check('unknown legacy version: offers the newest', r.j.result.protocolVersion === '2025-11-25', r);
r = await http({ jsonrpc: '2.0', method: 'notifications/initialized' }); check('notification: 202, no body', r.s === 202 && r.j === null, r);
r = await rpc('tools/list'); check('legacy tools/list', r.j.result.tools.length === 1 && !('resultType' in r.j.result), r);
const V = '2026-07-28', M = { _meta: { 'io.modelcontextprotocol/protocolVersion': V, 'io.modelcontextprotocol/clientCapabilities': {} } };
r = await rpc('server/discover', M, { 'MCP-Protocol-Version': V, 'Mcp-Method': 'server/discover' });
check('modern discover', r.j.result.resultType === 'complete' && r.j.result.supportedVersions[0] === V, r);
r = await rpc('tools/call', { ...M, name: 'area_summary', arguments: { place: 'GU1 3UW' } }, { 'MCP-Protocol-Version': V, 'Mcp-Method': 'tools/call', 'Mcp-Name': 'area_summary' });
check('modern call', r.s === 200 && r.j.result.structuredContent.place === 'GU1 3UW', r);
r = await rpc('tools/call', { ...M, name: 'area_summary' }, { 'MCP-Protocol-Version': V, 'Mcp-Method': 'tools/call', 'Mcp-Name': 'other' }); check('header mismatch: 400 -32020', r.s === 400 && r.j.error.code === -32020, r);
r = await rpc('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } }, { 'MCP-Protocol-Version': '1900-01-01', 'Mcp-Method': 'tools/list' }); check('unsupported version: 400 -32022', r.s === 400 && r.j.error.code === -32022, r);
r = await rpc('foo/bar', M, { 'MCP-Protocol-Version': V, 'Mcp-Method': 'foo/bar' }); check('modern unknown method: 404 -32601', r.s === 404 && r.j.error.code === -32601, r);
r = await rpc('tools/call', { name: 'nope' }); check('unknown tool -32602', r.j.error.code === -32602, r);
r = await http('{bad'); check('bad JSON: 400', r.s === 400 && r.j.error.code === -32700, r);
r = await rpc('tools/list', {}, { Origin: 'https://evil.example' }); check('foreign origin: 403', r.s === 403, r);
r = await rpc('tools/list', {}, { Origin: 'https://claude.ai' }); check('claude.ai origin allowed', r.s === 200 && r.h.get('access-control-allow-origin') === 'https://claude.ai', r);
r = await http(undefined, {}, { method: 'GET', body: undefined }); check('GET: 405', r.s === 405, r);
r = await http(undefined, { Accept: 'text/html' }, { method: 'GET', body: undefined }); check('GET from a browser goes to the guide', r.s === 302 && r.h.get('location').endsWith('/connect'), r);
env.MCP_LIMIT = { limit: async () => ({ success: false }) }; x = await look('GU1 3UW'); check('rate limited', x.isError && /Too many/.test(x.content[0].text), x);

/* ---------- rents build (invented figures) ---------- */
const head = ['Time period', 'Area code', 'Area name', 'Region or country name', 'Index', 'Monthly change', 'Annual change', 'Rental price', 'Index one bed', 'Rental price one bed', 'Rental price two bed', 'Rental price three bed', 'Rental price four or more bed'];
const row = (t, c, p) => [t, c, 'A', 'R', 100, .1, 5.46, p, 100, 900, 1100, 1300, '[x]'];
const wb = { Cover: [['Notes']], 'Table 1': [['Title'], [], head, row(46296, 'E07000209', 1400.4), row(46327, 'E07000209', 1450.6), row(46327, 'E12000008', 1500), row(46327, 'W06000015', 1200)] };
const b = buildRents(wb, { minAreas: 2 });
check('rents: newest month, councils only', b.month === '2026-11' && Object.keys(b.areas).join() === 'E07000209,W06000015' && b.areas.E07000209.r.join() === '1451,900,1100,1300,' && b.areas.E07000209.a === 5.5, b);
check('rents: month formats', toMonth('Nov-2026') === '2026-11' && toMonth('November 2026') === '2026-11' && toMonth('2026-11-01') === '2026-11' && toMonth('note') === null);
const stops = f => { try { f(); return false; } catch { return true; } };
check('rents: stops on unknown headings', stops(() => buildRents({ T: [['Area code', 'Rent']] })));
check('rents: stops on too few areas', stops(() => buildRents(wb)));
console.log(fails ? fails + ' FAILED' : 'ALL PASSED'); process.exit(fails ? 1 : 0);
