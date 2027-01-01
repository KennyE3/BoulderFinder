// Range les nouveaux résultats dans le site et refait la table des dalles
import fs from 'node:fs';
import zlib from 'node:zlib';
const D = 'site/data/', dalles = {}, zones = {}, aJour = [];
// Zones de 250 m : 16 caractères par dalle, du sud-ouest au nord-est, pour montrer les secteurs quand la carte est dézoomée
const seize = L => { const o = new Array(16).fill(0); for (const b of L) o[Math.floor(b.n % 1000 / 250) * 4 + Math.floor(b.e % 1000 / 250)]++; return o.map(n => Math.min(35, n).toString(36)).join(''); };
fs.mkdirSync(D, { recursive: true });
if (fs.existsSync('resultats')) for (const f of fs.readdirSync('resultats')) if (/^(CH|FR)_\d+_\d+\.json\.gz$/.test(f)) fs.copyFileSync('resultats/' + f, D + f);
for (const f of fs.readdirSync(D).sort()) if (f.endsWith('.json.gz')) { const j = JSON.parse(zlib.gunzipSync(fs.readFileSync(D + f))); if (j.v === 7) aJour.push(j.key); const L = j.blobs.filter(b => !b.ad && b.h >= 2.5 && b.c >= 40); dalles[j.key] = L.length; if (L.length) zones[j.key] = seize(L); }
fs.writeFileSync(D + 'index.json', JSON.stringify({ dalles, zones, aJour }));
const v = Object.values(dalles);
console.log(`${v.length} km² publiés, ${v.reduce((a, b) => a + b, 0)} blocs`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**${v.length} km² publiés, ${v.reduce((a, b) => a + b, 0)} blocs**\n`);
