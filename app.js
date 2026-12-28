const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const COLORS = { ok: '#2fbf5b', mid: '#f0a500', bad: '#e5383b', none: '#6c757d' };
const LABELS = { ok: 'UYGUN', mid: 'SINIRA YAKIN', bad: 'SINIR ÜSTÜ', none: 'VERİ YOK' };
const HOUR = 3600000;

let map, windyStore, seamarks, tss, shipLayer, routeLayer, wxLayer, trackLayer;

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)) || []; } catch { return []; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* kayit yoksa devam */ } },
};
let flashTimer;
function flash(t) { $('hint').textContent = t; $('hint').hidden = false; clearTimeout(flashTimer); flashTimer = setTimeout(() => ($('hint').hidden = true), 4000); }

/* ---------- Panel ---------- */
let tab = null, drawing = false;
function setDrawing(v) {
  drawing = v;
  $('draw').textContent = v ? 'Çizimi bitir' : 'Çizime devam et';
  $('draw').classList.toggle('primary', v);
  $('windy').classList.toggle('drawing', v);
}
function openPanel(name) {
  tab = name;
  $('panel').hidden = !name;
  document.querySelectorAll('#panel section').forEach((x) => (x.hidden = x.id !== 'p-' + name));
  document.querySelectorAll('header [data-panel]').forEach((b) => b.classList.toggle('on', b.dataset.panel === name));
  setDrawing(name === 'route');
}
document.querySelectorAll('header [data-panel]').forEach((b) => (b.onclick = () => openPanel(tab === b.dataset.panel ? null : b.dataset.panel)));
$('close').onclick = () => { openPanel(null); trackLayer?.clearLayers(); };

/* ---------- Gemiler ---------- */
const TYPES = [['cargo', 'Kargo', '#3a8f4d'], ['tanker', 'Tanker', '#c0392b'], ['pax', 'Yolcu', '#2471c4'], ['fish', 'Balıkçı', '#d68910'], ['other', 'Diğer / bilinmiyor', '#5d6d7e']];
const typeOf = (t) => TYPES[t >= 70 && t < 80 ? 0 : t >= 80 && t < 90 ? 1 : t >= 60 && t < 70 ? 2 : t === 30 ? 3 : 4];
const NAV = { 0: 'Seyirde (makine)', 1: 'Demirde', 2: 'Kumanda altında değil', 3: 'Manevrası kısıtlı', 5: 'Bağlı', 6: 'Karaya oturmuş', 7: 'Balık avında', 8: 'Seyirde (yelken)' };
const hidden = new Set(), markers = new Map(), tracks = new Map();
let ships = [], selected = null;
const shipIcon = (s) => L.divIcon({ className: 'ship', iconSize: [20, 20], html:
  `<svg width="20" height="20" viewBox="-10 -10 20 20" style="transform:rotate(${Number(s.hdg ?? s.cog ?? 0)}deg)">` +
  `<path d="M0-9 5 8 0 5-5 8Z" fill="${typeOf(s.type)[2]}" stroke="#fff"/></svg>` });
