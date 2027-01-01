// ===== Moteur de détection (tourne hors de l'interface) =====
const N = 2000, PX = 0.5;                  // dalle de 1 km, mailles de 0,5 m
const send = (type, o, tr) => postMessage({ type, ...o }, tr || []);

async function part(url, a, b) {           // octets a..b inclus, avec reprises
  for (let k = 0; ; k++) try {
    const r = await fetch(url, { headers: { Range: `bytes=${a}-${b}` } });
    if (r.status !== 206) throw Error('HTTP ' + r.status);
    return new Uint8Array(await r.arrayBuffer());
  } catch (e) {
    if (k >= 5) throw Error('Téléchargement interrompu (' + e.message + ')');
    await new Promise(r => setTimeout(r, 700 * 2 ** k));
  }
}

// --- Grille : point le plus bas de chaque maille, toutes classes confondues ---
// swisstopo range beaucoup de blocs sous arbres en « végétation » : on ne se fie
// donc pas à la classe « sol ». Un bloc arrête le laser, un feuillage non.
function makeGrid(X0, Y0) {
  const n = N * N, u = () => new Uint8Array(n);
  const g = { low: new Float32Array(n).fill(1e4), near: u(), last: u(), oth: u(), sol: u(), veg: u(), bat: u() };
  const inc = (a, i) => { if (a[i] < 255) a[i]++; };
  g.add = (d, a, p, H) => {
    const f = H.fmt >= 6, c = f ? a[p + 16] : a[p + 15] & 31;
    if (c === 7 || c === 18) return;       // bruit
    const rb = a[p + 14], rn = f ? rb & 15 : rb & 7, nr = f ? rb >> 4 : (rb >> 3) & 7;
    let x = (d.getInt32(p, true) * H.sx + H.ox - X0) / PX | 0;
    let y = (1000 - (d.getInt32(p + 4, true) * H.sy + H.oy - Y0)) / PX | 0;
    const z = d.getInt32(p + 8, true) * H.sz + H.oz;
    if (x < 0) x = 0; else if (x >= N) x = N - 1;
    if (y < 0) y = 0; else if (y >= N) y = N - 1;
    const i = y * N + x, m = g.low[i];
    if (z < m - .5) { g.low[i] = z; g.near[i] = 1; }
    else { if (z < m) g.low[i] = z; if (z < m + .5) inc(g.near, i); }
    if (rn === nr) inc(g.last, i);
    inc(c === 2 ? g.sol : c >= 3 && c <= 5 ? g.veg : c === 6 || c === 17 || c > 18 ? g.bat : g.oth, i);
  };
  return g;
}
function lasHeader(b) {
  const d = new DataView(b.buffer, b.byteOffset, b.length);
  if (String.fromCharCode(...b.slice(0, 4)) !== 'LASF') throw Error('Fichier LiDAR illisible');
  const f = o => d.getFloat64(o, true);
  const H = { off: d.getUint32(96, true), fmt: b[104] & 63, len: d.getUint16(105, true), count: d.getUint32(107, true),
    sx: f(131), sy: f(139), sz: f(147), ox: f(155), oy: f(163), oz: f(171) };
  if (b[25] >= 4) H.count = Number(d.getBigUint64(247, true)) || H.count;
  return H;
}

// --- Ancien format suisse : LAS dans un ZIP, lu en flux ---
async function readZip(url, g, prog) {
  const head = await fetch(url, { method: 'HEAD' });
  const tot = +head.headers.get('content-length');
  if (!tot) throw Error('Taille de fichier inconnue');
  const tail = await part(url, Math.max(0, tot - 70000), tot - 1);
  const td = new DataView(tail.buffer);
  let c = -1;
  for (let i = 0; i < tail.length - 46; i++) if (td.getUint32(i, true) === 0x02014b50) { c = i; break; }
  if (c < 0) throw Error('ZIP illisible');
  let size = td.getUint32(c + 20, true);
  if (size === 0xffffffff) {               // ZIP64
    const e0 = c + 46 + td.getUint16(c + 28, true), e1 = e0 + td.getUint16(c + 30, true);
    for (let p = e0; p < e1; p += 4 + td.getUint16(p + 2, true)) if (td.getUint16(p, true) === 1)
      size = Number(td.getBigUint64(p + 4 + (td.getUint32(c + 24, true) === 0xffffffff ? 8 : 0), true));
  }
  const CH = 4e6, nb = Math.ceil(tot / CH), q = [];
  const get = i => { const p = part(url, i * CH, Math.min(tot, (i + 1) * CH) - 1); p.catch(() => 0); return p; };
  const first = await get(0), fd = new DataView(first.buffer);
  const method = fd.getUint16(8, true), off = 30 + fd.getUint16(26, true) + fd.getUint16(28, true);
  let next = 1, got = 1, left = size;
  const fill = () => { while (q.length < 6 && next < nb) q.push(get(next++)); };
  fill();
  const put = (ctl, x) => { if (x.length > left) x = x.slice(0, left); left -= x.length; if (x.length) ctl.enqueue(x); if (left <= 0) ctl.close(); };
  const src = new ReadableStream({
    start(ctl) { put(ctl, first.slice(off)); },
    async pull(ctl) { if (!q.length) return ctl.close(); const x = await q.shift(); fill(); prog(++got * CH / tot, tot); put(ctl, x); }
  });
  const rd = (method === 8 ? src.pipeThrough(new DecompressionStream('deflate-raw')) : src).getReader();
  let H = null, rest = new Uint8Array(0), done = 0, skip = 0;
  for (;;) {
    const { done: end, value } = await rd.read();
    if (end) break;
    let a = value;
    if (rest.length) { a = new Uint8Array(rest.length + value.length); a.set(rest); a.set(value, rest.length); }
    let p = 0;
    if (!H) { if (a.length < 400) { rest = a; continue; } H = lasHeader(a); skip = H.off; }
    if (skip) { p = Math.min(skip, a.length); skip -= p; }
    const d = new DataView(a.buffer, a.byteOffset, a.length);
    for (; p + H.len <= a.length && done < H.count; p += H.len, done++) g.add(d, a, p, H);
    rest = a.slice(p);
  }
  if (!H || done < H.count * .99) throw Error('Fichier LiDAR incomplet');
  return tot;
}

