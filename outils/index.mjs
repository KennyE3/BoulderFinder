// Range les nouveaux résultats dans le site et refait la table des dalles
import fs from 'node:fs';
import zlib from 'node:zlib';
import { coder, ancien } from './relief.mjs';
const D = 'site/data/', dalles = {}, zones = {}, faciles = {}, aJour = []; let octets = 0;
// Zones de 250 m : 16 caractères par dalle, du sud-ouest au nord-est, pour montrer les secteurs quand la carte est dézoomée
const seize = L => { const o = new Array(16).fill(0); for (const b of L) o[Math.floor(b.n % 1000 / 250) * 4 + Math.floor(b.e % 1000 / 250)]++; return o.map(n => Math.min(35, n).toString(36)).join(''); };
fs.mkdirSync(D, { recursive: true });
if (fs.existsSync('resultats')) for (const f of fs.readdirSync('resultats')) if (/^(CH|FR)_\d+_\d+\.json\.gz$/.test(f)) fs.copyFileSync('resultats/' + f, D + f);
for (const f of fs.readdirSync(D).sort()) if (f.endsWith('.json.gz')) {
  const j = JSON.parse(zlib.gunzipSync(fs.readFileSync(D + f))); let refait = 0;
  for (const b of j.blobs) if (b.m && b.m.length === 5) { b.m = coder(ancien(b.m), b.m[0], b.m[3], b.m[4], b.c); refait = 1; }   // vues 3D au premier format : plus lourdes
  if (refait) fs.writeFileSync(D + f, zlib.gzipSync(JSON.stringify(j), { level: 9 }));
  octets += fs.statSync(D + f).size;
  if (j.v === 7) aJour.push(j.key); const L = j.blobs.filter(b => !b.ad && b.h >= 2.5 && b.c >= 40); dalles[j.key] = L.length; if (L.length) zones[j.key] = seize(L);
  const P = L.filter(b => b.r && b.r[0] >= 0 && b.r[0] <= 30 && b.r[1] <= 40); if (P.length) faciles[j.key] = seize(P); /* même règle d'accès que la page */ }
fs.writeFileSync(D + 'index.json', JSON.stringify({ dalles, zones, faciles, aJour }));
const v = Object.values(dalles);
console.log(`${v.length} km² publiés, ${v.reduce((a, b) => a + b, 0)} blocs`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**${v.length} km² publiés, ${v.reduce((a, b) => a + b, 0)} blocs, ${Math.round(octets / 1e6)} Mo de résultats**` + (octets > 8e8 ? ' — attention, GitHub Pages limite un site à environ 1000 Mo.' : '') + '\n');
