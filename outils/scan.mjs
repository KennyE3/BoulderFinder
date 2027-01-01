// Scanne une part des dalles avec le moteur de la page. Usage : node outils/scan.mjs <part> <nombre de parts>
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import * as GeoTIFF from 'geotiff';
const [part, parts] = process.argv.slice(2).map(Number), N = 2000;
const FIN = Date.now() + (+process.env.MINUTES || 320) * 6e4;    // s'arrête proprement avant la limite de GitHub
const require = createRequire(import.meta.url);
// Même code que dans le navigateur, avec le décodeur LAZ de Node à la place de importScripts
const code = fs.readFileSync(new URL('./worker.js', import.meta.url), 'utf8');
const lp = require('laz-perf');
const moteur = new Function('self', 'postMessage', 'importScripts', 'createLazPerf', 'GeoTIFF', code + '\nreturn { makeGrid, readZip, readCopc, readAlti, detect, contexte, acces, relief10, niveau };')(
  {}, () => {}, () => {}, () => (lp.createLazPerf || lp.default || lp)(), GeoTIFF);

// Petit carré de terrain autour du bloc (vue 3D) : décimètres, écarts entre voisins, base64
function carre(s, b, X0, Y0) {
  const half = Math.min(32, Math.max(18, Math.ceil(b.L + 11))), w = half * 2;
  const cx = Math.max(half, Math.min(N - half, Math.round((b.e - X0) * 2))), cy = Math.max(half, Math.min(N - half, Math.round((Y0 + 1000 - b.n) * 2)));
  const at = (i, j) => s[(cy - half + j) * N + cx - half + i];
  let lo = 1e9, hi = -1e9; for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) { const v = at(i, j); if (v < lo) lo = v; if (v > hi) hi = v; }
  const pas = +Math.max(.1, Math.ceil((hi - lo) / 254 * 100) / 100).toFixed(2), q = new Uint8Array(w * w), o = new Uint8Array(w * w);
  for (let j = 0, k = 0; j < w; j++) for (let i = 0; i < w; i++, k++) { q[k] = Math.round((at(i, j) - lo) / pas); o[k] = q[k] - (i ? q[k - 1] : j ? q[k - w] : 0); }
  return [w, pas, Buffer.from(o).toString('base64'), X0 + (cx - half) / 2, Y0 + 1000 - (cy - half) / 2];
}
// Relief des dalles voisines, gardé en mémoire d'une dalle à l'autre
const reliefs = new Map();
const voisin = (d, X, Y) => (i, j) => {
  const an = (d.ans || [])[(j + 2) * 5 + i + 2]; if (!an) return null;
  const t = `${an}_${X + i}-${Y + j}`;
  if (!reliefs.has(t)) { if (reliefs.size > 400) reliefs.delete(reliefs.keys().next().value); reliefs.set(t, moteur.relief10(`https://data.geo.admin.ch/ch.swisstopo.swissalti3d/swissalti3d_${t}/swissalti3d_${t}_2_2056_5728.tif`)); }
  return reliefs.get(t);
};
const ecrire = (d, o) => fs.writeFileSync(`resultats/${d.key}.json.gz`, zlib.gzipSync(JSON.stringify({ ...o, v: 7 }), { level: 9 }));
const moi = JSON.parse(fs.readFileSync('dalles.json')).filter((_, i) => i % parts === part);
fs.mkdirSync('resultats', { recursive: true });
let faits = 0, rates = 0, octets = 0; const t0 = Date.now();
for (const d of moi) {
  if (Date.now() > FIN) { console.log('Temps écoulé, le reste sera fait au prochain lancement'); break; }
  const [, X, Y] = d.key.split('_').map(Number), X0 = X * 1000, Y0 = Y * 1000, t = Date.now();
  try {
    if (d.maj) {                            // sans relire le LiDAR
      const r = JSON.parse(zlib.gunzipSync(fs.readFileSync(`site/data/${d.key}.json.gz`))), C = await moteur.contexte(X0, Y0), f = await moteur.acces(X0, Y0, voisin(d, X, Y));
      const alti = d.alti ? await moteur.readAlti(d.alti) : null, blobs = moteur.niveau(r.blobs, r.v, C, f, alti, X0, Y0);
      for (const b of blobs) if (b.ad && b.h >= 2) b.m = carre(alti, b, X0, Y0);
      ecrire(d, { ...r, blobs }); faits++;
      console.log(`${d.key} : mise à niveau, ${blobs.length} points sur ${r.blobs.length}, ${((Date.now() - t) / 1000).toFixed(1)} s`); continue;
    }
    const g = moteur.makeGrid(X0, Y0), tot = await (d.url.endsWith('.laz') ? moteur.readCopc : moteur.readZip)(d.url, g, () => {});
    if (d.alti) g.alti = await moteur.readAlti(d.alti);
    const t1 = Date.now(), C = await moteur.contexte(X0, Y0), { blobs, s, fin } = moteur.detect(g, X0, Y0, false, C), f = await moteur.acces(X0, Y0, voisin(d, X, Y));
    const garde = blobs.filter(b => b.h >= 2 && b.c >= 10).map(b => ({ ...b, e: +b.e.toFixed(1), n: +b.n.toFixed(1), r: f(b.e, b.n), ...(b.h >= 2.5 && b.c >= 10 ? { m: carre(b.fin ? fin : s, b, X0, Y0) } : {}), fin: undefined }));
    ecrire(d, { key: d.key, year: d.an, date: new Date().toISOString().slice(0, 10), blobs: garde });
    faits++; octets += tot;
    console.log(`${d.key} : ${garde.filter(b => b.m).length} blocs, ${(tot / 1e6).toFixed(0)} Mo lus en ${((t1 - t) / 1000).toFixed(0)} s, calcul ${((Date.now() - t1) / 1000).toFixed(1)} s`);
  } catch (e) { rates++; console.log(`::warning::${d.key} : ${e.message}`); }
}
const s = (Date.now() - t0) / 1000;
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Part ${part} : ${faits} km² en ${(s / 60).toFixed(0)} min (${(s / Math.max(1, faits)).toFixed(0)} s par km², ${(octets / 1e6 / s).toFixed(0)} Mo/s), ${rates} en échec\n`);
if (moi.length && !faits) process.exit(1);
