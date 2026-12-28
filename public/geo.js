// Rota hesaplari (kerte hatti / rhumb line, deniz mili)
const R_NM = 3440.065, rad = (d) => d * Math.PI / 180, deg = (r) => r * 180 / Math.PI;
const wrap = (d) => ((d + 540) % 360) - 180;
function legInfo(a, b) {
  const p1 = rad(a.lat), p2 = rad(b.lat), dp = p2 - p1, dl = rad(wrap(b.lon - a.lon));
  const dpsi = Math.log(Math.tan(Math.PI / 4 + p2 / 2) / Math.tan(Math.PI / 4 + p1 / 2));
  const q = Math.abs(dpsi) > 1e-10 ? dp / dpsi : Math.cos(p1);
  return { dist: Math.hypot(dp, q * dl) * R_NM, brg: (deg(Math.atan2(dl, dpsi)) + 360) % 360, dp, dl, p1, dpsi };
}
function along(a, b, f) {
  const L = legInfo(a, b), p = L.p1 + L.dp * f;
  let dl = L.dl * f;
  if (Math.abs(L.dpsi) > 1e-10) {
    const psi = (x) => Math.log(Math.tan(Math.PI / 4 + x / 2));
    dl = L.dl * (psi(p) - psi(L.p1)) / L.dpsi;
  }
  return { lat: deg(p), lon: a.lon + deg(dl) };
}
function destination(p, brg, nm) {
  const d = nm / R_NM, p1 = rad(p.lat), t = rad(brg);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(t));
  const dl = Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: deg(p2), lon: p.lon + deg(dl) };
}
// Kalkis ve varis sabit kalir, aradaki rota "nm" kadar yana kayar (+ sancak, - iskele)
function offsetRoute(pts, nm) {
  if (pts.length < 2 || !nm) return pts.slice();
  const total = pts.slice(1).reduce((s, p, i) => s + legInfo(pts[i], p).dist, 0);
  const ramp = Math.min(Math.abs(nm) * 2, total / 4) / total;
  const at = (f) => {
    let left = f * total;
    for (let i = 0; i < pts.length - 1; i++) {
      const L = legInfo(pts[i], pts[i + 1]);
      if (left <= L.dist || i === pts.length - 2) return { ...along(pts[i], pts[i + 1], L.dist ? left / L.dist : 0), brg: L.brg };
      left -= L.dist;
    }
  };
  const fr = [ramp, 1 - ramp];
  let cum = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    cum += legInfo(pts[i - 1], pts[i]).dist;
    if (cum / total > ramp && cum / total < 1 - ramp) fr.push(cum / total);
  }
  const mid = fr.sort((a, b) => a - b).map((f) => { const p = at(f); return destination(p, p.brg + 90, nm); });
  return [pts[0], ...mid, pts[pts.length - 1]];
}
// Rota boyunca ornek noktalar
function samples(pts, step) {
  const out = [];
  let done = 0, next = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const L = legInfo(pts[i], pts[i + 1]);
    while (next < done + L.dist) {
      out.push({ ...along(pts[i], pts[i + 1], (next - done) / L.dist), nm: next, brg: L.brg });
      next += step;
    }
    done += L.dist;
    if (i === pts.length - 2) out.push({ ...pts[i + 1], nm: done, brg: L.brg });
  }
  return { list: out, total: done };
}
if (typeof module !== 'undefined') module.exports = { legInfo, along, destination, offsetRoute, samples };
