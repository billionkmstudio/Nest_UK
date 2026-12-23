// Nest UK MCP server: POST /mcp. One read-only tool, area_summary, for Claude, ChatGPT, Cursor and other MCP clients.
// Stateless and dependency-free. Speaks both eras of the protocol on the same address:
//   modern  2026-07-28                 every request carries its version in params._meta
//   legacy  2025-11-25 and earlier     initialize handshake, no session id
// Spec: https://modelcontextprotocol.io/specification/2026-07-28
import S from '../public/social.js';
import { haversine, monthList, scoreCrime } from './crime-score.js';

export const MCP_VERSION = '0.1.0';
const MODERN = ['2026-07-28'];
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26'];
const META = 'io.modelcontextprotocol/';
const R = 600;                 // metres; the same circle the site uses by default
const MILE = 1609.34;
const MAX_BODY = 20000;

const ORIGINS = /^https:\/\/((www\.)?nestuk\.co\.uk|([a-z0-9-]+\.)*(claude\.ai|claude\.com|chatgpt\.com|openai\.com))$|^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

const INSTRUCTIONS = 'Nest UK gives official open data about places in England and Wales for people choosing where to live. ' +
  'Call area_summary once per place; to compare places, call it once for each. Answer in the user\'s language (many users read Traditional Chinese). ' +
  'Repeat the caveats that matter: figures are incomplete or delayed, a low crime score does not guarantee safety, and rent and price figures are for the whole council area.';