// --- Format récent (Suisse dès 2024, France) : COPC, lu par morceaux ---
async function readCopc(url, g, prog) {
  importScripts('https://cdn.jsdelivr.net/npm/laz-perf@0.0.7/lib/worker/laz-perf.js');
  const lz = await createLazPerf({ locateFile: f => 'https://cdn.jsdelivr.net/npm/laz-perf@0.0.7/lib/worker/' + f });
  const hb = await part(url, 0, 999), hd = new DataView(hb.buffer), H = lasHeader(hb);
  const big = (d, o) => Number(d.getBigUint64(o, true)), nodes = [], pages = [[big(hd, 469), big(hd, 477)]];
  while (pages.length) {
    const [o, l] = pages.pop(), b = await part(url, o, o + l - 1), d = new DataView(b.buffer);
    for (let p = 0; p + 32 <= l; p += 32) {
      const n = d.getInt32(p + 28, true), e = [big(d, p + 16), d.getInt32(p + 24, true), n];
      if (n < 0) pages.push(e); else if (n > 0) nodes.push(e);
    }
  }
  nodes.sort((a, b) => a[0] - b[0]);
  const tot = nodes.reduce((s, e) => s + e[1], 0), groups = [];
  for (const e of nodes) {
    const l = groups[groups.length - 1];
    if (l && e[0] - l.b < 1e4 && e[0] + e[1] - l.a < 4e6) { l.b = e[0] + e[1]; l.n.push(e); }
    else groups.push({ a: e[0], b: e[0] + e[1], n: [e] });
  }
  const q = [], out = lz._malloc(H.len);
  let next = 0, got = 0;
  const fill = () => { while (q.length < 6 && next < groups.length) { const G = groups[next++], p = part(url, G.a, G.b - 1); p.catch(() => 0); q.push([G, p]); } };
  fill();
  while (q.length) {
    const [G, p] = q.shift(), b = await p; fill();
    for (const [o, l, n] of G.n) {
      const ptr = lz._malloc(l), dec = new lz.ChunkDecoder();
      lz.HEAPU8.set(b.subarray(o - G.a, o - G.a + l), ptr);
      dec.open(H.fmt, H.len, ptr);
      let a = lz.HEAPU8, d = new DataView(a.buffer);
      for (let i = 0; i < n; i++) {
        dec.getPoint(out);
        if (a !== lz.HEAPU8) { a = lz.HEAPU8; d = new DataView(a.buffer); }
        g.add(d, a, out, H);
      }
      dec.delete(); lz._free(ptr); got += l;
    }
    prog(got / tot, tot);
  }
  return tot;
}

// --- Aperçu : modèle de terrain déjà filtré (rapide, mais des blocs y manquent) ---
async function readDem(url, g) {
  importScripts('https://cdn.jsdelivr.net/npm/geotiff@2.1.3/dist-browser/geotiff.js');
  const im = await (await GeoTIFF.fromUrl(url)).getImage();
  const z = (await im.readRasters({ samples: [0] }))[0];
  if (z.length !== N * N) throw Error('Dalle inattendue');
  for (let i = 0; i < z.length; i++) if (z[i] > -100) g.low[i] = z[i];
}
// Second avis : swissALTI3D, issu d'un autre traitement, montre des blocs que le nuage de points voit mal (et inversement)
async function readAlti(url) {
  if (typeof GeoTIFF === 'undefined') importScripts('https://cdn.jsdelivr.net/npm/geotiff@2.1.3/dist-browser/geotiff.js');
  for (let k = 0; ; k++) try {
    const r = await fetch(url); if (!r.ok) throw Error('HTTP ' + r.status);
    const z = (await (await (await GeoTIFF.fromArrayBuffer(await r.arrayBuffer())).getImage()).readRasters({ samples: [0] }))[0];
    if (z.length !== N * N) return null;
    const o = new Float32Array(N * N).fill(1e4); for (let i = 0; i < z.length; i++) if (z[i] > -100) o[i] = z[i];
    return o;
  } catch (e) { if (k >= 4) throw Error('swissALTI3D illisible (' + e.message + ')'); await new Promise(f => setTimeout(f, 800 * 2 ** k)); }
}

// --- Ouverture morphologique : le terrain sans ce qui est plus étroit que 2r+1 mailles ---
function minmax(z, r, sg) {
  const t = new Float32Array(N * N), o = new Float32Array(N * N), Q = new Int32Array(N + r + 2);
  const line = (a, b, f, st) => {
    let i0 = 0, i1 = 0;
    for (let i = 0; i < N + r; i++) {
      if (i < N) { const v = sg * a[f + i * st]; while (i1 > i0 && sg * a[f + Q[i1 - 1] * st] >= v) i1--; Q[i1++] = i; }
      const c = i - r;
      if (c >= 0) { while (Q[i0] < c - r) i0++; b[f + c * st] = a[f + Q[i0] * st]; }
    }
  };
  for (let y = 0; y < N; y++) line(z, t, y * N, 1);
  for (let x = 0; x < N; x++) line(t, o, x, N);
  return o;
}
// Remplace chaque maille par la 3e plus basse de ses 9 voisines : un feuillage percé retombe au sol, un bloc reste
function rank(z) {
  const o = z.slice(), v = new Float32Array(9), D = [-N - 1, -N, -N + 1, -1, 0, 1, N - 1, N, N + 1];
  for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {
    const k = y * N + x;
    for (let i = 0; i < 9; i++) { const a = z[k + D[i]]; let j = i; while (j && v[j - 1] > a) { v[j] = v[j - 1]; j--; } v[j] = a; }
    o[k] = v[2];
  }
  return o;
}
const opening = (z, r) => minmax(minmax(z, r, 1), r, -1);
// Somme sur un carré de 2r+1 mailles
function somme(v, r) {
  const t = new Float32Array(N * N), o = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = -r, q = 0; x < N; x++) { if (x + r < N) q += v[y * N + x + r]; if (x > r) q -= v[y * N + x - r - 1]; if (x >= 0) t[y * N + x] = q; }
  for (let x = 0; x < N; x++) for (let y = -r, q = 0; y < N; y++) { if (y + r < N) q += t[(y + r) * N + x]; if (y > r) q -= t[(y - r - 1) * N + x]; if (y >= 0) o[y * N + x] = q; }
  return o;
}
// Terrain sans objets de moins de 15 m. La pente moyenne est retirée d'abord : sinon tout un versant raide ressort comme une seule bosse
function terrainNu(s) {
  const r = 20, G = opening(s, 15), z0 = G[0], d = new Float32Array(N * N);
  for (let i = 0; i < d.length; i++) d[i] = G[i] - z0;      // petits nombres : pas de perte de précision dans la somme
  const m = somme(d, r), n = i => Math.min(i, r) + Math.min(N - 1 - i, r) + 1;
  for (let y = 0, k = 0; y < N; y++) for (let x = 0; x < N; x++, k++) { m[k] = m[k] / (n(x) * n(y)) + z0; d[k] = s[k] - m[k]; }
  const o = opening(d, 15);
  for (let i = 0; i < o.length; i++) o[i] += m[i];
  return o;
}

