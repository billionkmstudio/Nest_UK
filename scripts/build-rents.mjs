// Builds public/data/rents.json from the ONS "Price Index of Private Rents, UK: monthly price statistics" workbook.
//   node scripts/build-rents.mjs <file.xlsx> [out.json]
// Source: ONS, Open Government Licence v3.0. England and Wales councils only.
// Columns are found by their headings, and the build stops rather than write a file that looks wrong.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const tidy = v => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const WANT = {
  time: h => /^(time period|date|month|period)$/.test(h),
  code: h => /^area code$/.test(h),
  name: h => /^area name$/.test(h),
  change: h => /^annual change( percentage| percent)?$/.test(h),
  avg: h => /^rental price( all( categories| properties)?)?$/.test(h),
  b1: h => /^rental price (one|1) bed(room)?s?$/.test(h),
  b2: h => /^rental price (two|2) bed(room)?s?$/.test(h),
  b3: h => /^rental price (three|3) bed(room)?s?$/.test(h),
  b4: h => /^rental price (four|4) or more bed(room)?s?$/.test(h),
};
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function toMonth(v) {
  if (typeof v === 'number') {                                   // Excel serial date
    if (v < 36526 || v > 73050) return null;                     // 2000 to 2100
    return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 7);
  }
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{2})/); if (m) return m[1] + '-' + m[2];
  m = s.match(/^([A-Za-z]{3})[a-z]*[ -](\d{4}|\d{2})$/);
  const i = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  return i < 0 ? null : (m[2].length === 2 ? '20' + m[2] : m[2]) + '-' + String(i + 1).padStart(2, '0');
}
const num = v => { const x = typeof v === 'number' ? v : /^-?[\d,]+(\.\d+)?$/.test(String(v ?? '').trim()) ? Number(String(v).replace(/,/g, '')) : NaN; return isFinite(x) ? x : null; };

// sheets: { sheetName: rows[][] }
export function buildRents(sheets, { minAreas = 280 } = {}) {
  let col = null, rows = null, start = 0;
  const seen = [];
  outer: for (const [name, rs] of Object.entries(sheets)) {
    for (let i = 0; i < Math.min(rs.length, 15); i++) {
      const heads = (rs[i] || []).map(tidy), c = {};
      for (const k of Object.keys(WANT)) c[k] = heads.findIndex(WANT[k]);
      if (c.code >= 0) seen.push(name + ' row ' + (i + 1) + ': ' + heads.join(' | '));
      if (Object.values(c).every(x => x >= 0)) { col = c; rows = rs; start = i + 1; break outer; }
    }
  }
  if (!col) throw new Error('The expected column headings were not found. Headings seen:\n' + (seen.join('\n') || '(none)') + '\nSheets: ' + Object.keys(sheets).join(', '));
  let month = '';
  const body = rows.slice(start).map(r => ({ r, m: toMonth(r && r[col.time]) })).filter(x => x.m && /^(E0[6-9]|W06)\d{6}$/.test(String(x.r[col.code]).trim()));
  body.forEach(x => { if (x.m > month) month = x.m; });
  const areas = {};
  for (const { r, m } of body) {
    if (m !== month) continue;
    const rent = ['avg', 'b1', 'b2', 'b3', 'b4'].map(k => { const v = num(r[col[k]]); return v === null ? null : Math.round(v); });
    if (rent[0] === null) continue;
    if (rent.some(v => v !== null && (v < 200 || v > 12000))) throw new Error('Implausible rent for ' + r[col.name] + ': ' + rent.join(', '));
    const a = num(r[col.change]);
    areas[String(r[col.code]).trim()] = { n: String(r[col.name]).trim(), r: rent, a: a === null ? null : Math.round(a * 10) / 10 };
  }
  const n = Object.keys(areas).length;
  if (n < minAreas) throw new Error('Only ' + n + ' council areas found for ' + (month || 'any month') + '; expected at least ' + minAreas);
  return { v: 1, month, src: 'ONS Price Index of Private Rents. Open Government Licence v3.0.', areas };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { default: XLSX } = await import('xlsx');
  const wb = XLSX.readFile(process.argv[2], { cellStyles: false, cellHTML: false, cellFormula: false });
  const sheets = Object.fromEntries(wb.SheetNames.map(s => [s, XLSX.utils.sheet_to_json(wb.Sheets[s], { header: 1, raw: true, defval: null })]));
  const out = buildRents(sheets);
  fs.writeFileSync(process.argv[3] || 'public/data/rents.json', JSON.stringify(out));
  const g = out.areas.E07000209;
  console.log(out.month + ': ' + Object.keys(out.areas).length + ' council areas. Check against the ONS page: Guildford ' + (g ? '£' + g.r[0] + ', ' + g.a + '% a year' : 'missing'));
}