const TOOL = {
  name: 'area_summary',
  title: 'UK area summary: crime, schools, rent, house prices',
  description: 'Look up a UK postcode, outcode or place name and get: police-recorded crime over the last 12 months within 600 m (0-100 score, higher is worse), ' +
    'nearest state primary and secondary schools with straight-line distances, average private rent by bedroom count, and average house prices. ' +
    'Use it when someone asks what a UK area is like, whether it suits a family, or how areas compare (call once per area). ' +
    'Crime covers England, Wales and Northern Ireland except Greater Manchester; schools cover England; rent covers England and Wales. ' +
    'It has no Ofsted grades, catchment areas or property listings. Prefer a full postcode: a place name uses only the area around its centre.',
  inputSchema: {
    type: 'object',
    properties: {
      place: { type: 'string', minLength: 2, maxLength: 80, description: 'Full postcode ("GU1 3UW"), outcode ("GU15") or place name ("Camberley"). Add the county or district when a name is common: "Richmond, North Yorkshire".' },
    },
    required: ['place'],
    additionalProperties: false,
  },
  annotations: { title: 'UK area summary', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
};

class ToolError extends Error {}   // a message the model can act on

/* ============================== PLACE LOOKUP (postcodes.io) ============================== */
async function pio(path) {
  let r;
  try { r = await fetch('https://api.postcodes.io/' + path, { headers: { 'User-Agent': 'NestUK/1.0 (+https://nestuk.co.uk)' }, signal: AbortSignal.timeout(8000) }); }
  catch { throw new ToolError('The postcode service did not answer. Try again in a minute.'); }
  if (r.status === 404) return null;
  if (!r.ok) throw new ToolError('The postcode service returned an error. Try again in a minute.');
  return (await r.json()).result;
}
const fromPostcode = j => ({ lat: j.latitude, lng: j.longitude, district: j.admin_district || '', county: j.admin_county || '', lad: (j.codes || {}).admin_district || '', country: j.country || '' });

async function atPoint(lat, lng) {
  const near = await pio('postcodes?lon=' + lng + '&lat=' + lat + '&radius=2000&limit=1');
  if (!near || !near[0]) throw new ToolError('No council area was found there. Use a full postcode instead.');
  return { ...fromPostcode(near[0]), lat, lng };
}

const areaOf = p => [p.district_borough, p.county_unitary].filter((v, i, a) => v && a.indexOf(v) === i).join(', ') || p.region || p.country;
const option = p => '"' + p.name_1 + ', ' + areaOf(p) + '" (' + String(p.local_type || 'place').toLowerCase() + ', ' + p.outcode + ')';

export async function locate(input) {
  const raw = input.trim().replace(/\s+/g, ' '), up = raw.toUpperCase();
  if (/^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/.test(up)) {
    const j = await pio('postcodes/' + encodeURIComponent(up));
    if (!j) throw new ToolError('Postcode ' + up + ' was not found. Check it, or use the outcode or place name.');
    if (j.latitude == null) throw new ToolError('Postcode ' + up + ' has no map position. Use a nearby postcode.');
    return { ...fromPostcode(j), label: j.postcode, kind: 'postcode' };
  }
  if (/^[A-Z]{1,2}\d[A-Z\d]?$/.test(up)) {
    const j = await pio('outcodes/' + up);
    if (!j || j.latitude == null) throw new ToolError('Outcode ' + up + ' was not found.');
    return { ...await atPoint(j.latitude, j.longitude), label: up, kind: 'outcode' };
  }
  const parts = raw.split(',').map(s => s.trim()).filter(Boolean);
  const name = S.norm(parts[0]), quals = parts.slice(1).map(S.norm).filter(q => q && q !== 'uk');
  if (!name) throw new ToolError('Give a UK postcode, outcode or place name.');
  const found = await pio('places?q=' + encodeURIComponent(parts[0]) + '&limit=50') || [];
  const inArea = p => quals.every(q => [p.county_unitary, p.district_borough, p.region, p.country, p.outcode].some(v => S.norm(v).includes(q)));
  let hits = found.filter(p => S.norm(p.name_1) === name && inArea(p));
  // a town or city wins over villages and hamlets of the same name, but not over a suburb: people do mean suburbs
  if (hits.length > 1) {
    const big = hits.filter(p => /^(city|town)$/i.test(p.local_type));
    if (big.length === 1 && hits.every(p => p === big[0] || /^(village|hamlet|other settlement)$/i.test(p.local_type))) hits = big;
  }
  if (hits.length === 1) {
    const p = hits[0];
    return { ...await atPoint(p.latitude, p.longitude), label: p.name_1 + ', ' + areaOf(p), link: p.name_1 + ', ' + (p.county_unitary || p.district_borough || p.region), kind: 'place' };
  }
  const similar = hits.length ? hits.concat(found.filter(p => !hits.includes(p) && S.norm(p.name_1).startsWith(name + ' ') && inArea(p))) : found;
  if (!similar.length) throw new ToolError('No UK place called "' + raw + '" was found. Try a postcode.');
  throw new ToolError((hits.length ? 'Several places are called "' : 'There is no exact match for "') + raw + '". Ask the user which one, or call again with one of: ' +
    similar.slice(0, 8).map(option).join('; ') + '. A postcode also works.');
}

/* ============================== CACHE ============================== */
const keyFor = (kind, id) => new Request('https://cache.nestuk.internal/mcp/' + kind + '?' + new URLSearchParams(id));
async function remember(ctx, kind, id, ttl, make, keep = () => true) {
  const key = keyFor(kind, id), hit = await caches.default.match(key);
  if (hit) return hit.json();
  const v = await make();
  if (v && keep(v)) ctx.waitUntil(caches.default.put(key, Response.json(v, { headers: { 'Cache-Control': 'public, max-age=' + ttl } })));
  return v;
}

/* ============================== CRIME ============================== */
// Greater Manchester Police has sent nothing to police.uk since July 2019; its ten boroughs would look crime-free.
const isGMP = lad => /^E080000(0[1-9]|10)$/.test(lad);

async function crimePart(geo, env, ctx, up) {
  if (isGMP(geo.lad)) return { available: false, reason: 'Greater Manchester Police has not sent street-level data to police.uk since July 2019.' };
  if (geo.country === 'Scotland') return { available: false, reason: 'Police Scotland is not part of the police.uk open data.' };
  const latest = (await (await up.crimeLastUpdated(null, env, ctx)).json()).month;
  const lat = up.snap(geo.lat), lng = up.snap(geo.lng);
  const s = await remember(ctx, 'crime', { v: 1, lat, lng, latest }, 7 * 86400, async () => {
    const months = monthList(latest, 12), raw = {}, queue = months.slice(), poly = up.squarePoly(lat, lng, R);
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (queue.length) {
        const m = queue.shift();
        try {
          const r = await up.policeJSON('crimes-street/all-crime?poly=' + poly + '&date=' + m);
          raw[m] = r.status === 200 && Array.isArray(r.data) ? r.data.map(x => ({ c: x.category, la: +x.location.latitude, ln: +x.location.longitude })) : null;
        } catch { raw[m] = null; }
      }
    }));
    const sum = scoreCrime(lat, lng, months, raw, R);
    return sum && { ...sum, from: months[0], to: months[11] };
  }, v => v.monthsFailed === 0);
  if (!s) return { available: false, reason: 'police.uk did not answer. Try again later.' };
  return {
    available: true, radiusMetres: R, period: s.from + ' to ' + s.to,
    riskScore: s.score, riskBand: s.band, scoreMeaning: '0-100, higher means more recorded crime per square km. Experimental Nest UK indicator, not an official rating.',
    crimesPerYear: s.total,
    breakdown: { breakIns: s.groups.home, vehicles: s.groups.vehicle, personalSafety: s.groups.person, nuisanceAndDamage: s.groups.nuisance },
    mostCommon: s.byCat.slice(0, 5),
    trendPercent: s.changePct, trendMeaning: 'Second half of the period compared with the first half; includes seasonal effects.',
    monthsUsed: s.monthsUsed, ...(s.monthsMissing.length ? { monthsMissing: s.monthsMissing } : {}),
    source: 'data.police.uk',
  };
}

