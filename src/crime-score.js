// Crime score for the MCP tool. Same maths as analyse() in public/index.html (CORE block);
// scripts/test-mcp.mjs runs both on the same input and fails if they ever disagree.
const GROUP_OF = {
  burglary: 'home', 'vehicle-crime': 'vehicle',
  'violent-crime': 'person', robbery: 'person', 'theft-from-the-person': 'person', 'possession-of-weapons': 'person',
  'anti-social-behaviour': 'nuisance', 'public-order': 'nuisance', 'criminal-damage-arson': 'nuisance', drugs: 'nuisance',
};
const GROUPS = { home: [2, 90], vehicle: [2, 90], person: [8, 370], nuisance: [9, 420] };
const WEIGHTS = { home: .30, vehicle: .20, person: .30, nuisance: .20 };   // the site's "Balanced" profile
const BANDS = ['very low', 'low', 'moderate', 'high', 'very high'];

export function haversine(la1, ln1, la2, ln2) {
  const R = 6371000, r = Math.PI / 180;
  const dLa = (la2 - la1) * r, dLn = (ln2 - ln1) * r;
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin(dLn / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
function scoreFromDensity(d, [lo, hi]) {
  if (!(d > 0)) return 0;
  return Math.max(0, Math.min(100, (Math.log10(d) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo)) * 100));
}
function median(a) {
  const s = a.slice().sort((x, y) => x - y), h = s.length >> 1;
  return s.length ? (s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2) : 0;
}
export function monthList(latest, n) {
  let [y, m] = latest.split('-').map(Number);
  const out = [];
  for (let i = 0; i < n; i++) {
    out.unshift(y + '-' + String(m).padStart(2, '0'));
    if (--m === 0) { m = 12; y--; }
  }
  return out;
}

// months: chronological; raw: { month: [{c, la, ln}] | null }  ->  summary, or null when no month is usable
export function scoreCrime(lat, lng, months, raw, R) {
  const md = months.map(m => raw[m] ? { m, list: raw[m].filter(x => haversine(lat, lng, x.la, x.ln) <= R) } : { m, list: null });
  const have = md.filter(d => d.list);
  const med = median(have.map(d => d.list.length));
  // a month far below the rest is a gap in the police data, not a quiet month
  have.forEach(d => { d.gap = med >= 30 && d.list.length < 0.25 * med; });
  const eff = have.filter(d => !d.gap);
  if (!eff.length) return null;
  const scale = 12 / eff.length, area = Math.PI * (R / 1000) ** 2;
  const cats = {};
  eff.forEach(d => d.list.forEach(x => { cats[x.c] = (cats[x.c] || 0) + 1; }));

  const groups = {};
  let overall = 0;
  for (const g of Object.keys(GROUPS)) {
    const count = Object.keys(cats).filter(k => GROUP_OF[k] === g).reduce((s, k) => s + cats[k], 0) * scale;
    const s = scoreFromDensity(count / area, GROUPS[g]);
    groups[g] = { count: Math.round(count), score: Math.round(s) };
    overall += WEIGHTS[g] * s;
  }
  overall = Math.round(overall);
  const byCat = Object.keys(cats).map(k => ({ category: k, perYear: Math.round(cats[k] * scale) })).filter(c => c.perYear > 0).sort((a, b) => b.perYear - a.perYear);
  let changePct = null;
  if (eff.length >= 6) {
    const h = Math.floor(eff.length / 2), avg = a => a.reduce((s, d) => s + d.list.length, 0) / h;
    const earlier = avg(eff.slice(0, h)), recent = avg(eff.slice(-h));
    if (earlier >= 5) changePct = Math.round((recent - earlier) / earlier * 100);
  }
  return {
    score: overall,
    band: BANDS[overall < 20 ? 0 : overall < 40 ? 1 : overall < 60 ? 2 : overall < 80 ? 3 : 4],
    total: byCat.reduce((s, c) => s + c.perYear, 0),
    groups, byCat, changePct,
    monthsUsed: eff.length,
    monthsMissing: md.filter(d => !d.list || d.gap).map(d => d.m),
    monthsFailed: md.filter(d => !d.list).length,
  };
}
