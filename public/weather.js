// Hava verisi + haritada renkli katman ve akan ruzgar cizgileri
const SCALES = {
  wind: { unit: 'knot', stops: [[0, [78, 110, 168]], [6, [52, 150, 172]], [11, [62, 165, 112]], [16, [136, 178, 62]], [21, [222, 176, 40]], [27, [224, 112, 44]], [34, [200, 50, 70]], [45, [140, 40, 130]], [60, [80, 30, 100]]] },
  wave: { unit: 'metre', stops: [[0, [96, 150, 196]], [0.5, [50, 160, 184]], [1, [56, 164, 128]], [1.5, [142, 176, 66]], [2, [222, 176, 40]], [3, [224, 108, 44]], [4, [198, 46, 72]], [6, [140, 40, 130]], [9, [80, 30, 100]]] },
};
SCALES.gust = SCALES.wind;
function colorOf(mode, v) {
  const st = SCALES[mode].stops;
  let i = 1;
  while (i < st.length - 1 && v > st[i][0]) i++;
  const [a, ca] = st[i - 1], [b, cb] = st[i], f = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return ca.map((c, k) => c + (cb[k] - c) * f);
}
const cache = new Map();
async function fetchHours(kind, points) {
  const lat = points.map((p) => p.lat.toFixed(3)).join(','), lon = points.map((p) => (((p.lon + 540) % 360) - 180).toFixed(3)).join(',');
  const url = kind === 'sea'
    ? `https://marine-api.open-meteo.com/v1/marine?latitude=${lat}&longitude=${lon}&hourly=wave_height,wave_direction,wave_period`
    : `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=kn`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < 1800000) return hit.data;
  const r = await fetch(url + '&forecast_days=8&timeformat=unixtime');
  if (!r.ok) throw new Error(r.status === 429 ? 'Hava servisi istek sınırı doldu, biraz bekle.' : 'Hava servisi hata verdi (' + r.status + ')');
  const d = await r.json(), data = (Array.isArray(d) ? d : [d]).map((x) => x.hourly);
  cache.set(url, { at: Date.now(), data });
  if (cache.size > 60) cache.delete(cache.keys().next().value);
  return data;
}
async function weather(points) {
  const [sea, air] = await Promise.all([fetchHours('sea', points), fetchHours('air', points)]);
  return points.map((_, i) => ({ sea: sea[i], air: air[i] }));
}
function pickHour(h, key, ms) {
  if (!h) return null;
  const i = Math.round((ms / 1000 - h.time[0]) / 3600);
  return h[key]?.[i] ?? null;
}
function atTime(w, ms) {
  return { wave: pickHour(w.sea, 'wave_height', ms), per: pickHour(w.sea, 'wave_period', ms), wdir: pickHour(w.sea, 'wave_direction', ms),
    wind: pickHour(w.air, 'wind_speed_10m', ms), dir: pickHour(w.air, 'wind_direction_10m', ms), gust: pickHour(w.air, 'wind_gusts_10m', ms) };
}