/* ============================== STATIC DATA (public/data) ============================== */
async function asset(env, path) {
  const r = await env.ASSETS.fetch(new Request('https://nestuk.co.uk/data/' + path));
  if (!r.ok) throw new Error('asset ' + path + ' ' + r.status);
  return r.json();
}

async function schoolsPart(geo, env) {
  if (geo.country !== 'England') return { available: false, reason: 'The school register used here covers England only.' };
  const reach = 3 * MILE;
  const index = await asset(env, 'school-tiles/index.json');
  const keys = S.tileKeys(geo.lat, geo.lng, reach).filter(k => index.tiles.includes(k));
  const rows = (await Promise.all(keys.map(k => asset(env, 'school-tiles/' + k + '.json')))).flat()
    .map(r => ({ urn: r[0], name: r[1], cls: r[2], phase: r[3], faith: !!r[6], d: haversine(geo.lat, geo.lng, r[4], r[5]) }))
    .filter(x => x.d <= reach).sort((a, b) => a.d - b.d);
  const state = p => rows.filter(x => x.cls === 'S' && (x.phase === p || x.phase === 'a'));
  const show = x => ({ name: x.name, miles: Math.round(x.d / MILE * 10) / 10, ...(x.faith ? { faithSchool: true } : {}), ...(x.phase === 'a' ? { allThrough: true } : {}), register: 'https://get-information-schools.service.gov.uk/Establishments/Establishment/Details/' + x.urn });
  const pri = state('p'), sec = state('s'), ind = rows.filter(x => x.cls === 'I');
  return {
    available: true,
    statePrimaryWithin1Mile: pri.filter(x => x.d <= MILE).length, nearestStatePrimary: pri.slice(0, 5).map(show),
    stateSecondaryWithin3Miles: sec.length, nearestStateSecondary: sec.slice(0, 5).map(show),
    independentWithin3Miles: ind.length,
    note: 'Straight-line distance, not a catchment area. No Ofsted information here: check reports.ofsted.gov.uk and the council\'s admission rules.',
    source: 'Department for Education, Get Information about Schools, ' + index.built,
  };
}

async function rentPart(geo, env) {
  const page = /^[EW]/.test(geo.lad) ? 'https://www.ons.gov.uk/visualisations/housingpriceslocal/' + geo.lad + '/' : undefined;
  if (!page) return { available: false, reason: 'Council-level rents are published for England and Wales only.' };
  let data = null;
  try { data = await asset(env, 'rents.json'); } catch { /* not built yet */ }
  const a = data && data.areas[geo.lad];
  if (!a) return { available: false, reason: 'No rent figure is loaded for this council area. The official figure is on the ONS page.', onsPage: page };
  const [average, bed1, bed2, bed3, bed4plus] = a.r;
  return {
    available: true, area: a.n, coverage: 'whole council area, not this neighbourhood', month: data.month,
    averageMonthlyRent: average, byBedrooms: { bed1, bed2, bed3, bed4plus }, annualChangePercent: a.a,
    source: 'ONS Price Index of Private Rents', onsPage: page,
  };
}