function fillHoles(z) {
  for (let it = 0; it < 40; it++) {
    const c = z.slice(); let miss = 0;
    for (let i = 0; i < z.length; i++) if (c[i] > 9e3) {
      const x = i % N; let m = 1e4;
      if (x && c[i - 1] < m) m = c[i - 1];
      if (x < N - 1 && c[i + 1] < m) m = c[i + 1];
      if (i >= N && c[i - N] < m) m = c[i - N];
      if (i < N * (N - 1) && c[i + N] < m) m = c[i + N];
      z[i] = m; if (m > 9e3) miss++;
    }
    if (!miss) break;
  }
}
function hull(P) {                          // enveloppe convexe
  P.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = Q => { const h = []; for (const p of Q) { while (h.length > 1) { const [a, b] = h.slice(-2); if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) <= 0) h.pop(); else break; } h.push(p); } h.pop(); return h; };
  return half(P).concat(half(P.reverse()));
}
const ramp = (v, bad, good) => Math.max(0, Math.min(1, (v - bad) / (good - bad)));

// --- Isolement : un bloc tombe tout autour, un talus ou un mur de terrasse d'un seul côté ---
// Rend, sur 24 directions, la chute au bord du bloc en 2,5 m, pente naturelle du terrain retirée
function isolement(z, w, h, px, top) {
  let sx = 0, sy = 0; const inn = new Set(px);
  for (const k of px) { sx += k % w; sy += (k - k % w) / w; }
  sx /= px.length; sy /= px.length;
  const R = Math.min(32, Math.max(18, Math.ceil(Math.sqrt(px.length) * 1.3 + 11))), P = [];
  for (let y = Math.max(0, Math.round(sy) - R); y < Math.min(h, sy + R); y += 2) for (let x = Math.max(0, Math.round(sx) - R); x < Math.min(w, sx + R); x += 2) if (!inn.has(y * w + x)) P.push([(x - sx) / 2, (y - sy) / 2, z[y * w + x]]);
  // plan du terrain, en écartant peu à peu ce qui en sort (arbres, maisons, autres blocs)
  let a = 0, b = 0, keep = P;
  for (let it = 0; it < 5 && keep.length > 20; it++) {
    let n = 0, X = 0, Y = 0, Z = 0, xx = 0, yy = 0, xy = 0, xz = 0, yz = 0;
    for (const [x, y, v] of keep) { n++; X += x; Y += y; Z += v; xx += x * x; yy += y * y; xy += x * y; xz += x * v; yz += y * v; }
    X /= n; Y /= n; Z /= n; xx = xx / n - X * X; yy = yy / n - Y * Y; xy = xy / n - X * Y; xz = xz / n - X * Z; yz = yz / n - Y * Z;
    const D = xx * yy - xy * xy || 1; a = (xz * yy - yz * xy) / D; b = (yz * xx - xz * xy) / D; const c = Z - a * X - b * Y;
    const e = keep.map(([x, y, v]) => Math.abs(v - a * x - b * y - c)), m = Math.max(.6, e.slice().sort((p, q) => p - q)[e.length >> 1] * 3);
    keep = P.filter(([x, y, v]) => Math.abs(v - a * x - b * y - c) < m);
  }
  const d = [];
  for (let q = 0; q < 24; q++) {
    const u = Math.cos(q * Math.PI / 12), v = Math.sin(q * Math.PI / 12), L = []; let e = 0;
    for (let r = 0; r < 60; r++) { const x = Math.round(sx + u * r), y = Math.round(sy + v * r); if (x < 0 || y < 0 || x >= w || y >= h) break; if (inn.has(y * w + x)) e = r; else if (r > e + 8) break; L.push(z[y * w + x]); }
    let best = -9;
    for (let i = Math.max(0, e - 6); i < Math.min(L.length - 1, e + 3); i++) { let m = L[i]; for (let j = i; j <= i + 5 && j < L.length; j++) if (L[j] < m) m = L[j]; if (L[i] - m > best) best = L[i] - m; }
    d.push(best + 2.5 * Math.min(0, a * u + b * v));
  }
  const t = d.slice().sort((p, q) => p - q);
  return { tour: d.filter(v => v > Math.max(1, .35 * top)).length / 24, q25: t[6], med: t[12] };
}

