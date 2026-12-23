// Cuts public/data/schools.json (1.7 MB) into small map tiles so the MCP tool reads only the schools near one place:
// a Worker on Cloudflare's free plan has 10 ms of CPU per request, too little to parse the whole file.
//   node scripts/build-school-tiles.mjs
// Rows keep the schools.json layout: [urn, name, cls, phase, lat, lng, faith]. Only primary, secondary and all-through
// schools, state-funded or independent, are kept.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const S = createRequire(import.meta.url)('../public/social.js');

const { rows, built } = JSON.parse(fs.readFileSync('public/data/schools.json', 'utf8'));
const tiles = {};
for (const r of rows) {
  if (!'psa'.includes(r[3]) || !'SI'.includes(r[2])) continue;
  (tiles[S.tileKey(r[4], r[5])] ||= []).push(r);
}
const dir = 'public/data/school-tiles';
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
const keys = Object.keys(tiles).sort();
for (const k of keys) fs.writeFileSync(dir + '/' + k + '.json', JSON.stringify(tiles[k]));
fs.writeFileSync(dir + '/index.json', JSON.stringify({ v: 1, built, tiles: keys }));
console.log(keys.length + ' tiles, ' + keys.reduce((n, k) => n + tiles[k].length, 0) + ' schools');