const NX = 13, NY = 9;
function createWeatherLayer(map, onTime) {
  const pane = map.getContainer();
  const make = (z) => {
    const c = document.createElement('canvas');
    c.style.cssText = `position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:${z}`;
    pane.appendChild(c);
    return c;
  };
  const field = make(350), flow = make(360);
  let mode = '', grid = null, hour = Date.now(), run = 0, frame = 0, timer, land = null, parts = [];
  fetch('https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/land-10m.json').then((r) => r.json())
    .then((t) => { land = topojson.feature(t, t.objects.land); draw(); }).catch(() => {});

  const size = () => { const s = map.getSize(); for (const c of [field, flow]) if (c.width !== s.x || c.height !== s.y) { c.width = s.x; c.height = s.y; } return s; };
  const clear = () => { for (const c of [field, flow]) c.getContext('2d').clearRect(0, 0, c.width, c.height); };

  async function load() {
    const mine = ++run;
    if (!mode) return;
    const s = size(), points = [];
    for (let y = 0; y < NY; y++) for (let x = 0; x < NX; x++) {
      const ll = map.containerPointToLatLng([(s.x * x) / (NX - 1), (s.y * y) / (NY - 1)]);
      points.push({ lat: Math.max(-78, Math.min(80, ll.lat)), lon: ll.lng });
    }
    onTime('Hava alınıyor…');
    const kind = mode === 'wave' ? 'sea' : 'air';
    try {
      const data = await fetchHours(kind, points);
      if (mine !== run) return;
      grid = { kind, data };
      draw();
    } catch (e) { if (mine === run) onTime(e.message); }
  }
  let values = [];
  function sample(x, y) {
    const gx = Math.max(0, Math.min(NX - 1.001, (x / flow.width) * (NX - 1))), gy = Math.max(0, Math.min(NY - 1.001, (y / flow.height) * (NY - 1)));
    const x0 = gx | 0, y0 = gy | 0, fx = gx - x0, fy = gy - y0;
    let v = 0, u = 0, w = 0, sum = 0;
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const c = values[(y0 + dy) * NX + x0 + dx], k = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
      if (c) { v += c.v * k; u += c.u * k; w += c.w * k; sum += k; }
    }
    return sum > 0.02 ? { v: v / sum, u: u / sum, w: w / sum } : null;
  }
  function draw() {
    clear();
    if (!mode || !grid || (grid.kind === 'sea') !== (mode === 'wave')) return;
    onTime(null);
    const [vk, dk] = mode === 'wave' ? ['wave_height', 'wave_direction'] : [mode === 'gust' ? 'wind_gusts_10m' : 'wind_speed_10m', 'wind_direction_10m'];
    values = grid.data.map((h) => {
      const v = pickHour(h, vk, hour), d = pickHour(h, dk, hour);
      if (v == null || d == null) return null;
      const to = ((d + 180) * Math.PI) / 180;
      return { v, u: Math.sin(to), w: -Math.cos(to) };
    });
    const s = size(), small = document.createElement('canvas'), W = 220, H = 150;
    small.width = W; small.height = H;
    const sctx = small.getContext('2d'), img = sctx.createImageData(W, H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const c = sample((x / (W - 1)) * s.x, (y / (H - 1)) * s.y);
      if (c) img.data.set([...colorOf(mode, c.v), 255], (y * W + x) * 4);
    }
    sctx.putImageData(img, 0, 0);
    const ctx = field.getContext('2d');
    ctx.globalAlpha = 0.68;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(small, 0, 0, s.x, s.y);
    ctx.globalAlpha = 1;
    if (land) drawLand(ctx, mode === 'wave');
  }
  function drawLand(ctx, cut) {
    const b = map.getBounds().pad(0.2);
    ctx.beginPath();
    const shifts = [-360, 0, 360].filter((k) => b.getEast() >= -180 + k && b.getWest() <= 180 + k);
    for (const f of land.features) {
      const g = f.geometry;
      for (const poly of g.type === 'Polygon' ? [g.coordinates] : g.coordinates) {
        const r = poly[0];
        if (!r.box) r.box = r.reduce((m, [x, y]) => [Math.min(m[0], x), Math.min(m[1], y), Math.max(m[2], x), Math.max(m[3], y)], [999, 999, -999, -999]);
        for (const k of shifts) {
          if (r.box[0] + k > b.getEast() || r.box[2] + k < b.getWest() || r.box[1] > b.getNorth() || r.box[3] < b.getSouth()) continue;
          for (const ring of poly) {
            let px = null;
            for (const [x, y] of ring) {
              const p = map.latLngToContainerPoint([y, x + k]);
              if (px && Math.abs(p.x - px.x) < 1 && Math.abs(p.y - px.y) < 1) continue;
              ctx[px ? 'lineTo' : 'moveTo'](p.x, p.y);
              px = p;
            }
            ctx.closePath();
          }
        }
      }
    }
    if (cut) { // dalga karada gosterilmez
      ctx.save(); ctx.globalCompositeOperation = 'destination-out'; ctx.fill('evenodd'); ctx.restore();
    }
    ctx.strokeStyle = '#12303a'; ctx.lineWidth = 0.8; ctx.stroke();
  }
  function animate() {
    frame = requestAnimationFrame(animate);
    const ctx = flow.getContext('2d'), W = flow.width, H = flow.height;
    if (!values.length) return;
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = 'rgba(0,0,0,0.92)';
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    for (const p of parts) {
      const c = sample(p.x, p.y);
      if (--p.life < 0 || !c || p.x < 0 || p.y < 0 || p.x > W || p.y > H) { Object.assign(p, spawn()); continue; }
      const step = mode === 'wave' ? 0.25 + Math.min(c.v, 6) * 0.2 : 0.3 + Math.min(c.v, 50) * 0.07;
      ctx.moveTo(p.x, p.y);
      p.x += c.u * step; p.y += c.w * step;
      ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  }
  const spawn = () => ({ x: Math.random() * flow.width, y: Math.random() * flow.height, life: 30 + Math.random() * 70 });
  const reset = () => { parts = Array.from({ length: Math.min(2200, (flow.width * flow.height) / 600) }, spawn); };

  map.on('movestart zoomstart', () => { clear(); values = []; });
  map.on('moveend', () => { if (!mode) return; clearTimeout(timer); draw(); grid = null; values = []; clear(); timer = setTimeout(() => load().then(reset), 600); });
  return {
    setMode(m) {
      mode = m; grid = null; values = []; clear(); run++;
      cancelAnimationFrame(frame);
      if (!m) return;
      size(); reset(); animate(); load();
    },
    setTime(ms) { hour = ms; draw(); },
  };
}