// --- Contexte : maisons, routes, arbres isolés et rochers connus (carte vectorielle swisstopo) ---
const CONNUS = [[2561670, 1122451, 'Pierre des Marmettes']];   // une maison est posée dessus : sans exception, elle serait écartée
const wmN = 2 ** 14, wmW = 20037508.342789244;
function lv95(tx, ty) {                     // tuile zoom 14 → MN95 (formules swisstopo, précision d'environ 1 m)
  const lo = tx / wmN * 360 - 180, la = Math.atan(Math.sinh(Math.PI * (1 - 2 * ty / wmN))) * 180 / Math.PI;
  const l = (lo * 3600 - 26782.5) / 1e4, p = (la * 3600 - 169028.66) / 1e4;
  return [2600072.37 + 211455.93 * l - 10938.51 * l * p - .36 * l * p * p - 44.54 * l ** 3, 1200147.07 + 308807.95 * p + 3745.25 * l * l + 76.63 * p * p - 194.56 * l * l * p + 119.79 * p ** 3];
}
function tuileDe(E, NN) {
  const y = (E - 2.6e6) / 1e6, x = (NN - 1.2e6) / 1e6;
  const lo = (2.6779094 + 4.728982 * y + .791484 * y * x + .1306 * y * x * x - .0436 * y ** 3) * 100 / 36, la = (16.9023892 + 3.238272 * x - .270978 * y * y - .002528 * x * x - .0447 * y * y * x - .014 * x ** 3) * 100 / 36;
  return [(lo + 180) / 360 * wmN, (1 - Math.asinh(Math.tan(la * Math.PI / 180)) / Math.PI) / 2 * wmN];
}
function lireTuile(b, tx, ty, on) {         // lecteur minimal du format « Mapbox Vector Tile »
  let p = 0; const T = new TextDecoder();
  const vi = () => { let r = 0, m = 1, c; do { c = b[p++]; r += (c & 127) * m; m *= 128; } while (c & 128); return r; };
  const msg = (end, f) => { while (p < end) { const t = vi(), n = t >> 3, w = t & 7; if (w === 2) { const l = vi(), e = p + l; f(n, e); p = e; } else if (w === 0) f(n, 0, vi()); else { const e = p + (w === 5 ? 4 : 8); f(n, e); p = e; } } };
  msg(b.length, (n, e) => {
    if (n !== 3) return;
    let nom = '', ext = 4096; const K = [], V = [], F = [];
    msg(e, (k, e2, v) => {
      if (k === 1) nom = T.decode(b.subarray(p, e2)); else if (k === 5) ext = v; else if (k === 3) K.push(T.decode(b.subarray(p, e2)));
      else if (k === 4) { let x = null; msg(e2, (q, e3, v3) => { x = q === 1 ? T.decode(b.subarray(p, e3)) : v3; }); V.push(x); }
      else if (k === 2) { const f = { t: [], g: [] }; msg(e2, (q, e3) => { if (q === 2 || q === 4) { const o = q === 2 ? f.t : f.g; while (p < e3) o.push(vi()); } }); F.push(f); }
    });
    if (!/^(building|transportation|landcover|landcover_pt|landuse|poi|water|waterway)$/.test(nom)) return;
    for (const f of F) {
      const g = {}; for (let i = 0; i < f.t.length; i += 2) g[K[f.t[i]]] = V[f.t[i + 1]];
      const R = []; let x = 0, y = 0, ring;
      for (let i = 0; i < f.g.length;) { const h = f.g[i++], c = h & 7; if (c === 7) { ring && ring.push(ring[0]); continue; } for (let j = h >> 3; j--;) { const a = f.g[i++], d = f.g[i++]; x += (a >>> 1) ^ -(a & 1); y += (d >>> 1) ^ -(d & 1); if (c === 1) R.push(ring = []); ring.push(lv95(tx + x / ext, ty + y / ext)); } }
      on(nom, g, R);
    }
  });
}
const cartes = new Map();                   // tuiles déjà lues, partagées entre dalles voisines
function carte(x, y) {
  const k = x + '/' + y;
  if (!cartes.has(k)) {
    if (cartes.size > 80) cartes.delete(cartes.keys().next().value);
    const p = (async () => {
      for (let i = 0; ; i++) try {
        const r = await fetch(`https://vectortiles.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0/14/${k}.pbf`);
        if (r.status >= 500 || r.status === 429) throw 0;
        return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
      } catch (e) { if (i > 3) throw Error('Carte swisstopo indisponible'); await new Promise(f => setTimeout(f, 800 * 2 ** i)); }
    })();
    p.catch(() => cartes.delete(k)); cartes.set(k, p);
  }
  return cartes.get(k);
}
async function lireCarte(E0, N0, E1, N1, on) {
  const c = [[E0, N0], [E1, N0], [E0, N1], [E1, N1]].map(([a, b]) => tuileDe(a, b)), X = c.map(v => v[0]), Y = c.map(v => v[1]), L = [];
  for (let x = Math.floor(Math.min(...X)); x <= Math.max(...X); x++) for (let y = Math.floor(Math.min(...Y)); y <= Math.max(...Y); y++) L.push([x, y, carte(x, y)]);
  await Promise.all(L.map(l => l[2]));
  for (const [x, y, p] of L) { const b = await p; if (b) lireTuile(b, x, y, on); }
}
async function contexte(X0, Y0) {
  const C = { bat: [], route: [], arbre: [], roc: CONNUS.slice() };
  const box = R => { let a = 1e9, b = 1e9, c = -1e9, d = -1e9; for (const r of R) for (const [x, y] of r) { if (x < a) a = x; if (x > c) c = x; if (y < b) b = y; if (y > d) d = y; } return [a, b, c, d]; };
  await lireCarte(X0 - 60, Y0 - 60, X0 + 1060, Y0 + 1060, (nom, g, R) => {
      if (nom === 'building') C.bat.push({ R, B: box(R) });
      else if (nom === 'transportation') { if (/^(motorway|trunk|primary|secondary|tertiary|minor|busway|rail)$/.test(g.class)) C.route.push({ R, B: box(R) }); }
      else if (nom === 'poi') { if (g.class === 'stone' && g.name) for (const r of R) for (const p of r) C.roc.unshift([...p, g.name]); }
      else if (nom === 'landcover_pt') for (const r of R) for (const p of r) if (g.class === 'tree') C.arbre.push(p); else if (g.class === 'rock') C.roc.push(p);
  });
  return C;
}
function distance(P, L, plein) {            // en mètres, 99 au-delà de 40 m, 0 à l'intérieur
  let m = 99;
  for (const { R, B } of L) {
    if (P[0] < B[0] - 40 || P[0] > B[2] + 40 || P[1] < B[1] - 40 || P[1] > B[3] + 40) continue;
    let k = false;
    for (const r of R) for (let i = 1; i < r.length; i++) {
      const [ax, ay] = r[i - 1], [bx, by] = r[i], dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((P[0] - ax) * dx + (P[1] - ay) * dy) / (dx * dx + dy * dy || 1)));
      m = Math.min(m, Math.hypot(P[0] - ax - t * dx, P[1] - ay - t * dy));
      if (plein && (ay > P[1]) !== (by > P[1]) && P[0] < dx * (P[1] - ay) / dy + ax) k = !k;
    }
    if (k) return 0;
  }
  return m;
}
const proche = (P, L) => { let m = 99, n; for (const q of L) { const d = Math.hypot(P[0] - q[0], P[1] - q[1]); if (d < m) { m = d; n = q[2]; } } return [m, n]; };

