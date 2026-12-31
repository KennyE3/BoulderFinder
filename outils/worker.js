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

function detect(g, X0, Y0, dem) {
  const low = g.low; fillHoles(low);
  const s = dem ? low : opening(rank(rank(low)), 1);   // retire feuillage, troncs et piquets
  const ground = opening(s, 15);            // terrain sans objets de moins de 15 m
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
    const cl = [0, 0, 0, 0], lap = [], rim = [], drop = [];
    for (const k of px) {
      const x = k % N, y = (k - x) / N, ax = x - sx, ay = y - sy; xx += ax * ax; yy += ay * ay; xy += ax * ay;
      near += g.near[k]; last += g.last[k]; cl[0] += g.oth[k]; cl[1] += g.sol[k]; cl[2] += g.veg[k]; cl[3] += g.bat[k];
      if (s[k] > zt) zt = s[k];
      if (x < 1 || y < 1 || x > N - 2 || y > N - 2) continue;
      const inn = own[k - 1] === id && own[k + 1] === id && own[k - N] === id && own[k + N] === id;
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
    lap.sort((a, b) => a - b);
    const rough = lap.length ? lap[lap.length >> 1] : 9, all = cl[0] + cl[1] + cl[2] + cl[3] || 1;
    const gx = Math.max(16, Math.min(N - 17, Math.round(sx))), gk = Math.max(16, Math.min(N - 17, Math.round(sy))) * N + gx;
    const slope = Math.hypot(ground[gk + 16] - ground[gk - 16], ground[gk + 16 * N] - ground[gk - 16 * N]) / 16;
    // mesures gardées avec chaque bloc : elles permettent de corriger la certitude sans rescanner
    const iso = drop.filter(v => v > top * .35).length / drop.length;       // part du contour qui tombe vraiment
    const H2 = hull(rim); let ah = 0; for (let i = 0, j = H2.length - 1; i < H2.length; j = i++) ah += H2[j][0] * H2[i][1] - H2[i][0] * H2[j][1];
    const f = { p: slope, r: rough, s: near / Math.max(1, last), g: cl[1] / all, v: cl[2] / all, b: cl[3] / all, o: cl[0] / all };
    const c = Math.round(100 * trust(f, L, W, area, top, dem));
    if (!c && !dem) continue;
    res.push({ e: X0 + sx * PX + .25, n: Y0 + 1000 - sy * PX - .25, h: +top.toFixed(1), f: +Math.max(face, top * .5).toFixed(1), a: Math.round(area),
      L: +L.toFixed(1), W: +W.toFixed(1), z: Math.round(zt), c,
      q: [rough, f.s, f.g, f.v, f.b, f.o, slope, iso, area / Math.max(1, Math.abs(ah) / 2 * PX * PX), drop[drop.length >> 1] || 0].map(v => +v.toFixed(2)),
      p: H2.map(([x, y]) => [+(X0 + x * PX).toFixed(1), +(Y0 + 1000 - y * PX).toFixed(1)]) });
  }
  return { blobs: res, s };
}
// Certitude de 0 à 1 : r = rugosité (feuillage), s = échos arrêtés par la surface, b = part de points « bâtiment », p = pente autour (falaise)
function trust(f, L, W, area, h, dem) {
  const shape = ramp(L / W, 5, 2.2) * ramp(h / Math.sqrt(area), .1, .35) * ramp(f.p, 1.5, .9);
  return dem ? .5 * shape : shape * ramp(f.r, .8, .2) * ramp(f.s, .3, .75) * ramp(f.b, .6, .25);
}
async function gz(buf) { return new Response(new Blob([buf]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(); }

self.onmessage = async ev => {
  const j = ev.data;
  try {
    const g = makeGrid(j.X0, j.Y0);
    let t = 0;
    const prog = (v, tot) => { if (Date.now() - t > 250) { t = Date.now(); send('prog', { v: Math.min(1, v), tot }); } };
    let tot = 0;
    if (j.kind === 'dem') await readDem(j.url, g);
    else tot = await (j.kind === 'copc' ? readCopc : readZip)(j.url, g, prog);
    send('calc', {});
    const { blobs, s } = detect(g, j.X0, j.Y0, j.kind === 'dem');
    if (j.kind === 'dem') return send('done', { blobs });
    let z0 = 1e9; for (const v of s) if (v < z0) z0 = v;
    const u = new Uint16Array(N * N);
    for (let i = 0; i < u.length; i++) u[i] = Math.min(65535, (s[i] - z0) * 20);   // pas de 5 cm
    const relief = await gz(u.buffer);
    send('done', { blobs, relief, z0, tot }, [relief]);
  } catch (e) { send('fail', { msg: e.message || String(e) }); }
};
