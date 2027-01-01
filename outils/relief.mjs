// Petits carrés de terrain pour la vue 3D : [côté en mailles, pas en m, texte, x ouest, y nord, maille en demi-mètres]
// Chaque maille est prédite par ses voisines ; seul l'écart est écrit, un caractère par maille, ce que gzip réduit très bien.
const A = ' !#$%&()*+,-./0123456789:;=?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_`abcdefghijklmnopqrstuvwxyz{|}~', PAS = .2;
export function coder(z, w, x0, y0, c) {    // z : hauteurs en mètres ; les blocs très incertains (c < 20) sont gardés en mailles de 1 m
  const g = c < 20 ? 2 : 1, n = Math.ceil(w / g), v = new Int32Array(n * n);
  let lo = 1e9; for (const q of z) if (q < lo) lo = q;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let s = 0, k = 0; for (let b = 0; b < g; b++) for (let a = 0; a < g; a++) if (j * g + b < w && i * g + a < w) { s += z[(j * g + b) * w + i * g + a]; k++; }
    v[j * n + i] = Math.min(8000, Math.round((s / k - lo) / PAS));   // borne les trous de données
  }
  let t = '';
  for (let j = 0, k = 0; j < n; j++) for (let i = 0; i < n; i++, k++) {
    const a = i ? v[k - 1] : j ? v[k - n] : 0, b = j ? v[k - n] : a, d = i && j ? v[k - n - 1] : b;
    const e = v[k] - (d >= Math.max(a, b) ? Math.min(a, b) : d <= Math.min(a, b) ? Math.max(a, b) : a + b - d), u = e >= 0 ? 2 * e : -2 * e - 1;
    t += u < A.length - 1 ? A[u] : '~' + String.fromCharCode(256 + Math.min(u, 50000));
  }
  return [n, PAS, t, x0, y0, g];
}
// Premier format : octets en base64, écart avec la maille de gauche
export function ancien([w, pas, code]) {
  const r = Buffer.from(code, 'base64'), o = new Float32Array(w * w);
  for (let j = 0, i = 0; j < w; j++) for (let c = 0, v = 0; c < w; c++, i++) { v = (c ? v : j ? Math.round(o[i - w] / pas) : 0) + r[i] & 255; o[i] = v * pas; }
  return o;
}