// --- Accès : temps de marche depuis la route la plus proche ---
// Grille de 10 m sur 5 km de côté autour de la dalle. Un sentier se suit à la vitesse de Tobler, hors sentier on va moitié
// moins vite, puis de plus en plus lentement ; on ne passe ni les pentes de plus de 50° ni les rivières (sauf pont). lire(i, j) rend le relief d'une dalle voisine.
const GA = 500;
async function relief10(url) {              // dalle de 2 m lue dans une version réduite : quelques dizaines de Ko
  if (typeof GeoTIFF === 'undefined') importScripts('https://cdn.jsdelivr.net/npm/geotiff@2.1.3/dist-browser/geotiff.js');
  for (let k = 0; ; k++) try { return (await (await GeoTIFF.fromUrl(url)).readRasters({ width: 100, height: 100, samples: [0] }))[0]; }
  catch (e) { if (k >= 3) return null; await new Promise(f => setTimeout(f, 800 * 2 ** k)); }
}
async function acces(X0, Y0, lire) {
  const M = GA * GA, z = new Float32Array(M).fill(NaN), E0 = X0 - 2000, N1 = Y0 + 3000, L = [];
  for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) L.push((async () => {
    const d = await lire(i - 2, j - 2); if (!d) return;
    for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) { const v = d[y * 100 + x]; if (v > -100) z[((4 - j) * 100 + y) * GA + i * 100 + x] = v; }
  })());
  await Promise.all(L);
  if (!(z[250 * GA + 250] > -100)) throw Error('Relief indisponible');   // accès inconnu plutôt que faux
  const sol = new Uint8Array(M);            // 1 eau, 2 sentier, 3 route
  const trait = (R, v) => { for (const r of R) for (let i = 1; i < r.length; i++) {
    const [a, b] = r[i - 1], [c, d] = r[i], n = Math.max(1, Math.ceil(Math.hypot(c - a, d - b) / 4));
    for (let q = 0; q <= n; q++) { const x = Math.floor((a + (c - a) * q / n - E0) / 10), y = Math.floor((N1 - b - (d - b) * q / n) / 10); if (x >= 0 && y >= 0 && x < GA && y < GA && sol[y * GA + x] < v) sol[y * GA + x] = v; }
  } };
  const plein = R => { let lo = 1e9, hi = -1e9; for (const r of R) for (const p of r) { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; }
    for (let y = Math.max(0, Math.floor((N1 - hi) / 10)); y <= Math.min(GA - 1, (N1 - lo) / 10); y++) {
      const n = N1 - y * 10 - 5, X = []; for (const r of R) for (let i = 1; i < r.length; i++) { const [a, b] = r[i - 1], [c, d] = r[i]; if ((b > n) !== (d > n)) X.push(a + (n - b) / (d - b) * (c - a)); }
      X.sort((a, b) => a - b); for (let i = 1; i < X.length; i += 2) for (let x = Math.max(0, Math.ceil((X[i - 1] - E0) / 10 - .5)); x < Math.min(GA, (X[i] - E0) / 10 - .5); x++) if (!sol[y * GA + x]) sol[y * GA + x] = 1;
    } };
  await lireCarte(E0, Y0 - 2000, X0 + 3000, N1, (nom, g, R) => {
    if (nom === 'water' && /lake|river/.test(g.class)) plein(R); else if (nom === 'waterway' && g.class === 'river' && g.brunnel !== 'tunnel') trait(R, 1);
    else if (nom === 'transportation' && g.brunnel !== 'tunnel') {
      if (/^(trunk|primary|secondary|tertiary|minor)$/.test(g.class)) trait(R, 3);
      else if (/^(track|path|footway|service|pedestrian|mask_terrain)$/.test(g.class)) trait(R, 2);
    }
  });
  const pente = new Float32Array(M).fill(9);
  for (let y = 1; y < GA - 1; y++) for (let x = 1; x < GA - 1; x++) { const k = y * GA + x, p = Math.hypot(z[k + 1] - z[k - 1], z[k + GA] - z[k - GA]) / 20; if (p >= 0) pente[k] = p; }
  // Dijkstra depuis toutes les routes à la fois ; la file est rangée par tranches d'une seconde
  const MAX = 7200, t = new Float32Array(M).fill(1e9), src = new Int32Array(M).fill(-1), file = Array.from({ length: MAX + 1 }, () => []);
  for (let k = 0; k < M; k++) if (sol[k] === 3 && z[k] > -100) { t[k] = 0; src[k] = k; file[0].push(k); }
  for (let s = 0; s <= MAX; s++) for (let q = 0; q < file[s].length; q++) {
    const k = file[s][q], x = k % GA, y = (k - x) / GA; if (Math.floor(t[k]) !== s) continue;
    if (!x || !y || x === GA - 1 || y === GA - 1) continue;
    for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) if (a || b) {
      const u = k + a * GA + b; if (t[u] <= t[k] || !(z[u] > -100) || sol[u] === 1 || (a && b && (sol[k + a * GA] === 1 || sol[k + b] === 1) && !(sol[u] > 1 && sol[k] > 1))) continue;   // ni l'eau, ni en diagonale entre deux mailles d'eau
      const piste = sol[u] > 1 && sol[k] > 1; if (!piste && pente[u] > 1.2) continue;
      const d = a && b ? 14.14 : 10, i = Math.max(-.7, Math.min(piste ? .7 : 2, (z[u] - z[k]) / d));
      const v = 6 / 3.6 * Math.exp(-3.5 * Math.abs(i + .05)) * (piste ? 1 : .5 * (1 - .75 * ramp(pente[u], .5, 1.2)));
      const n = t[k] + d / v; if (n < t[u] && n <= MAX) { t[u] = n; src[u] = src[k]; file[Math.floor(n)].push(u); }
    }
  }
  return (e, n) => {                        // [minutes de marche ou -1, pente du terrain en degrés, dénivelé]
    const x = Math.floor((e - E0) / 10), y = Math.floor((N1 - n) / 10), P = []; let m = 1e9, k0 = -1;
    for (let q = 0; q < 3 && k0 < 0; q++) for (let j = -q; j <= q; j++) for (let i = -q; i <= q; i++) { const k = (y + j) * GA + x + i; if (t[k] < m) { m = t[k]; k0 = k; } }   // au pied du bloc, sinon au plus près
    for (let j = -3; j < 4; j++) for (let i = -3; i < 4; i++) {
      const k = (y + j) * GA + x + i; if (pente[k] < 9) P.push(pente[k]);
    }
    P.sort((a, b) => a - b);
    return [k0 < 0 ? -1 : Math.round(m / 60), P.length ? Math.round(Math.atan(P[P.length >> 1]) * 57.3) : -1, k0 < 0 ? 0 : Math.round(z[k0] - z[src[k0]])];
  };
}
// Bloc ou bout de versant ? Appris sur plus de 100 points triés sur le terrain. Une « hauteur » qui vient surtout de la pente,
// un contour qui ne tombe que d'un côté : c'est un talus. Rend une probabilité ; q = mesures gardées avec le bloc.
function versant(q, h, a) {
  const pente = q[6], iso = q[7], tour = q[9];
  return 1 / (1 + Math.exp(3.7 + .97 * Math.log(.15 + pente * Math.sqrt(a) / h) - 3.01 * iso - 3.01 * tour));
}
// Points classés « bâtiment » ou « ouvrage » par swisstopo : même une petite part trahit un mur ou une cabane
const tri = (q, h, a) => ramp(versant(q, h, a), .2, .45) * ramp(q[4], .45, .12) * ramp(q[5], .7, .35);

