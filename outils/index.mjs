// Range les nouveaux résultats dans le site et refait la table des dalles
import fs from 'node:fs';
import zlib from 'node:zlib';
const D = 'site/data/', dalles = {}, aJour = [];
fs.mkdirSync(D, { recursive: true });
if (fs.existsSync('resultats')) for (const f of fs.readdirSync('resultats')) if (/^(CH|FR)_\d+_\d+\.json\.gz$/.test(f)) fs.copyFileSync('resultats/' + f, D + f);
for (const f of fs.readdirSync(D).sort()) if (f.endsWith('.json.gz')) { const j = JSON.parse(zlib.gunzipSync(fs.readFileSync(D + f))); if (j.v === 7) aJour.push(j.key); dalles[j.key] = j.blobs.filter(b => !b.ad && b.h >= 2.5 && b.c >= 40).length; }
fs.writeFileSync(D + 'index.json', JSON.stringify({ dalles, aJour }));
const v = Object.values(dalles);
console.log(`${v.length} km² publiés, ${v.reduce((a, b) => a + b, 0)} blocs`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**${v.length} km² publiés, ${v.reduce((a, b) => a + b, 0)} blocs**\n`);