let shift = 0;
function drawShips() {
  if (!shipLayer) return;
  const seen = new Set();
  for (const s of ships) {
    if (hidden.has(typeOf(s.type)[0])) continue;
    seen.add(s.mmsi);
    let m = markers.get(s.mmsi);
    const ll = [s.lat, s.lon - shift];
    if (!m) {
      m = L.marker(ll, { icon: shipIcon(s) }).bindTooltip('').on('click', () => select(m.ship)).addTo(shipLayer);
      markers.set(s.mmsi, m);
    } else m.setLatLng(ll).setIcon(shipIcon(s));
    m.ship = s;
    m.setTooltipContent(`${esc(s.name || s.mmsi)} · ${esc(s.sog ?? '?')} kn`);
  }
  for (const [id, m] of markers) if (!seen.has(id)) { shipLayer.removeLayer(m); markers.delete(id); }
}
function select(s) {
  selected = s;
  const row = (k, v) => `<dt>${k}</dt><dd>${esc(v ?? '–')}</dd>`;
  $('p-ship').innerHTML = `<h2><span style="color:${typeOf(s.type)[2]}">▲</span> ${esc(s.name || 'İsimsiz gemi')}</h2><dl>` +
    row('Tür', typeOf(s.type)[1]) + row('MMSI', s.mmsi) + row('IMO', s.imo) + row('Çağrı işareti', s.call) +
    row('Durum', NAV[s.nav]) + row('Hız (kn)', s.sog) + row('Rota (°)', s.cog) + row('Pruva (°)', s.hdg) +
    row('Varış yeri', s.dest) + row('ETA', s.eta) + row('Boy × en (m)', s.length ? `${s.length} × ${s.beam ?? '?'}` : null) + row('Su çekimi (m)', s.draught) +
    row('Konum', `${s.lat.toFixed(4)}, ${s.lon.toFixed(4)}`) + row('Son sinyal', `${s.age} sn önce`) +
    `</dl><div class="row"><button id="here">Rotayı buradan başlat</button><button id="shipwx">Bu konumun havası</button></div>`;
  $('here').onclick = () => { pts = [{ lat: s.lat, lon: s.lon }]; openPanel('route'); drawRoute(); };
  $('shipwx').onclick = () => { openPanel('port'); port({ lat: s.lat, lon: s.lon }); };
  trackLayer.clearLayers();
  const t = tracks.get(s.mmsi);
  if (t && t.length > 1) L.polyline(t.map((p) => [p[0], p[1] - shift]), { color: typeOf(s.type)[2], weight: 2 }).addTo(trackLayer);
  openPanel('ship');
}
function goShip(s) { map.setView([s.lat, s.lon], 12); select(s); }

// Ucretsiz anahtarin alan siniri 400 derece kare
function viewBox() {
  const b = map.getBounds(), c = map.getCenter();
  shift = c.wrap().lng - c.lng;
  let h = b.getNorth() - b.getSouth(), w = b.getEast() - b.getWest();
  const k = Math.min(1, Math.sqrt(395 / (h * w)));
  h *= k; w *= k;
  return { s: c.lat - h / 2, n: c.lat + h / 2, w: c.lng + shift - w / 2, e: c.lng + shift + w / 2 };
}
async function loadShips() {
  if (!map) return;
  try {
    if (map.getZoom() < 6) { $('status').textContent = 'Gemiler için yakınlaş (ücretsiz AIS dünyayı tek seferde vermiyor)'; ships = []; drawShips(); return; }
    const q = viewBox();
    const d = await (await fetch(`/api/ships?s=${q.s}&w=${q.w}&n=${q.n}&e=${q.e}`)).json();
    ships = d.ships;
    $('keybtn').hidden = !!d.public;
    for (const s of ships) {
      const t = tracks.get(s.mmsi) || [], p = t.at(-1);
      if (!p || p[0] !== s.lat || p[1] !== s.lon) t.push([s.lat, s.lon]);
      tracks.set(s.mmsi, t.slice(-500));
    }
    $('status').textContent = !d.hasKey ? 'AIS anahtarı girilmedi → gemiler görünmez'
      : d.error && !ships.length ? 'AIS hatası: ' + d.error : !d.connected ? 'AIS bağlanıyor…'
      : ships.length ? `${ships.length} gemi (ekranın ortasındaki bölge)` : 'Bu bölgede henüz AIS verisi yok';
    drawShips();
  } catch { $('status').textContent = 'Sunucuya ulaşılamıyor'; }
}