// --- Blocs collés à la pente ---
// Le terrain rejoint leur sommet en amont : ils ne ressortent pas comme une bosse. On cherche donc une face courte et bien
// plus raide que la pente autour, qui tourne autour du bloc et dépasse de chaque côté. Un talus ne fait ni l'un ni l'autre.
function adosses(z, X0, Y0, C, blobs) {
  const M = N * N, z0 = z[0], d = new Float32Array(M), r = 20, nb = i => Math.min(i, r) + Math.min(N - 1 - i, r) + 1;
  for (let i = 0; i < M; i++) d[i] = z[i] - z0;
  const m = somme(d, r), R = new Uint8Array(M), res = [];
  for (let y = 0, k = 0; y < N; y++) for (let x = 0; x < N; x++, k++) m[k] /= nb(x) * nb(y);
  for (let y = 12; y < N - 12; y++) for (let x = 12; x < N - 12; x++) {      // mailles bien plus raides que la pente moyenne
    const k = y * N + x, g = Math.hypot(z[k + 1] - z[k - 1], z[k + N] - z[k - N]); if (g < 1.4) continue;
    if (g > Math.hypot(m[k + 10] - m[k - 10], m[k + 10 * N] - m[k - 10 * N]) / 10 + .9) R[k] = 1;
  }
  const dens = somme(R, 40), own = new Uint8Array(M), med = l => l.sort((a, b) => a - b)[l.length >> 1];
  for (let k0 = 0; k0 < M; k0++) if (R[k0] && !own[k0]) {
    const px = [k0]; own[k0] = 1;
    for (let i = 0; i < px.length; i++) for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) { const u = px[i] + a * N + b; if (R[u] && !own[u]) { own[u] = 1; px.push(u); } }
    const n = px.length; if (n < 6 || n > 400) continue;
    let sx = 0, sy = 0, gx = 0, gy = 0, c2 = 0, s2 = 0, fl = 0, zt = -1e9;
    for (const k of px) {
      const x = z[k - 1] - z[k + 1], y = z[k - N] - z[k + N], t = Math.hypot(x, y); sx += k % N; sy += (k - k % N) / N; gx += x; gy += y; c2 += x / t; s2 += y / t; fl += t / n;
      if (z[k] > zt) zt = z[k];
    }
    sx /= n; sy /= n; if (Math.min(sx, sy) < 25 || Math.max(sx, sy) > N - 26) continue;
    const q = Math.hypot(gx, gy) || 1, kc = Math.round(sy) * N + Math.round(sx); gx /= q; gy /= q;       // direction de la face, vers le bas
    const mx = (m[kc - 10] - m[kc + 10]) / 10, my = (m[kc - 10 * N] - m[kc + 10 * N]) / 10, p = Math.hypot(mx, my), pd = Math.max(0, mx * gx + my * gy);
    let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
    for (const k of px) { const x = k % N - sx, y = (k - k % N) / N - sy, a = x * gx + y * gy, b = y * gx - x * gy; if (a < a0) a0 = a; if (a > a1) a1 = a; if (b < b0) b0 = b; if (b > b1) b1 = b; }
    const at = (a, b) => { const x = Math.round(sx + a * gx - b * gy), y = Math.round(sy + a * gy + b * gx); return z[Math.max(0, Math.min(N - 1, y)) * N + Math.max(0, Math.min(N - 1, x))]; };
    const H = [], P = [], cote = [];
    for (let b = Math.ceil(b0); b <= b1; b++) {                               // hauteur de la face, pente ambiante déduite
      let hi = 0; for (let a = Math.floor(a0) - 3; a <= a1 + 2; a++) for (let e = 2; e <= 8; e++) hi = Math.max(hi, at(a, b) - at(a + e, b) - pd * e * .5);
      H.push(hi); P.push((at(a1 + 2, b) - at(a1 + 8, b)) / 3);
    }
    const h = H.sort((a, b) => a - b)[H.length * .75 | 0] || 0; if (h < 2) continue;
    const a = (a0 + a1) / 2 - 3, haut = at(a, (b0 + b1) / 2);
    for (const s of [-1, 1]) { const l = []; for (let e = 4; e <= 12; e += 2) l.push(haut - at(a, s > 0 ? b1 + e : b0 - e)); cote.push(med(l)); }
    const L = (b1 - b0 + 1) / 2, D = (a1 - a0 + 1) / 2, tour = 1 - Math.hypot(c2, s2) / n, de = (dens[kc] - n) / 6561, pied = med(P), lo = Math.min(...cote) / h, up = Math.max(...cote) / h;
    let c = ramp(lo, .1, .5) * ramp(up, .3, .6) * ramp(tour, .04, .2) * ramp(de, .12, .05) * ramp(pied, 1.1, .7) * ramp(L, 22, 16) * ramp(L, 1.5, 3) * ramp(fl, 1.5, 1.9) * ramp(p, 1.2, .9);
    if (c < .3) continue;
    const e = X0 + sx * PX + .25, no = Y0 + 1000 - sy * PX - .25; let dB = 99, dR = 99;
    if (C) { dB = distance([e, no], C.bat, true); dR = distance([e, no], C.route); c *= (.15 + .85 * ramp(dB, 5, 15)) * (.3 + .7 * ramp(dR, 3, 9)); }   // murs de soutènement
    if (c < .3 || blobs.some(b => b.c >= 40 && Math.hypot(b.e - e, b.n - no) < Math.max(4, Math.sqrt(b.a / Math.PI) + 2))) continue;
    const rim = []; for (const k of px) { const x = k % N, y = (k - x) / N; rim.push([x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]); }
    res.push({ e: +e.toFixed(1), n: +no.toFixed(1), h: +h.toFixed(1), f: +h.toFixed(1), a: Math.round(n / 4), L: +Math.max(L, D).toFixed(1), W: +Math.min(L, D).toFixed(1), z: Math.round(zt), c: Math.round(100 * c), ad: 1,
      q: [p, pied, de, tour, lo, up, fl, L, D, dB, dR].map(v => +v.toFixed(2)), p: hull(rim).map(([x, y]) => [+(X0 + x * PX).toFixed(1), +(Y0 + 1000 - y * PX).toFixed(1)]) });
  }
  return res;
}

// Met à niveau des résultats déjà calculés, sans relire le LiDAR : tri (version 5 seulement, il est déjà fait ensuite),
// blocs collés à la pente si le relief est fourni, accès
const niveau = (blobs, v, C, f, alti, X0, Y0) => {
  const o = blobs.filter(b => !b.ad).map(b => ({ ...b, c: v > 5 || b.name || C && b.h >= 2 && proche([b.e, b.n], C.roc)[0] < 9 ? b.c : Math.round(b.c * tri(b.q, b.h, b.a)) })).filter(b => b.c >= 10);
  if (alti) { fillHoles(alti); o.push(...adosses(alti, X0, Y0, C, o)); }
  if (f) for (const b of o) b.r = f(b.e, b.n);
  return o;
};

