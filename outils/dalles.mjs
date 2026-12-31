// Choisit les dalles de 1 km² à scanner. Usage : node outils/dalles.mjs <essai|valais> <parts> [max]
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fromUrl } from 'geotiff';
const [zone, parts, max] = [process.argv[2] || 'essai', +process.argv[3] || 8, +process.argv[4] || Infinity];
const STAC = 'https://data.geo.admin.ch/api/stac/v1/collections/ch.swisstopo.';
export async function json(u) {
  for (let k = 0; ; k++) try { const r = await fetch(u); if (!r.ok) throw Error('HTTP ' + r.status); return await r.json(); }
  catch (e) { if (k > 5) throw e; await new Promise(r => setTimeout(r, 1000 * 2 ** k)); }
}
// Limites du canton
const g = (await json('https://api3.geo.admin.ch/rest/services/api/MapServer/find?layer=ch.swisstopo.swissboundaries3d-kanton-flaeche.fill&searchText=Valais&searchField=name&returnGeometry=true&geometryFormat=geojson&sr=2056')).results[0].geometry;
const anneaux = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).flat();
const dans = (x, y) => { let k = false; for (const P of anneaux) for (let i = 0, q = P.length - 1; i < P.length; q = i++) if ((P[i][1] > y) !== (P[q][1] > y) && x < (P[q][0] - P[i][0]) * (y - P[i][1]) / (P[q][1] - P[i][1]) + P[i][0]) k = !k; return k; };
// Zone d'essai : le couloir Monthey, Dorénaz, Vernayaz, Bovernier, Trappistes, Fionnay (km)
const ROUTE = [[2561.7, 1122.6], [2569.6, 1111.1], [2568.7, 1109.1], [2574.3, 1103.5], [2576.1, 1103.2], [2583, 1102.5], [2590.2, 1097.4]];
const dist = (x, y) => Math.min(...ROUTE.slice(1).map((b, i) => { const a = ROUTE[i], dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy))); return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy); }));
const garde = k => { const [X, Y] = k.split('_').map(Number); if (zone === 'essai') return dist(X + .5, Y + .5) < 1.3; return [[.5, .5], [.05, .05], [.95, .05], [.05, .95], [.95, .95]].some(([a, b]) => dans((X + a) * 1000, (Y + b) * 1000)); };
// Catalogue : la version la plus récente de chaque dalle
async function catalogue(coll, ok, tout) {
  const m = new Map(); let u = `${STAC}${coll}/items?limit=100&bbox=6.75,45.84,8.5,46.68`;
  while (u) {
    const j = await json(u);
    for (const f of j.features) {
      const [, an, t] = f.id.match(/_(\d{4})_(\d+-\d+)$/) || []; if (!t) continue;
      const k = t.replace('-', '_'), a = Object.values(f.assets).find(a => ok(a.href)); if (!a || !(tout || garde(k))) continue;
      if (!m.has(k) || m.get(k).an < an) m.set(k, { an, url: a.href });
    }
    u = (j.links || []).find(l => l.rel === 'next')?.href;
  }
  return m;
}
const lidar = await catalogue('swisssurface3d', h => /\.(las\.zip|copc\.laz)$/.test(h));
const terrain = await catalogue('swissalti3d', h => h.endsWith('.tif') && h.includes('_2_2056'), true);
const deja = fs.existsSync('site/data/index.json') ? Object.fromEntries((JSON.parse(fs.readFileSync('site/data/index.json')).aJour || []).map(k => [k, 1])) : {};   // les résultats d'une ancienne version sont refaits
// Tri : ni plaine (moins de 25 m de dénivelé), ni haute montagne (plus basse que 2700 m nulle part)
const liste = [...lidar].filter(([k]) => !('CH_' + k in deja)).map(([k, v]) => ({ key: 'CH_' + k, ...v, alti: terrain.get(k)?.url.replace('_2_2056', '_0.5_2056') }));
// Années des 25 dalles de terrain autour (5 km de côté), pour le calcul des accès
const autour = k => { const [X, Y] = k.slice(3).split('_').map(Number), o = []; for (let j = -2; j < 3; j++) for (let i = -2; i < 3; i++) o.push(+terrain.get(`${X + i}_${Y + j}`)?.an || 0); return o; };
// Dalle déjà scannée par la version précédente : ses résultats se mettent à niveau sans relire le LiDAR
const niveau = k => { try { const v = JSON.parse(zlib.gunzipSync(fs.readFileSync(`site/data/${k}.json.gz`))).v; return v === 5 || v === 6; } catch { return false; } };
const retenues = [], stats = { catalogue: lidar.size, deja: lidar.size - liste.length, plaine: 0, haute: 0 };
let i = 0;
await Promise.all(Array.from({ length: 12 }, async () => {
  while (i < liste.length) {
    const d = liste[i++], t = terrain.get(d.key.slice(3)); d.ans = autour(d.key);
    if (niveau(d.key)) { d.maj = 1; retenues.push(d); continue; }
    try {
      const z = (await (await fromUrl(t.url)).readRasters({ width: 50, height: 50, samples: [0] }))[0].filter(v => v > -100);
      let lo = 1e9, hi = -1e9; for (const v of z) { if (v < lo) lo = v; if (v > hi) hi = v; }
      if (hi - lo < 25) { stats.plaine++; continue; }
      if (lo > 2700) { stats.haute++; continue; }
    } catch { /* terrain illisible : on scanne quand même */ }
    retenues.push(d);
  }
}));
retenues.sort((a, b) => (b.maj || 0) - (a.maj || 0) || (a.key < b.key ? -1 : 1));
stats.mises_a_niveau = retenues.filter(d => d.maj).length;
retenues.splice(max + stats.mises_a_niveau);   // les mises à niveau, rapides, ne comptent pas dans le maximum
stats.a_scanner = retenues.length;
console.log(stats);
fs.writeFileSync('dalles.json', JSON.stringify(retenues));
const n = Math.min(parts, retenues.length);
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `parts=${JSON.stringify([...Array(n).keys()])}\nnb=${n}\n`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**${retenues.length - stats.mises_a_niveau} km² à scanner, ${stats.mises_a_niveau} à mettre à niveau** sur ${lidar.size} au catalogue (déjà faits : ${stats.deja}, plaine : ${stats.plaine}, au-dessus de 2700 m : ${stats.haute})\n`);