/* ---------- Arama ---------- */
let searchTimer, searchRun = 0;
$('search').oninput = () => {
  clearTimeout(searchTimer);
  const q = $('search').value.trim(), mine = ++searchRun;
  if (q.length < 3) { $('results').hidden = true; return; }
  searchTimer = setTimeout(async () => {
    const [a, b] = await Promise.all([
      fetch('/api/find?q=' + encodeURIComponent(q)).then((r) => r.json()).catch(() => ({})),
      fetch('https://geocoding-api.open-meteo.com/v1/search?count=5&language=tr&name=' + encodeURIComponent(q)).then((r) => r.json()).catch(() => ({})),
    ]);
    if (mine !== searchRun) return;
    const items = [...(a.ships || []).map((s) => ({ label: `▲ ${s.name || s.mmsi}`, go: () => goShip(s) })),
      ...(b.results || []).map((r) => ({ label: `⚓ ${r.name} ${r.country ? '· ' + r.country : ''}`, go: () => map.setView([r.latitude, r.longitude], 12) }))];
    $('results').innerHTML = items.map((x) => `<div>${esc(x.label)}</div>`).join('') || '<div>Sonuç yok</div>';
    $('results').hidden = false;
    [...$('results').children].forEach((el, i) => (el.onclick = () => { $('results').hidden = true; items[i]?.go(); }));
  }, 400);
};
$('keybtn').onclick = async () => {
  const key = prompt('Open Waters AIS anahtarını yapıştır (openwaters.io/ais/token):');
  if (!key) return;
  await fetch('/api/key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
  loadShips();
};

/* ---------- Harita katmanlari (Windy overlay) ---------- */
const sliderTime = () => Math.ceil(Date.now() / HOUR) * HOUR + +$('wxhour').value * HOUR;
let mode = '', playing = null;
const stop = () => { clearInterval(playing); playing = null; $('play').textContent = '▶'; };
document.querySelectorAll('#layers button').forEach((b) => (b.onclick = () => {
  mode = b.dataset.wx;
  stop();
  document.querySelectorAll('#layers button').forEach((x) => x.classList.toggle('on', x === b));
  $('timeline').hidden = !mode;
  if (mode && windyStore) {
    if (mode === 'wind') windyStore.set('overlay', 'wind');
    else if (mode === 'gust') windyStore.set('overlay', 'gust');
    else if (mode === 'wave') windyStore.set('overlay', 'waves');
    $('legend').innerHTML = `<span>${SCALES[mode].unit}</span>` + SCALES[mode].stops.map(([v, c]) => `<span style="background:rgb(${c})">${v}</span>`).join('');
  }
  $('wxtime').textContent = when(sliderTime());
}));
const moveTime = () => {
  const t = sliderTime();
  $('wxtime').textContent = when(t);
  if (windyStore) windyStore.set('timestamp', t);
};
$('wxhour').oninput = moveTime;
$('play').onclick = () => {
  if (playing) return stop();
  $('play').textContent = '❚❚';
  playing = setInterval(() => { $('wxhour').value = (+$('wxhour').value + 3) % 169; moveTime(); }, 800);
};

/* ---------- Ortak ---------- */
const num = (v, d = 0) => (v == null ? '–' : v.toFixed(d));
const arrow = (from) => (from == null ? '' : `<span style="display:inline-block;transform:rotate(${from + 180}deg)">↑</span>`);
const when = (ms) => new Date(ms).toLocaleString('tr-TR', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const dayName = (ms) => new Date(ms).toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' });
function level(x) {
  const lim = [['wave', +$('maxwave').value], ['wind', +$('maxwind').value], ['gust', +$('maxgust').value]];
  if (lim.some(([k, m]) => x[k] != null && x[k] > m)) return 'bad';
  if (x.wave == null || x.wind == null) return 'none';
  return lim.some(([k, m]) => x[k] != null && x[k] > m * 0.8) ? 'mid' : 'ok';
}
const maxOf = (rows, k) => { const v = rows.map((r) => r[k]).filter((x) => x != null); return v.length ? Math.max(...v) : null; };
const worst = (rows) => ['bad', 'mid', 'none'].find((l) => rows.some((r) => level(r) === l)) || 'ok';

/* ---------- Rota ---------- */
let pts = [], run = 0, last = null;
const routeLength = (r) => r.slice(1).reduce((s, p, i) => s + legInfo(r[i], p).dist, 0);
function invalidate() { run++; last = null; wxLayer?.clearLayers(); for (const id of ['summary', 'daily', 'table', 'compareout']) $(id).innerHTML = ''; }
const wpIcon = (i) => L.divIcon({ className: 'wp', iconSize: [22, 22], html: `<div>${i + 1}</div>` });
const midIcon = L.divIcon({ className: 'midwp', iconSize: [12, 12], html: '<div></div>' });
function drawRoute() {
  invalidate();
  routeLayer.clearLayers();
  if (pts.length > 1) L.polyline(pts, { color: '#0d3b45', weight: 3 }).addTo(routeLayer);
  pts.forEach((p, i) => {
    L.marker(p, { draggable: true, icon: wpIcon(i), zIndexOffset: 500 })
      .on('dragend', (e) => { const ll = e.target.getLatLng(); pts[i] = { lat: ll.lat, lon: ll.lng }; drawRoute(); })
      .on('contextmenu', () => { pts.splice(i, 1); drawRoute(); })
      .addTo(routeLayer);
    if (!i) return;
    const L1 = legInfo(pts[i - 1], p), mid = along(pts[i - 1], p, 0.5);
    L.marker(mid, { draggable: true, icon: midIcon })
      .bindTooltip(`${L1.dist.toFixed(1)} mil · ${String(Math.round(L1.brg)).padStart(3, '0')}°`, { permanent: pts.length < 25, direction: 'top', className: 'leg' })
      .on('dragend', (e) => { const ll = e.target.getLatLng(); pts.splice(i, 0, { lat: ll.lat, lon: ll.lng }); drawRoute(); })
      .addTo(routeLayer);
  });
  renderTotals();
}
function renderTotals() {
  const d = routeLength(pts), h = d / (+$('speed').value || 1);
  $('total').innerHTML = pts.length < 2 ? '' : `<p><span class="big">${d.toFixed(1)} mil</span><br>${Math.floor(h / 24)} gün ${Math.floor(h % 24)} sa ${Math.round((h % 1) * 60) % 60} dk · ${pts.length} nokta</p>`;
  let cum = 0;
  $('legs').innerHTML = '<table><tr><th>Bacak</th><th>Mil</th><th>Toplam</th><th>Rota</th></tr>' + pts.slice(1).map((p, i) => {
    const l = legInfo(pts[i], p); cum += l.dist;
    return `<tr><td>${i + 1} → ${i + 2}</td><td>${l.dist.toFixed(1)}</td><td>${cum.toFixed(1)}</td><td>${Math.round(l.brg)}°</td></tr>`;
  }).join('') + '</table>';
}
$('draw').onclick = () => setDrawing(!drawing);
$('undo').onclick = () => { pts.pop(); drawRoute(); };
$('clear').onclick = () => { pts = []; drawRoute(); };
$('reverse').onclick = () => { pts.reverse(); drawRoute(); };
$('speed').oninput = () => { invalidate(); renderTotals(); };
$('depart').oninput = invalidate;
$('shift').oninput = invalidate;

async function rowsFor(route, speed, start) {
  const sm = samples(route, Math.max(5, routeLength(route) / 70));
  const w = await weather(sm.list);
  return { total: sm.total, rows: sm.list.map((p, i) => { const t = start + (p.nm / speed) * HOUR; return { ...p, t, ...atTime(w[i], t) }; }) };
}
function inputs() {
  if (pts.length < 2) return flash('Önce en az 2 nokta işaretle.');
  const speed = +$('speed').value, start = new Date($('depart').value).getTime();
  if (!(speed > 0) || Number.isNaN(start)) return flash('Hız ve kalkış saatini kontrol et.');
  return { speed, start };
}
async function calc(route = pts) {
  const i = inputs();
  if (!i) return;
  const mine = ++run;
  $('summary').textContent = 'Hava alınıyor…';
  try {
    const r = await rowsFor(route, i.speed, i.start);
    if (mine !== run) return;
    last = { ...r, speed: i.speed };
    renderWeather();
  } catch (e) { if (mine === run) $('summary').textContent = e.message; }
}
$('calc').onclick = () => calc();
$('compare').onclick = async () => {
  const i = inputs();
  if (!i) return;
  const nm = +$('shift').value || 3, mine = ++run;
  $('compareout').textContent = 'Üç rota hesaplanıyor…';
  const options = [['Asıl rota', 0], [`${nm} mil iskele`, -nm], [`${nm} mil sancak`, nm]].map(([name, off]) => ({ name, route: offsetRoute(pts, off) }));
  try {
    for (const o of options) Object.assign(o, await rowsFor(o.route, i.speed, i.start));
    if (mine !== run) return;
    $('compareout').innerHTML = '<h3>Karşılaştırma</h3><table><thead><tr><th>Seçenek</th><th>Mil</th><th>Dalga</th><th>Rüzgar</th><th>Hamle</th></tr></thead><tbody>' +
      options.map((o) => `<tr class="${worst(o.rows)}"><td>${o.name}</td><td>${o.total.toFixed(1)}</td><td>${num(maxOf(o.rows, 'wave'), 1)}</td><td>${num(maxOf(o.rows, 'wind'))}</td><td>${num(maxOf(o.rows, 'gust'))}</td></tr>`).join('') +
      '</tbody></table><p class="hint">En yüksek değerler. Satıra tıkla: o rotayı göster. Kaydırılan rotanın karaya ve sığlığa girip girmediğini haritada kontrol et. Yakın mesafede tahmin farkı çok küçük çıkabilir.</p>';
    [...$('compareout').querySelectorAll('tbody tr')].forEach((tr, k) => (tr.onclick = () => {
      last = { rows: options[k].rows, total: options[k].total, speed: i.speed, alt: k ? options[k].route : null };
      renderWeather();
    }));
  } catch (e) { if (mine === run) $('compareout').textContent = e.message; }
};
function renderWeather() {
  if (!last) return;
  const { rows, total, speed, alt } = last;
  wxLayer.clearLayers();
  if (alt) L.polyline(alt, { color: '#7b2cbf', weight: 3, dashArray: '8 6' }).addTo(wxLayer);
  rows.forEach((r) => {
    r.marker = L.circleMarker(r, { radius: 5, color: '#fff', weight: 1, fillColor: COLORS[level(r)], fillOpacity: 1 })
      .bindPopup(`<b>${when(r.t)}</b> · ${num(r.nm)}. mil<br>Dalga ${num(r.wave, 1)} m ${arrow(r.wdir)}<br>Rüzgar ${num(r.wind)} kn ${arrow(r.dir)} (hamle ${num(r.gust)})`).addTo(wxLayer);
  });
  const hours = total / speed;
  $('summary').innerHTML = `<p>Genel durum: <b class="${worst(rows)}">${LABELS[worst(rows)]}</b><br>Varış ${when(rows.at(-1).t)} (${Math.floor(hours)} sa ${Math.round((hours % 1) * 60) % 60} dk)</p>`;
  const days = new Map();
  for (const r of rows) { const k = dayName(r.t); if (!days.has(k)) days.set(k, []); days.get(k).push(r); }
  $('daily').innerHTML = '<h3>Gün gün</h3><table><tr><th>Gün</th><th>Mil</th><th>Dalga</th><th>Rüzgar</th><th>Hamle</th></tr>' +
    [...days].map(([d, r]) => `<tr class="${worst(r)}"><td>${d}</td><td>${num(r[0].nm)}–${num(r.at(-1).nm)}</td><td>${num(maxOf(r, 'wave'), 1)}</td><td>${num(maxOf(r, 'wind'))}</td><td>${num(maxOf(r, 'gust'))}</td></tr>`).join('') + '</table>';
  $('table').innerHTML = '<h3>Nokta nokta</h3><table><thead><tr><th>Saat</th><th>Mil</th><th>Dalga m</th><th>Rüzgar</th><th>Hamle</th></tr></thead><tbody>' +
    rows.map((r) => `<tr class="${level(r)}"><td>${when(r.t)}</td><td>${num(r.nm)}</td><td>${num(r.wave, 1)} ${arrow(r.wdir)}</td><td>${num(r.wind)} ${arrow(r.dir)}</td><td>${num(r.gust)}</td></tr>`).join('') + '</tbody></table>';
  [...$('table').querySelectorAll('tbody tr')].forEach((tr, i) => (tr.onclick = () => { map.panTo(rows[i]); rows[i].marker.openPopup(); }));
}

/* ---------- Kayitli rotalar ve GPX ---------- */
function renderSaved() {
  $('saved').innerHTML = store.get('routes').map((r, i) => `<div class="item" data-i="${i}"><span>${esc(r.name)}</span><button data-del="${i}">sil</button></div>`).join('');
  $('saved').querySelectorAll('.item').forEach((el) => (el.onclick = (e) => {
    const all = store.get('routes');
    if (e.target.dataset.del) { all.splice(+e.target.dataset.del, 1); store.set('routes', all); return renderSaved(); }
    pts = all[+el.dataset.i].pts; drawRoute(); map.fitBounds(L.latLngBounds(pts), { paddingTopLeft: [innerWidth > 700 ? 410 : 20, 40] });
  }));
}
$('save').onclick = () => {
  if (pts.length < 2) return flash('Önce rota çiz.');
  const name = prompt('Rota adı:');
  if (name) { store.set('routes', [...store.get('routes'), { name, pts }]); renderSaved(); }
};
$('gpx').onclick = () => {
  if (pts.length < 2) return flash('Önce rota çiz.');
  const xml = '<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="RotaDalga" xmlns="http://www.topografix.com/GPX/1/1"><rte>' +
    pts.map((p, i) => `<rtept lat="${p.lat.toFixed(5)}" lon="${(((p.lon + 540) % 360) - 180).toFixed(5)}"><name>WP${i + 1}</name></rtept>`).join('') + '</rte></gpx>';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([xml], { type: 'application/gpx+xml' }));
  a.download = 'rota.gpx'; a.click(); URL.revokeObjectURL(a.href);
};

/* ---------- Liman / yanasma ---------- */
let portData = null, portMarker = null, portRun = 0;
async function port(p) {
  const mine = ++portRun;
  if (portMarker) map.removeLayer(portMarker);
  portMarker = L.circle(p, { radius: 5 * 1852, color: '#12827a', weight: 2, fillOpacity: 0.04, interactive: false }).addTo(map);
  portData = null;
  $('portout').textContent = 'Hava alınıyor…';
  try {
    const [w] = await weather([p]);
    if (mine !== portRun) return;
    portData = { p, w, ships: null };
    renderPort();
    const dLat = 5 / 60, dLon = dLat / Math.cos((p.lat * Math.PI) / 180), lon = ((p.lon + 540) % 360) - 180;
    const url = `/api/ships?s=${p.lat - dLat}&n=${p.lat + dLat}&w=${lon - dLon}&e=${lon + dLon}`;
    await fetch(url);
    await new Promise((ok) => setTimeout(ok, 3500));
    const d = await (await fetch(url)).json();
    if (mine !== portRun) return;
    portData.ships = d.ships.filter((s) => legInfo(p, s).dist <= 5);
    renderPort();
  } catch (e) { if (mine === portRun) $('portout').textContent = e.message; }
}
function renderPort() {
  if (!portData) return;
  const { p, w, ships: near } = portData, now = Math.floor(Date.now() / HOUR) * HOUR;
  const rows = Array.from({ length: 96 }, (_, i) => ({ t: now + i * HOUR, ...atTime(w, now + i * HOUR) }));
  const windows = [];
  for (const r of rows) {
    if (!['ok', 'mid'].includes(level(r))) continue;
    const prev = windows.at(-1);
    if (prev && r.t - prev.end === HOUR) prev.end = r.t; else windows.push({ start: r.t, end: r.t });
  }
  const good = windows.filter((x) => x.end - x.start >= 2 * HOUR).slice(0, 6);
  const days = new Map();
  for (const r of rows) { const k = dayName(r.t); if (!days.has(k)) days.set(k, []); days.get(k).push(r); }
  const anchored = near?.filter((s) => s.nav === 1 || s.nav === 5 || (s.sog != null && s.sog < 0.5)) || [];
  const state = level(rows[0]);
  $('portout').innerHTML = `<p>${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}<br>Şu an: <span class="big ${state}">${LABELS[state]}</span><br>Dalga ${num(rows[0].wave, 1)} m · rüzgar ${num(rows[0].wind)} kn · hamle ${num(rows[0].gust)} kn</p>` +
    '<h3>Sınırların altında kalan saatler</h3>' + (good.map((x) => `<div class="ok">${when(x.start)} → ${when(x.end + HOUR)}</div>`).join('') || '<div class="bad">4 gün içinde uygun aralık görünmüyor (veya veri yok).</div>') +
    '<h3>Gün gün</h3><table><tr><th>Gün</th><th>Dalga</th><th>Rüzgar</th><th>Hamle</th></tr>' +
    [...days].slice(0, 4).map(([d, r]) => `<tr class="${worst(r)}"><td>${d}</td><td>${num(maxOf(r, 'wave'), 1)}</td><td>${num(maxOf(r, 'wind'))}</td><td>${num(maxOf(r, 'gust'))}</td></tr>`).join('') + '</table>' +
    `<h3>5 mil içinde demirde / bağlı gemiler${near ? ` (${anchored.length})` : ''}</h3>` +
    (near == null ? '<p class="hint">Gemiler aranıyor…</p>' : anchored.map((s, i) => `<div class="item" data-i="${i}"><b>${esc(s.name || s.mmsi)}</b><span class="hint">${esc(NAV[s.nav] || 'duruyor')} · ${legInfo(p, s).dist.toFixed(1)} mil</span></div>`).join('') || '<p class="hint">AIS verisinde görünen yok. Bu, orada gemi olmadığı anlamına gelmez.</p>') +
    '<p class="hint">Liman içi ve kıyıda tahmin yanılabilir. Yanaşma kararı kılavuz ve liman otoritesinindir.</p>';
  $('portout').querySelectorAll('.item').forEach((el) => (el.onclick = () => select(anchored[+el.dataset.i])));
}

for (const id of ['maxwave', 'maxwind', 'maxgust']) $(id).oninput = () => { renderWeather(); renderPort(); };
$('tss').onchange = (e) => tss?.toggle(e.target.checked);
$('seamarks').onchange = (e) => { if (seamarks) e.target.checked ? seamarks.addTo(map) : map.removeLayer(seamarks); };
const d0 = new Date(Date.now() + HOUR); d0.setMinutes(0, 0, 0);
$('depart').value = new Date(d0 - d0.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
renderSaved();

/* ---------- Windy Map Forecast API Baslatma ---------- */
windyInit({
  key: '6KusvDnkMbUzfojqap5zDikJDsgWhADf',
  lat: 36.85,
  lon: 36.05,
  zoom: 10
}, (windyAPI) => {
  map = windyAPI.map;
  windyStore = windyAPI.store;
  L.control.scale({ imperial: false, nautical: true, maxWidth: 160 }).addTo(map);
  seamarks = L.tileLayer('https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenSeaMap' }).addTo(map);
  tss = createTssLayer(map, (t) => { if (t) flash(t); });
  shipLayer = L.layerGroup().addTo(map);
  routeLayer = L.layerGroup().addTo(map);
  wxLayer = L.layerGroup().addTo(map);
  trackLayer = L.layerGroup().addTo(map);

  map.on('moveend', loadShips);
  map.on('mousemove', (e) => ($('coords').textContent = `${e.latlng.lat.toFixed(4)}, ${e.latlng.wrap().lng.toFixed(4)}`));
  map.on('click', async (e) => {
    $('results').hidden = true;
    const p = { lat: e.latlng.lat, lon: e.latlng.lng };
    if (tab === 'route' && drawing) { pts.push(p); return drawRoute(); }
    if (tab === 'port') return port(p);
    const pop = L.popup().setLatLng(e.latlng).setContent('Hava alınıyor…').openOn(map);
    try {
      const [w] = await weather([p]), t = mode ? sliderTime() : Math.floor(Date.now() / HOUR) * HOUR, x = atTime(w, t);
      pop.setContent(`<b>${p.lat.toFixed(3)}, ${e.latlng.wrap().lng.toFixed(3)}</b><br>${when(t)}<dl><dt>Rüzgar</dt><dd>${num(x.wind)} kn ${arrow(x.dir)} ${num(x.dir)}°</dd>` +
        `<dt>Ani rüzgar</dt><dd>${num(x.gust)} kn</dd><dt>Dalga</dt><dd>${num(x.wave, 1)} m ${arrow(x.wdir)}</dd><dt>Periyot</dt><dd>${num(x.per)} sn</dd></dl><b class="${level(x)}">${LABELS[level(x)]}</b>`);
    } catch (err) { pop.setContent(esc(err.message)); }
  });

  setInterval(loadShips, 4000);
  loadShips();
});