async function pricePart(geo, env, ctx, up) {
  if (!geo.district) return { available: false, reason: 'No council area found.' };
  const p = await remember(ctx, 'hpi', { v: 1, d: geo.district }, 43200, async () => {
    for (const ym of up.hpiMonths(new Date())) {                       // newest first; stop at the first published month
      const got = (await Promise.all(up.slugCandidates(geo.district).map(s => up.hpiTry(env, s, ym).catch(() => null)))).find(Boolean);
      if (got) return got.data;
    }
    return null;
  });
  if (!p) return { available: false, reason: 'HM Land Registry did not return a figure for ' + geo.district + '.' };
  return {
    available: true, area: geo.district, coverage: 'whole council area, not this neighbourhood', month: p.month,
    averagePrice: Math.round(p.averagePrice),
    byType: Object.fromEntries(['detached', 'semi', 'terraced', 'flat'].map(k => [k, p[k] && Math.round(p[k])])),
    annualChangePercent: p.annualChange, source: 'HM Land Registry UK House Price Index',
  };
}

/* ============================== TOOL ============================== */
export async function areaSummary(place, env, ctx, up) {
  const geo = await locate(place);
  const safe = p => p.catch(() => ({ available: false, reason: 'This source did not answer. Try again later.' }));
  const [crime, schools, rent, housePrices] = await Promise.all([
    safe(crimePart(geo, env, ctx, up)), safe(schoolsPart(geo, env)), safe(rentPart(geo, env)), safe(pricePart(geo, env, ctx, up)),
  ]);
  const caveats = ['Open data can be incomplete or delayed, and a low score does not guarantee safety. Not advice on renting or buying: visit the area.'];
  if (geo.kind !== 'postcode') caveats.push('Crime and school distances are measured from the centre of ' + geo.label + '. Use a full postcode for a specific home.');
  if (crime.available) caveats.push('Town centres score higher because of shops, nightlife and visitors. Compare like with like.');
  return {
    kind: geo.kind,
    data: {
      place: geo.label, council: [geo.district, geo.county].filter(Boolean).join(', '), country: geo.country,
      crime, schools, rent, housePrices, caveats,
      fullReport: 'https://nestuk.co.uk/?' + new URLSearchParams({ q: geo.link || geo.label }),
      licence: 'Contains public sector information licensed under the Open Government Licence v3.0.',
    },
  };
}

/* ============================== PROTOCOL ============================== */
const err = (id, code, message, data) => ({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), error: { code, message, ...(data ? { data } : {}) } });
const headerText = v => {
  const m = v && v.match(/^=\?base64\?(.*)\?=$/);
  if (!m) return v;
  try { return new TextDecoder().decode(Uint8Array.from(atob(m[1]), c => c.charCodeAt(0))); } catch { return null; }
};
// app name only ("claude-ai"), so usage can be counted per app; never the place that was looked up
const clientLabel = c => String((c && c.name) || 'unknown').toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').slice(0, 24);

