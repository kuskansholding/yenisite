// Trafik ayrim duzenleri (separasyon) - OpenStreetMap'teki deniz isaretlerinden
function createTssLayer(map, onNote) {
  const layer = L.layerGroup().addTo(map), done = new Set();
  let on = true, timer;
  async function load() {
    if (!on || map.getZoom() < 8) return;
    const b = map.getBounds().pad(0.2), step = 1;
    const box = [Math.floor(b.getSouth() / step), Math.floor(b.getWest() / step), Math.ceil(b.getNorth() / step), Math.ceil(b.getEast() / step)].map((v) => v * step);
    const key = box.join(',');
    if (done.has(key)) return;
    done.add(key);
    const q = `[out:json][timeout:25];way["seamark:type"~"^(separation_zone|separation_lane|separation_line|separation_boundary|separation_crossing|separation_roundabout|inshore_traffic_zone|precautionary_area)$"](${key});out geom tags;`;
    try {
      const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: q }) });
      if (!r.ok) throw new Error(r.status);
      for (const w of (await r.json()).elements) draw(w);
      onNote('');
    } catch { done.delete(key); onNote('Ayrım şeritleri şu an alınamadı'); }
  }
  const seen = new Set();
  function draw(w) {
    if (seen.has(w.id) || !w.geometry) return;
    seen.add(w.id);
    const pts = w.geometry.map((p) => [p.lat, p.lon]), type = w.tags['seamark:type'];
    const closed = pts.length > 3 && pts[0][0] === pts.at(-1)[0] && pts[0][1] === pts.at(-1)[1];
    const style = { interactive: false, color: '#c2338a', weight: type === 'separation_line' ? 4 : 1.5, opacity: 0.75,
      fillOpacity: type === 'separation_zone' ? 0.4 : 0.12, dashArray: /boundary|inshore|precaution/.test(type) ? '6 5' : null };
    (closed ? L.polygon(pts, style) : L.polyline(pts, style)).addTo(layer);
    // serit: OSM cizim yonu trafik yonudur
    if (type === 'separation_lane' && !closed) {
      const i = Math.max(1, Math.floor(pts.length / 2)), brg = legInfo({ lat: pts[i - 1][0], lon: pts[i - 1][1] }, { lat: pts[i][0], lon: pts[i][1] }).brg;
      L.marker([(pts[i - 1][0] + pts[i][0]) / 2, (pts[i - 1][1] + pts[i][1]) / 2], { interactive: false, icon: L.divIcon({ className: 'tssarrow',
        iconSize: [22, 22], html: `<div style="transform:rotate(${brg}deg)">⬆</div>` }) }).addTo(layer);
    }
  }
  map.on('moveend', () => { clearTimeout(timer); timer = setTimeout(load, 700); });
  load();
  return { toggle(v) { on = v; if (v) { layer.addTo(map); load(); } else map.removeLayer(layer); } };
}