// Retire le feuillage maille par maille : là où presque aucun dernier écho (< 20 %, sur 2,5 m) ne s'arrête
// sur la surface, on la remplace par la surface sûre la plus proche et la plus basse.
function sansFeuillage(g, low, s0) {
  const M = N * N, r = 2, a = new Float32Array(M), z = s0.slice();
  for (let i = 0; i < M; i++) if (low[i] - s0[i] < .5) a[i] = Math.min(g.near[i], g.last[i] + 2);
  const A = somme(a, r), B = somme(g.last, r);
  for (let i = 0; i < M; i++) if (A[i] < .2 * B[i] && A[i] < 14) z[i] = 1e4;
  fillHoles(z);
  for (let i = 0; i < M; i++) if (z[i] > s0[i]) z[i] = s0[i];
  return opening(z, 1);
}
function detect(g, X0, Y0, dem, C) {
  const low = g.low; fillHoles(low);
  if (dem) return { blobs: passe(g, low, X0, Y0, 'dem', C), s: low };
  // Deux nettoyages : l'un fin, pour les petits rochers dégagés ; l'autre fort, pour ceux que cachent des arbres denses
  const fin = opening(rank(rank(low)), 1), fort = sansFeuillage(g, low, opening(low, 2));
  const blobs = passe(g, fort, X0, Y0, 'fort', C).filter(b => b.c >= 10);
  const ajoute = (L, nom) => { for (const a of L) if (!blobs.some(b => Math.hypot(a.e - b.e, a.n - b.n) < Math.max(3, Math.sqrt(b.a / Math.PI) + 1) && (b.c >= a.c || b.c >= 40))) { a[nom] = 1; blobs.push(a); } };
  ajoute(passe(g, fin, X0, Y0, 'fin', C), 'fin');
  if (g.alti) { fillHoles(g.alti); ajoute(passe(g, g.alti, X0, Y0, 'alti', C).filter(b => b.c >= 10), 'alti'); blobs.push(...adosses(g.alti, X0, Y0, C, blobs)); }
  // Relief : la vraie surface là où le laser l'a touchée, la surface nettoyée ailleurs
  const s = fort.slice(); for (let i = 0; i < s.length; i++) if (low[i] - s[i] < .8) s[i] = low[i];
  for (const b of blobs) if (b.alti || b.ad) {       // bloc vu seulement par swissALTI3D : c'est ce relief-là qu'il faut montrer
    const r = Math.ceil(b.L) + 8, cx = Math.round((b.e - X0) * 2), cy = Math.round((Y0 + 1000 - b.n) * 2);
    for (let y = Math.max(0, cy - r); y <= Math.min(N - 1, cy + r); y++) for (let x = Math.max(0, cx - r); x <= Math.min(N - 1, cx + r); x++) if (Math.hypot(x - cx, y - cy) <= r) s[y * N + x] = g.alti[y * N + x];
  }
  return { blobs, s, fin };
}
function passe(g, s, X0, Y0, mode, C) {
  const low = g.low, dem = mode === 'dem', fort = mode === 'fort', alti = mode === 'alti';
  const ground = terrainNu(s);
  const T = new Float32Array(N * N), seeds = [];
  for (let i = 0; i < T.length; i++) T[i] = s[i] - ground[i];
  for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {
    const k = y * N + x, t = T[k];
    if (t >= 1.5 && t >= T[k - 1] && t >= T[k + 1] && t >= T[k - N] && t >= T[k + N] && t >= T[k - N - 1] && t >= T[k - N + 1] && t >= T[k + N - 1] && t >= T[k + N + 1]) seeds.push(k);
  }
  seeds.sort((a, b) => T[b] - T[a]);
  const own = new Int32Array(N * N), res = [];
  let id = 0;
  for (const k0 of seeds) {
    if (own[k0]) continue;
    id++;
    const top = T[k0], base = Math.max(1, top * .4), px = [k0]; own[k0] = id;
    let sx = 0, sy = 0;
    for (let i = 0; i < px.length; i++) {
      const k = px[i], x = k % N, y = (k - x) / N; sx += x; sy += y;
      if (x && !own[k - 1] && T[k - 1] >= base) { own[k - 1] = id; px.push(k - 1); }
      if (x < N - 1 && !own[k + 1] && T[k + 1] >= base) { own[k + 1] = id; px.push(k + 1); }
      if (y && !own[k - N] && T[k - N] >= base) { own[k - N] = id; px.push(k - N); }
      if (y < N - 1 && !own[k + N] && T[k + N] >= base) { own[k + N] = id; px.push(k + N); }
    }
    const n = px.length, area = n * PX * PX;
    if (area < 3 || area > 700) continue;
    sx /= n; sy /= n;
    if (Math.min(sx, sy) < 8 || Math.max(sx, sy) > N - 8) continue;   // bord de dalle : fausses bosses
    let xx = 0, yy = 0, xy = 0, near = 0, last = 0, face = 0, zt = -1e9;
    let vus = 0, touche = 0; const lis = [], cl = [0, 0, 0, 0], lap = [], rim = [], drop = [], raide = [];
    for (const k of px) {
      const x = k % N, y = (k - x) / N, ax = x - sx, ay = y - sy; xx += ax * ax; yy += ay * ay; xy += ax * ay;
      near += g.near[k]; last += g.last[k]; cl[0] += g.oth[k]; cl[1] += g.sol[k]; cl[2] += g.veg[k]; cl[3] += g.bat[k];
      if (s[k] > zt) zt = s[k];
      if (low[k] - s[k] < .5) { vus++; touche += g.near[k]; }
      if (x < 1 || y < 1 || x > N - 2 || y > N - 2) continue;
      raide.push(Math.hypot(s[k + 1] - s[k - 1], s[k + N] - s[k - N]));
      const inn = own[k - 1] === id && own[k + 1] === id && own[k - N] === id && own[k + N] === id;
      if (inn && fort) lis.push((Math.abs(s[k - 1] + s[k + 1] - 2 * s[k]) + Math.abs(s[k - N] + s[k + N] - 2 * s[k])) / 2);
      if (inn) lap.push((Math.abs(low[k - 1] + low[k + 1] - 2 * low[k]) + Math.abs(low[k - N] + low[k + N] - 2 * low[k])) / 2);
      else {
        rim.push([x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]);
        for (const v of [-1, 1, -N, N]) if (own[k + v] !== id)
          { let m = 0; for (let j = 1, u = k; j < 5; j++) { u += v; if (u < 0 || u >= s.length) break; if (s[k] - s[u] > m) m = s[k] - s[u]; } drop.push(m); }
      }
    }
    if (rim.length < 3) continue;
    drop.sort((a, b) => a - b); face = drop[drop.length * .9 | 0] || 0;
    const tr = (xx + yy) / n / 2, de = Math.sqrt(((xx - yy) / n) ** 2 / 4 + (xy / n) ** 2);
    const L = 4 * Math.sqrt(tr + de) * PX, W = Math.max(PX, 4 * Math.sqrt(Math.max(0, tr - de)) * PX);
    lap.sort((a, b) => a - b); lis.sort((a, b) => a - b); raide.sort((a, b) => a - b);
    const rough = lap.length ? lap[lap.length >> 1] : 9, all = cl[0] + cl[1] + cl[2] + cl[3] || 1;
    const gx = Math.max(16, Math.min(N - 17, Math.round(sx))), gk = Math.max(16, Math.min(N - 17, Math.round(sy))) * N + gx;
    const slope = Math.hypot(ground[gk + 16] - ground[gk - 16], ground[gk + 16 * N] - ground[gk - 16 * N]) / 16;
    // mesures gardées avec chaque bloc : elles permettent de corriger la certitude sans rescanner
    const iso = drop.filter(v => v > top * .35).length / drop.length;       // part du contour qui tombe vraiment
    const H2 = hull(rim); let ah = 0; for (let i = 0, j = H2.length - 1; i < H2.length; j = i++) ah += H2[j][0] * H2[i][1] - H2[i][0] * H2[j][1];
    const f = { p: slope, r: rough, s: near / Math.max(1, last), g: cl[1] / all, v: cl[2] / all, b: cl[3] / all, o: cl[0] / all };
    f.t = vus / n; f.i = Math.min(1, touche / Math.max(1, last)); f.l = lis.length ? lis[lis.length >> 1] : 9;
    let c = alti ? trustAlti(f, L, W, area, top) : fort ? trustFort(f, L, W, area, top) : trust(f, L, W, area, top, dem), nom, S = { tour: 1, q25: 9, med: 9 }, dB = 99, dR = 99, dA = 99;
    if (!c) continue;
    if (!dem) S = isolement(s, N, N, px, top);
    c *= ramp(S.tour, .35, .65) * ramp(S.q25, .3, 1.2) * ramp(S.q25 / top, .05, .22);
    const fl = raide.length ? raide[raide.length * .85 | 0] : 9; c *= ramp(fl, .6, .9);   // flancs trop doux : une butte sur laquelle on marche
    c *= dem ? 1 : tri([0, 0, 0, 0, f.b, f.o, slope, iso, 0, S.tour], top, area);
    if (C) {
      const P = [X0 + sx * PX, Y0 + 1000 - sy * PX], [dn, nm] = proche(P, C.roc);
      dB = distance(P, C.bat, true); dR = distance(P, C.route); dA = proche(P, C.arbre)[0];
      if (dn < 9 && top >= 2) { c = Math.max(c, .9); nom = nm; }                   // rocher recensé par swisstopo
      else c *= (.15 + .85 * ramp(dB, 5, 20)) * (.3 + .7 * ramp(dR, 3, 9)) * (dA < 3 ? .3 : 1);
      if (!nom && area < 12 && top / W > 1.2) c *= .6;                              // petite colonne : souvent un arbre
    }
    c = Math.round(100 * c);
    if (!c) continue;
    res.push({ e: X0 + sx * PX + .25, n: Y0 + 1000 - sy * PX - .25, h: +top.toFixed(1), f: +Math.max(face, top * .5).toFixed(1), a: Math.round(area),
      L: +L.toFixed(1), W: +W.toFixed(1), z: Math.round(zt), c,
      q: [rough, f.s, f.g, f.v, f.b, f.o, slope, iso, area / Math.max(1, Math.abs(ah) / 2 * PX * PX), S.tour, S.q25, S.med, dB, dR, dA, f.t, f.i, fl].map(v => +v.toFixed(2)),
      ...(nom ? { name: nom } : {}),
      p: H2.map(([x, y]) => [+(X0 + x * PX).toFixed(1), +(Y0 + 1000 - y * PX).toFixed(1)]) });
  }
  return res;
}
// Certitude de 0 à 1 : r = rugosité (feuillage), s = échos arrêtés par la surface, b = part de points « bâtiment », p = pente autour (falaise)
function trust(f, L, W, area, h, dem) {
  const shape = ramp(L / W, 5, 2.2) * ramp(h / Math.sqrt(area), .1, .35) * ramp(f.p, 1.5, .9);
  return dem ? .5 * shape : shape * ramp(f.r, .95, .3) * ramp(h / W, 5, 3) * ramp(f.s, .2, .6) * ramp(f.b, .6, .25);
}
// Sous les arbres : i = part des derniers échos arrêtés par la surface (feuillage < 0,13, rocher > 0,15), t = part de mailles touchées, l = aspérité
function trustFort(f, L, W, area, h) {
  const min = .16 + .25 * Math.exp((6 - area) / 12);      // plus la forme est petite, plus elle doit être nette
  return ramp(L / W, 5, 2.2) * ramp(h / W, 5, 3) * ramp(h / Math.sqrt(area), .08, .3) * ramp(f.p, 1.5, .9) * ramp(f.i, min * .65, min * 1.15) * ramp(f.t, .12, .28) * ramp(f.l, .8, .35) * ramp(f.b, .6, .25);
}
// swissALTI3D n'a pas d'échos à examiner : seule la forme compte
function trustAlti(f, L, W, area, h) {
  return ramp(L / W, 5, 2.2) * ramp(h / W, 5, 3) * ramp(h / Math.sqrt(area), .08, .3) * ramp(f.p, 1.5, .9);
}
async function gz(buf) { return new Response(new Blob([buf]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(); }

// Nature du terrain autour d'un point : forêt, champ, maisons
async function nature(e, n) {
  const P = [e, n], bat = []; let t = 'Terrain ouvert', rang = 0;
  const dans = R => { let k = false; for (const r of R) for (let i = 1; i < r.length; i++) { const [ax, ay] = r[i - 1], [bx, by] = r[i]; if ((ay > n) !== (by > n) && e < (bx - ax) * (n - ay) / (by - ay) + ax) k = !k; } return k; };
  await lireCarte(e - 45, n - 45, e + 45, n + 45, (nom, g, R) => {
    if (nom === 'building') { let a = 1e9, b = 1e9, c = -1e9, d = -1e9; for (const r of R) for (const [x, y] of r) { a = Math.min(a, x); c = Math.max(c, x); b = Math.min(b, y); d = Math.max(d, y); } return bat.push({ R, B: [a, b, c, d] }); }
    const q = nom === 'landcover' && g.class === 'wood' ? [/forest/.test(g.subclass) ? 'Forêt' : 'Buissons ou bosquet', /forest/.test(g.subclass) ? 3 : 2] : nom === 'landcover' && g.class === 'farmland' ? ['Verger ou culture', 2] : nom === 'landuse' && g.class === 'residential' ? ['Zone habitée', 1] : null;
    if (q && q[1] > rang && dans(R)) [t, rang] = q;
  });
  const d = distance(P, bat, true);
  return t + (d < 30 ? `, à ${Math.round(d)} m d'une maison` : '');
}
self.onmessage = async ev => {
  const j = ev.data;
  const lireAcces = () => j.voisins ? acces(j.X0, j.Y0, (a, b) => { const u = j.voisins[a + ',' + b]; return u && relief10(u); }).catch(() => null) : null;
  try {
    if (j.kind === 'sol') return send('done', { texte: await nature(j.e, j.n) });
    if (j.kind === 'maj') return send('done', { blobs: niveau(j.blobs, j.v, j.X0 > 2e6 ? await contexte(j.X0, j.Y0) : null, await lireAcces(), j.alti ? await readAlti(j.alti) : null, j.X0, j.Y0) });
    const g = makeGrid(j.X0, j.Y0);
    let t = 0;
    const prog = (v, tot) => { if (Date.now() - t > 250) { t = Date.now(); send('prog', { v: Math.min(1, v), tot }); } };
    let tot = 0;
    if (j.kind === 'dem') await readDem(j.url, g);
    else tot = await (j.kind === 'copc' ? readCopc : readZip)(j.url, g, prog);
    send('calc', {});
    if (j.alti) g.alti = await readAlti(j.alti).catch(() => null);
    const C = j.X0 > 2e6 ? await contexte(j.X0, j.Y0).catch(() => null) : null;   // carte vectorielle : Suisse seulement
    const { blobs, s } = detect(g, j.X0, j.Y0, j.kind === 'dem', C);
    if (j.kind === 'dem') return send('done', { blobs });
    const f = await lireAcces(); if (f) for (const b of blobs) b.r = f(b.e, b.n);
    let z0 = 1e9; for (const v of s) if (v < z0) z0 = v;
    const u = new Uint16Array(N * N);
    for (let i = 0; i < u.length; i++) u[i] = Math.min(65535, (s[i] - z0) * 20);   // pas de 5 cm
    const relief = await gz(u.buffer);
    send('done', { blobs, relief, z0, tot }, [relief]);
  } catch (e) { send('fail', { msg: e.message || String(e) }); }
};
