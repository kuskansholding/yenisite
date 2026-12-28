// RotaDalga - yerel sunucu. Bagimlilik yok, Node 22+ yeterli.
const http = require('http'), fs = require('fs'), path = require('path');
let searoute = null;
try { searoute = require('searoute-js'); } catch { console.log('searoute-js yüklü değil, otomatik rota kapalı'); }
const WINDY_KEY = 6KusvDnkMbUzfojqap5zDikJDsgWhADf || ''; // Render Environment'tan veya yerelden okur
const PORT = +process.env.PORT || 3000;
const AIS_URL = process.env.AIS_URL || 'wss://ais.openwaters.io/v0/stream';
const KEY_FILE = path.join(__dirname, 'anahtar.txt');
// Internette yayin modu: SITE_SIFRE tanimliysa sifre sorar ve disariya acilir
const PASS = process.env.SITE_SIFRE || '';
const PUBLIC = !!(PASS || process.env.RENDER);
if (PUBLIC && PASS.length < 8) { console.error('SITE_SIFRE en az 8 karakter olmalı'); process.exit(1); }
const digest = (s) => require('crypto').createHash('sha256').update(s).digest();
const fails = [];
function allowed(req) {
  const given = Buffer.from((req.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString();
  const pass = given.slice(given.indexOf(':') + 1);
  const now = Date.now();
  while (fails.length && now - fails[0] > 600000) fails.shift();
  if (fails.length >= 50) return false; // sifre deneme saldirisina karsi 10 dk bekleme
  if (pass && require('crypto').timingSafeEqual(digest(pass), digest(PASS))) return true;
  if (pass) fails.push(now);
  return false;
}
const STALE_MS = 20 * 60 * 1000, MAX_SHIPS = 4000;

let apiKey = process.env.AIS_KEY || (fs.existsSync(KEY_FILE) ? fs.readFileSync(KEY_FILE, 'utf8').trim() : '');
const ships = new Map();
const REST_URL = process.env.AIS_REST || 'https://ais.openwaters.io/v1/vessels';
const snaps = new Map();
let lastSub = 0;

// Anlik liste: yeni bolgeye gidince gemilerin sinyalini beklemeden gosterir
async function snapshot() {
  const key = JSON.stringify(bbox), now = Date.now();
  if (!apiKey || !bbox || now - (snaps.get(key) || 0) < 45000) return;
  snaps.set(key, now);
  if (snaps.size > 50) snaps.delete(snaps.keys().next().value);
  try {
    const q = [bbox[0][0], bbox[0][1], bbox[1][0], bbox[1][1]].map((v) => v.toFixed(3)).join(',');
    const r = await fetch(`${REST_URL}?bbox=${q}`, { headers: { Authorization: 'Bearer ' + apiKey }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) { aisError = r.status === 401 || r.status === 403 ? 'anahtar kabul edilmedi' : 'liste alınamadı (' + r.status + ')'; return; }
    aisError = '';
    for (const f of (await r.json()).features || []) {
      const p = f.properties || {}, c = f.geometry?.coordinates, mmsi = +(p.mmsi ?? f.id);
      if (!mmsi || !c || /aton|base|sar/i.test(p.kind || '')) continue;
      const old = ships.get(mmsi) || { mmsi };
      const seen = typeof p.seen === 'number' ? (p.seen > 1e12 ? p.seen : p.seen * 1000) : Date.parse(p.seen) || Date.now();
      if (old.seen && old.seen > seen) { old.t = Date.now(); continue; }
      ships.set(mmsi, { ...old, lon: c[0], lat: c[1], t: Date.now(), seen, name: (p.name || old.name || '').trim(),
        type: typeof p.type === 'number' ? p.type : old.type, sog: p.sog < 102.3 ? p.sog : null, cog: p.cog < 360 ? p.cog : null,
        hdg: p.heading < 360 ? p.heading : null, nav: p.nav_status ?? old.nav });
    }
  } catch { aisError = 'anlık gemi listesine ulaşılamadı'; }
}
let ws = null, bbox = null, subTimer = null, retry = 2000, aisError = '', lastMsg = 0;

function subscribe() {
  if (!ws || ws.readyState !== 1 || !bbox) return;
  ws.send(JSON.stringify({ APIKey: apiKey, BoundingBoxes: [bbox], FilterMessageTypes: [
    'PositionReport', 'StandardClassBPositionReport', 'ExtendedClassBPositionReport', 'ShipStaticData'] }));
}
function connect() {
  if (!apiKey || !bbox || ws) return;
  const sock = new WebSocket(AIS_URL);
  ws = sock; sock.binaryType = 'arraybuffer';
  sock.onopen = () => { aisError = ''; subscribe(); };
  sock.onmessage = (e) => {
    try {
      const m = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString('utf8'));
      if (m.error) { aisError = String(m.error); return; }
      lastMsg = Date.now(); retry = 2000; handle(m);
    } catch { /* bozuk mesaji atla */ }
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null; setTimeout(connect, retry); retry = Math.min(retry * 2, 60000);
  };
  sock.onerror = () => { aisError = 'AIS servisine bağlanılamadı'; };
}
function handle(m) {
  const meta = m.MetaData || {}, body = (m.Message || {})[m.MessageType];
  if (!meta.MMSI || !body) return;
  const s = ships.get(meta.MMSI) || { mmsi: meta.MMSI };
  const name = (meta.ShipName || body.Name || '').trim();
  if (name) s.name = name;
  if (m.MessageType === 'ShipStaticData') {
    const d = body.Dimension || {}, eta = body.Eta || {};
    s.dest = (body.Destination || '').trim();
    s.type = body.Type;
    s.imo = body.ImoNumber || undefined;
    s.call = (body.CallSign || '').trim() || undefined;
    s.beam = (d.C || 0) + (d.D || 0) || undefined;
    s.length = (d.A || 0) + (d.B || 0) || undefined;
    s.draught = body.MaximumStaticDraught || undefined;
    if (eta.Month && eta.Day) {
      const p = (n) => String(n).padStart(2, '0');
      s.eta = `${p(eta.Day)}.${p(eta.Month)} ${eta.Hour < 24 ? p(eta.Hour) : '--'}:${eta.Minute < 60 ? p(eta.Minute) : '--'} UTC`;
    }
  } else {
    const lat = body.Latitude ?? meta.latitude, lon = body.Longitude ?? meta.longitude;
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return;
    s.lat = lat; s.lon = lon; s.t = s.seen = Date.now();
    s.sog = body.Sog < 102.3 ? body.Sog : null;
    s.cog = body.Cog < 360 ? body.Cog : null;
    s.nav = body.NavigationalStatus;
    s.hdg = body.TrueHeading < 360 ? body.TrueHeading : null;
  }
  ships.delete(s.mmsi); ships.set(s.mmsi, s);
  if (ships.size > MAX_SHIPS * 2) ships.delete(ships.keys().next().value);
}
function setView(s, w, n, e) {
  const next = [[Math.max(-90, s), Math.max(-180, w)], [Math.min(90, n), Math.min(180, e)]];
  if (JSON.stringify(next) === JSON.stringify(bbox)) return;
  bbox = next;
  clearTimeout(subTimer);
  // iki kisi farkli yere bakarsa abonelik surekli degismesin
  const wait = Math.max(1500, lastSub + 10000 - Date.now());
  subTimer = setTimeout(() => { lastSub = Date.now(); if (ws) subscribe(); else connect(); }, wait);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

http.createServer((req, res) => {
  const host = req.headers.host || '';
  if (!PUBLIC && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) { res.writeHead(403); return res.end(); }
  if (PUBLIC && !allowed(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="RotaDalga", charset="UTF-8"' });
    return res.end('Sifre gerekli');
  }
  const url = new URL(req.url, 'http://' + host);
  if (url.pathname === '/api/ships') {
    const q = ['s', 'w', 'n', 'e'].map((k) => parseFloat(url.searchParams.get(k)));
    if (q.some(Number.isNaN)) return json(res, 400, { error: 'bbox' });
    const [s, w, n, e] = q;
    setView(s, w, n, e);
    snapshot();
    const now = Date.now(), out = [];
    for (const [id, v] of ships) {
      if (v.t && now - v.t > STALE_MS) { ships.delete(id); continue; }
      if (v.t && v.lat >= s && v.lat <= n && v.lon >= w && v.lon <= e) out.push({ ...v, age: Math.round((now - (v.seen || v.t)) / 1000) });
    }
    return json(res, 200, { hasKey: !!apiKey, public: PUBLIC, connected: !!ws && ws.readyState === 1, error: aisError,
      silent: lastMsg ? Math.round((now - lastMsg) / 1000) : null, ships: out.slice(-MAX_SHIPS) });
  }
  if (url.pathname === '/api/find') {
    const q = (url.searchParams.get('q') || '').trim().toUpperCase();
    const hit = q && [...ships.values()].filter((v) => v.t && (String(v.mmsi) === q || (v.name || '').toUpperCase().includes(q))).slice(0, 10);
    return json(res, 200, { ships: (hit || []).map((v) => ({ ...v, age: Math.round((Date.now() - v.t) / 1000) })) });
  }
  if (!PUBLIC && url.pathname === '/api/key' && req.method === 'POST') {
    if (!(req.headers['content-type'] || '').startsWith('application/json') ||
        (req.headers.origin && req.headers.origin !== 'http://' + host)) return json(res, 403, {});
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1000) req.destroy(); });
    req.on('end', () => {
      try {
        apiKey = String(JSON.parse(data).key || '').trim();
        fs.writeFileSync(KEY_FILE, apiKey);
        aisError = ''; if (ws) { const old = ws; ws = null; old.close(); } connect();
        json(res, 200, { ok: true });
      } catch { json(res, 400, {}); }
    });
    return;
  }
  const files = { '/': 'index.html', '/app.js': 'app.js', '/geo.js': 'geo.js', '/weather.js': 'weather.js', '/tss.js': 'tss.js', '/style.css': 'style.css' };
  const f = files[url.pathname];
  if (!f) { res.writeHead(404); return res.end('yok'); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] });
  fs.createReadStream(path.join(__dirname, 'public', f)).pipe(res);
}).listen(PORT, PUBLIC ? '0.0.0.0' : '127.0.0.1', () => console.log(`RotaDalga hazır: http://localhost:${PORT}`));