export async function mcp(request, env, ctx, up) {
  const origin = request.headers.get('Origin');
  if (origin && !ORIGINS.test(origin)) return Response.json(err(undefined, -32600, 'Origin not allowed'), { status: 403 });
  const base = { 'Cache-Control': 'no-store', ...(origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}) };
  const send = (body, status = 200) => Response.json(body, { status, headers: base });

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...base, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id', 'Access-Control-Max-Age': '86400' } });
  }
  if (request.method === 'GET' && (request.headers.get('Accept') || '').includes('text/html')) return Response.redirect('https://nestuk.co.uk/connect', 302);
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { ...base, Allow: 'POST, OPTIONS' } });

  const text = await request.text();
  if (text.length > MAX_BODY) return send(err(undefined, -32600, 'Request too large'), 413);
  let msg;
  try { msg = JSON.parse(text); } catch { return send(err(undefined, -32700, 'Parse error'), 400); }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return send(err(undefined, -32600, 'Send one JSON-RPC 2.0 request'), 400);
  if (msg.id === undefined) return new Response(null, { status: 202, headers: base });   // notification
  const { id, method } = msg;
  if (typeof id !== 'string' && typeof id !== 'number') return send(err(undefined, -32600, 'Invalid id'), 400);
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
  const meta = params._meta && typeof params._meta === 'object' ? params._meta : {};

  /* which era? */
  const hv = request.headers.get('MCP-Protocol-Version'), bv = meta[META + 'protocolVersion'];
  const modern = bv !== undefined || MODERN.includes(hv);
  const supported = [...MODERN, ...LEGACY];
  if (modern) {
    const wantName = method === 'tools/call' ? params.name : undefined;
    const bad = hv !== bv ? 'MCP-Protocol-Version' : request.headers.get('Mcp-Method') !== method ? 'Mcp-Method'
      : wantName !== undefined && headerText(request.headers.get('Mcp-Name')) !== wantName ? 'Mcp-Name' : null;
    if (bad) return send(err(id, -32020, 'Header mismatch: ' + bad + ' is missing or does not match the request body'), 400);
    if (!MODERN.includes(bv)) return send(err(id, -32022, 'Unsupported protocol version', { supported, requested: bv }), 400);
  } else if (hv && !LEGACY.includes(hv) && method !== 'initialize') {
    return send(err(id, -32022, 'Unsupported protocol version', { supported, requested: hv }), 400);
  }

  const serverInfo = { name: 'nest-uk', title: 'Nest UK', version: MCP_VERSION, websiteUrl: 'https://nestuk.co.uk' };
  const ok = (result, cache) => send({ jsonrpc: '2.0', id, result: modern
    ? { resultType: 'complete', ...result, ...(cache ? { ttlMs: 3600000, cacheScope: 'public' } : {}), _meta: { [META + 'serverInfo']: serverInfo } }
    : result });
  const count = (label, n) => { try { env.EVENTS.writeDataPoint({ indexes: ['mcp'], blobs: ['mcp', label, clientLabel(meta[META + 'clientInfo'] || params.clientInfo)], doubles: [n, 0] }); } catch { /* counting is best effort */ } };

  if (method === 'initialize' && !modern) {
    count('connect', 1);
    return ok({ protocolVersion: LEGACY.includes(params.protocolVersion) ? params.protocolVersion : LEGACY[0], capabilities: { tools: {} }, serverInfo, instructions: INSTRUCTIONS });
  }
  if (method === 'server/discover' && modern) return ok({ supportedVersions: supported, capabilities: { tools: {} }, instructions: INSTRUCTIONS }, true);
  if (method === 'ping' && !modern) return ok({});
  if (method === 'tools/list') return ok({ tools: [TOOL] }, true);
  if (method !== 'tools/call') return send(err(id, -32601, 'Method not found: ' + method.slice(0, 60)), modern ? 404 : 200);
  if (params.name !== TOOL.name) return send(err(id, -32602, 'Unknown tool: ' + String(params.name).slice(0, 60)));

  const fail = message => ok({ content: [{ type: 'text', text: message }], isError: true });
  if (env.MCP_LIMIT) {
    const { success } = await env.MCP_LIMIT.limit({ key: request.headers.get('CF-Connecting-IP') || 'none' }).catch(() => ({ success: true }));
    if (!success) return fail('Too many lookups from this app right now. Wait a minute and try again.');
  }
  const place = params.arguments && params.arguments.place;
  if (typeof place !== 'string' || place.trim().length < 2 || place.length > 80) return fail('"place" must be a UK postcode, outcode or place name (2 to 80 characters).');
  try {
    const { kind, data } = await areaSummary(place, env, ctx, up);
    count(kind, 1);
    return ok({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false });
  } catch (e) {
    count('error', 1);
    return fail(e instanceof ToolError ? e.message : 'The lookup failed. Try again in a minute.');
  }
}
