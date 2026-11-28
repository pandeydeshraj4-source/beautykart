'use strict';
/* BeautyKart backend — zero dependencies (Node 18+). Run: node server.js */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), tls = require('tls');

// ---- load .env ----
try {
  fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/).forEach(l => {
    const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
} catch (e) {}
const E = process.env, PORT = +E.PORT || 3000, ADMIN_PW = E.ADMIN_PASSWORD || '';
const ADMIN_EMAIL = E.ADMIN_EMAIL || 'beautykart.work@gmail.com';
const GMAIL_USER = E.GMAIL_USER || '', GMAIL_PASS = (E.GMAIL_APP_PASSWORD || '').replace(/\s/g, '');
const SECURE = E.SECURE_COOKIES === '1';
if (!ADMIN_PW) console.warn('WARNING: ADMIN_PASSWORD is not set in .env — admin login is disabled.');
if (!GMAIL_USER || !GMAIL_PASS) console.warn('NOTE: Gmail is not configured — email notifications are saved in data/db.json (outbox) instead of being sent.');

// ---- tiny JSON database ----
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
let db;
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
catch (e) {
  const seed = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed_products.json'), 'utf8'));
  db = { products: seed, stock: Object.fromEntries(seed.map(p => [p.id, 50])), users: [], orders: [], inquiries: [], subscribers: [], sessions: {}, settings: { qr: '', upi: '' }, outbox: [] };
}
fs.mkdirSync(DATA_DIR, { recursive: true });
db.products = (Array.isArray(db.products) ? db.products : []).filter(p => p && typeof p === 'object').map(p => ({
  volume: '30 ml', rating: 5, reviews: 0, badge: 'New', keyIngredient: 'Botanical blend',
  accentColor: '#C47457', bottleType: 'dropper', img: '', ...p
}));
db.stock = db.stock || {};
db.users = Array.isArray(db.users) ? db.users : [];
db.orders = Array.isArray(db.orders) ? db.orders : [];
db.inquiries = Array.isArray(db.inquiries) ? db.inquiries : [];
db.subscribers = Array.isArray(db.subscribers) ? db.subscribers : [];
db.sessions = db.sessions || {};
db.settings = db.settings || { qr: '', upi: '' };
db.outbox = Array.isArray(db.outbox) ? db.outbox : [];
const save = () => { const t = DB_FILE + '.tmp'; fs.writeFileSync(t, JSON.stringify(db)); fs.renameSync(t, DB_FILE); };
if (!fs.existsSync(DB_FILE)) save();

// ---- helpers ----
const money = n => 'Rs.' + Number(n).toLocaleString('en-IN');
const json = (res, code, obj, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(obj)); };
const fail = (code, msg) => { const e = new Error(msg); e.code = code; return e; };
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(a => a[0]).map(a => [a[0], a.slice(1).join('=')]));
const cookie = (n, v, age) => `${n}=${v}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${SECURE ? '; Secure' : ''}`;
const hashPw = (p, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(p, salt, 64).toString('hex');
const checkPw = (p, stored) => { const [s, h] = stored.split(':'); const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(p, s, 64); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const hits = new Map();
const limit = (req, max = 10) => { const k = req.socket.remoteAddress, n = Date.now(), r = hits.get(k) || { c: 0, t: n }; if (n - r.t > 9e5) { r.c = 0; r.t = n; } r.c++; hits.set(k, r); if (r.c > max) throw fail(429, 'Too many attempts. Please try again in 15 minutes.'); };
const adminSessions = new Map();

// ---- email (Gmail SMTP over TLS, App Password) ----
function smtpSend(to, subject, text) {
  return new Promise(async (resolve, reject) => {
    try {
      const s = tls.connect({ host: 'smtp.gmail.com', port: 465, servername: 'smtp.gmail.com' });
      const q = [], w = []; let buf = '';
      s.on('data', d => { buf += d; let m; while ((m = buf.match(/^(?:\d{3}-[^\n]*\n)*(\d{3}) [^\n]*\n/))) { buf = buf.slice(m[0].length); w.length ? w.shift()(+m[1]) : q.push(+m[1]); } });
      s.on('error', reject);
      const read = () => new Promise(r => q.length ? r(q.shift()) : w.push(r));
      const send = async (c, ok) => { s.write(c + '\r\n'); const code = await read(); if (code !== ok) throw new Error('SMTP ' + code + ' after ' + c.slice(0, 12)); };
      await new Promise(r => s.once('secureConnect', r));
      if (await read() !== 220) throw new Error('SMTP greeting failed');
      const b64 = x => Buffer.from(x).toString('base64');
      await send('EHLO beautykart', 250); await send('AUTH LOGIN', 334); await send(b64(GMAIL_USER), 334); await send(b64(GMAIL_PASS), 235);
      await send('MAIL FROM:<' + GMAIL_USER + '>', 250); await send('RCPT TO:<' + to + '>', 250); await send('DATA', 354);
      const msg = `From: BeautyKart <${GMAIL_USER}>\r\nTo: ${to}\r\nSubject: =?UTF-8?B?${b64(subject)}?=\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(text).replace(/(.{76})/g, '$1\r\n')}`;
      await send(msg + '\r\n.', 250); s.write('QUIT\r\n'); s.end(); resolve();
    } catch (e) { reject(e); }
  });
}
async function mail(to, subject, text) {
  const rec = { to, subject, text, at: Date.now(), sent: false };
  if (GMAIL_USER && GMAIL_PASS) { try { await smtpSend(to, subject, text); rec.sent = true; } catch (e) { rec.error = e.message; console.error('Email failed:', e.message); } }
  db.outbox.push(rec); db.outbox = db.outbox.slice(-200); save(); return rec.sent;
}
const orderText = (o, u) => `ORDER #${o.id}\nPlaced: ${new Date(o.at).toLocaleString('en-IN')}\nStatus: ${o.status}\n\nCUSTOMER\nName: ${u.name}\nEmail: ${u.email}\nPhone: ${u.phone}\nDelivery address: ${o.address}\n\nITEMS\n${o.items.map(i => `- ${i.name} x${i.qty} = ${money(i.price * i.qty)}`).join('\n')}\n\nTotal paid: ${money(o.total)}${o.coupon ? ' (coupon ' + o.coupon + ')' : ''}\nUPI transaction ID: ${o.utr}\n\nPlease verify this payment in your bank/UPI app, then mark the order "Confirmed" in the Admin Portal.`;

// ---- auth context ----
function ctx(req) {
  const c = cookies(req); let user = null, admin = false;
  const s = db.sessions[c.bk_sid]; if (s && s.exp > Date.now()) user = db.users.find(u => u.email === s.email) || null;
  const a = adminSessions.get(c.bk_adm); if (a && a > Date.now()) admin = true;
  return { user, admin };
}
const needUser = x => { if (!x.user) throw fail(401, 'Please login first.'); return x.user; };
const needAdmin = x => { if (!x.admin) throw fail(401, 'Admin login required.'); };
const pub = u => ({ name: u.name, email: u.email, phone: u.phone, address: u.address });
const startSession = (res, email) => { const t = crypto.randomBytes(32).toString('hex'); db.sessions[t] = { email, exp: Date.now() + 30 * 864e5 }; save(); return cookie('bk_sid', t, 30 * 86400); };

// ---- API routes ----
const routes = [];
const R = (m, p, h) => routes.push([m, new RegExp('^' + p + '$'), h]);

R('GET', '/api/state', () => ({ products: db.products, stock: db.stock, qr: db.settings.qr, upi: db.settings.upi }));
R('GET', '/api/me', (r, x) => ({ user: x.user ? pub(x.user) : null }));

R('POST', '/api/signup', (r, x, b, res) => {
  limit(r);
  const n = String(b.name || '').trim(), e = String(b.email || '').trim().toLowerCase(), ph = String(b.phone || '').trim(), a = String(b.address || '').trim(), p = String(b.password || '');
  if (!n || !e || !ph || !a || !p) throw fail(400, 'Please fill all details.');
  if (!/^\S+@\S+\.\S+$/.test(e)) throw fail(400, 'Enter a valid email.');
  if (!/^[6-9]\d{9}$/.test(ph)) throw fail(400, 'Enter a valid 10-digit mobile number.');
  if (p.length < 6) throw fail(400, 'Password must be at least 6 characters.');
  if (!b.policy) throw fail(400, 'Please accept the policy to continue.');
  if (db.users.some(u => u.email === e)) throw fail(409, 'This email is already registered. Please login.');
  const u = { name: n.slice(0, 80), email: e, phone: ph, address: a.slice(0, 400), pass: hashPw(p), at: Date.now() };
  db.users.push(u); res.setHeader('Set-Cookie', startSession(res, e)); save(); return { user: pub(u) };
});
R('POST', '/api/login', (r, x, b, res) => {
  limit(r);
  const u = db.users.find(u => u.email === String(b.email || '').trim().toLowerCase());
  if (!u || !checkPw(String(b.password || ''), u.pass)) throw fail(401, 'Incorrect email or password.');
  res.setHeader('Set-Cookie', startSession(res, u.email)); return { user: pub(u) };
});
R('POST', '/api/logout', (r, x, b, res) => { const c = cookies(r); delete db.sessions[c.bk_sid]; save(); res.setHeader('Set-Cookie', cookie('bk_sid', '', 0)); return { ok: true }; });

R('GET', '/api/orders', (r, x) => ({ orders: db.orders.filter(o => o.email === needUser(x).email) }));
R('POST', '/api/orders', async (r, x, b) => {
  const u = needUser(x);
  if (!db.settings.qr && !db.settings.upi) throw fail(503, 'Checkout is unavailable until the store configures a UPI QR code or UPI ID.');
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length || items.length > 50) throw fail(400, 'Your order is empty.');
  const lines = [];
  for (const it of items) {
    const p = db.products.find(p => p.id === it.id), q = Math.floor(+it.qty);
    if (!p || !(q >= 1)) throw fail(400, 'Invalid item in order.');
    if ((db.stock[p.id] || 0) < q) throw fail(409, `Sorry, "${p.name}" does not have enough stock.`);
    lines.push({ id: p.id, name: p.name, qty: q, price: p.price });
  }
  const utr = String(b.utr || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{8,30}$/.test(utr)) throw fail(400, 'Enter a valid UPI transaction ID.');
  if (db.orders.some(o => o.utr === utr && o.status !== 'Cancelled')) throw fail(409, 'This transaction ID was already used for another order.');
  const address = String(b.address || '').trim().slice(0, 400); if (!address) throw fail(400, 'Please enter a delivery address.');
  const sub = lines.reduce((s, l) => s + l.price * l.qty, 0);
  let coupon = '', off = 0;
  if (b.coupon) {
    if (String(b.coupon).toUpperCase() !== 'GLOW15') throw fail(400, 'Invalid coupon code.');
    if (db.orders.some(o => o.email === u.email && o.status !== 'Cancelled')) throw fail(400, 'GLOW15 is valid on your first order only.');
    coupon = 'GLOW15'; off = Math.round(sub * .15);
  }
  const o = { id: 'BK' + crypto.randomBytes(4).toString('hex').toUpperCase(), email: u.email, name: u.name, phone: u.phone, address, utr, coupon, total: sub - off, status: 'Placed', at: Date.now(), items: lines };
  lines.forEach(l => db.stock[l.id] -= l.qty); db.orders.push(o); save();
  const text = orderText(o, u);
  mail(ADMIN_EMAIL, 'New BeautyKart Order #' + o.id, text);
  mail(u.email, 'Your BeautyKart order #' + o.id + ' is received', `Hi ${u.name},\n\nThank you for your order! We will verify your payment and confirm shortly.\n\n` + text.split('\n\nPlease verify')[0] + `\n\nQuestions? Call +91 8448913345.\nTo cancel within 24 hours, open My Account on our website.`);
  return { order: o };
});
R('POST', '/api/orders/([A-Z0-9]+)/cancel', async (r, x, b, res, m) => {
  const u = needUser(x), o = db.orders.find(o => o.id === m[1] && o.email === u.email);
  if (!o) throw fail(404, 'Order not found.');
  if (o.status !== 'Placed') throw fail(400, 'This order can no longer be cancelled online. Please contact customer service.');
  if (Date.now() - o.at > 864e5) throw fail(400, 'Orders can only be cancelled within 24 hours.');
  o.status = 'Cancelled'; o.cancelledAt = Date.now(); o.items.forEach(i => db.stock[i.id] = (db.stock[i.id] || 0) + i.qty); save();
  mail(ADMIN_EMAIL, 'Order CANCELLED #' + o.id, 'The customer cancelled this order within 24 hours.\n\n' + orderText(o, u));
  return { order: o };
});

R('POST', '/api/inquiries', (r, x, b) => {
  limit(r, 5);
  const name = String(b.name || '').trim(), phone = String(b.phone || '').trim(), email = String(b.email || '').trim().toLowerCase();
  const city = String(b.city || '').trim(), format = String(b.format || '').trim(), message = String(b.message || '').trim();
  if (!name || !phone || !email || !city) throw fail(400, 'Please complete all required inquiry details.');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw fail(400, 'Enter a valid email address.');
  if (!/^[+0-9 ()-]{10,16}$/.test(phone)) throw fail(400, 'Enter a valid phone number.');
  const inquiry = { id: 'IN' + crypto.randomBytes(4).toString('hex').toUpperCase(), name: name.slice(0, 100), phone: phone.slice(0, 24), email: email.slice(0, 254), city: city.slice(0, 120), format: format.slice(0, 80), message: message.slice(0, 1000), status: 'New', at: Date.now() };
  db.inquiries.push(inquiry); save();
  mail(ADMIN_EMAIL, 'New BeautyKart franchise inquiry', `Name: ${inquiry.name}\nPhone: ${inquiry.phone}\nEmail: ${inquiry.email}\nCity: ${inquiry.city}\nFormat: ${inquiry.format}\n\n${inquiry.message}`);
  return { ok: true };
});
R('POST', '/api/newsletter', (r, x, b) => {
  limit(r, 8);
  const email = String(b.email || '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) throw fail(400, 'Enter a valid email address.');
  if (!db.subscribers.some(s => s.email === email)) {
    db.subscribers.push({ email: email.slice(0, 254), at: Date.now() });
    save();
  }
  return { ok: true };
});

// admin
R('POST', '/api/admin/login', (r, x, b, res) => {
  limit(r, 6);
  if (!ADMIN_PW) throw fail(403, 'Admin login is disabled: set ADMIN_PASSWORD in the .env file.');
  const a = Buffer.from(String(b.password || '')), p = Buffer.from(ADMIN_PW);
  if (a.length !== p.length || !crypto.timingSafeEqual(a, p)) throw fail(401, 'Wrong admin password.');
  const t = crypto.randomBytes(32).toString('hex'); adminSessions.set(t, Date.now() + 8 * 36e5);
  res.setHeader('Set-Cookie', cookie('bk_adm', t, 8 * 3600)); return { ok: true };
});
R('GET', '/api/admin/me', (r, x) => { needAdmin(x); return { ok: true }; });
R('POST', '/api/admin/logout', (r, x, b, res) => { adminSessions.delete(cookies(r).bk_adm); res.setHeader('Set-Cookie', cookie('bk_adm', '', 0)); return { ok: true }; });
R('GET', '/api/admin/orders', (r, x) => { needAdmin(x); return { orders: [...db.orders].sort((a, b) => b.at - a.at) }; });
R('GET', '/api/admin/inbox', (r, x) => { needAdmin(x); return { inquiries: [...db.inquiries].sort((a, b) => b.at - a.at), subscribers: [...db.subscribers].sort((a, b) => b.at - a.at) }; });
R('PATCH', '/api/admin/inquiries/([A-Z0-9]+)', (r, x, b, res, m) => {
  needAdmin(x); const inquiry = db.inquiries.find(i => i.id === m[1]);
  if (!inquiry) throw fail(404, 'Inquiry not found.');
  if (!['New', 'Contacted', 'Closed'].includes(b.status)) throw fail(400, 'Invalid inquiry status.');
  inquiry.status = b.status; save(); return { inquiry };
});
R('PATCH', '/api/admin/orders/([A-Z0-9]+)', (r, x, b, res, m) => {
  needAdmin(x); const o = db.orders.find(o => o.id === m[1]);
  if (!o) throw fail(404, 'Order not found.');
  if (!['Placed', 'Confirmed', 'Shipped', 'Delivered', 'Cancelled'].includes(b.status)) throw fail(400, 'Invalid status.');
  if (o.status === 'Cancelled') throw fail(400, 'A cancelled order cannot be changed.');
  if (b.status === 'Cancelled') o.items.forEach(i => db.stock[i.id] = (db.stock[i.id] || 0) + i.qty);
  o.status = b.status; save(); return { order: o };
});
R('POST', '/api/admin/products', (r, x, b) => {
  needAdmin(x);
  const n = String(b.name || '').trim(), c = String(b.category || '').trim(), pr = +b.price, st = Math.floor(+b.stock);
  if (!n || !c || !(pr > 0) || !(st >= 0)) throw fail(400, 'Name, category, price and stock are required.');
  const img = typeof b.img === 'string' && b.img.startsWith('data:image/') && b.img.length < 2e6 ? b.img : '';
  const p = { id: 'bk-' + crypto.randomBytes(3).toString('hex'), name: n.slice(0, 120), category: c.slice(0, 60), price: pr, description: String(b.description || '').slice(0, 1000), img, badge: 'New', volume: '30 ml', rating: 5, reviews: 0, keyIngredient: 'Botanical blend', accentColor: '#C47457', bottleType: 'dropper' };
  db.products.push(p); db.stock[p.id] = st; save(); return { product: p };
});
R('PATCH', '/api/admin/products/([a-z0-9-]+)', (r, x, b, res, m) => {
  needAdmin(x); const p = db.products.find(p => p.id === m[1]); if (!p) throw fail(404, 'Product not found.');
  if (b.stock != null) { const s = Math.floor(+b.stock); if (!(s >= 0)) throw fail(400, 'Invalid stock.'); db.stock[p.id] = s; }
  if (b.price != null) { if (!(+b.price > 0)) throw fail(400, 'Invalid price.'); p.price = +b.price; }
  save(); return { ok: true };
});
R('DELETE', '/api/admin/products/([a-z0-9-]+)', (r, x, b, res, m) => {
  needAdmin(x); db.products = db.products.filter(p => p.id !== m[1]); delete db.stock[m[1]]; save(); return { ok: true };
});
R('POST', '/api/admin/settings', (r, x, b) => {
  needAdmin(x);
  if (typeof b.qr === 'string') { if (b.qr && !(b.qr.startsWith('data:image/') && b.qr.length < 3e6)) throw fail(400, 'Invalid QR image.'); db.settings.qr = b.qr; }
  if (typeof b.upi === 'string') db.settings.upi = b.upi.trim().slice(0, 80);
  save(); return { ok: true };
});

// ---- server ----
http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  if (url.startsWith('/api/')) {
    try {
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 6e6) throw fail(413, 'Upload too large.'); }
      let body = {}; if (raw) try { body = JSON.parse(raw); } catch (e) { throw fail(400, 'Bad request.'); }
      for (const [m, re, h] of routes) {
        const mm = url.match(re);
        if (m === req.method && mm) { const out = await h(req, ctx(req), body, res, mm); return json(res, 200, out); }
      }
      throw fail(404, 'Not found.');
    } catch (e) { if (!e.code) console.error(e); return json(res, e.code || 500, { error: e.code ? e.message : 'Server error. Please try again.' }); }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end('Method not allowed'); }
  // Only expose the homepage and the public /assets tree. Never serve .env,
  // database files, source code, or arbitrary paths from the project folder.
  let f, type = 'application/octet-stream';
  if (url === '/' || url === '/index.html') {
    f = path.join(__dirname, 'index.html');
    type = 'text/html; charset=utf-8';
  } else if (url.startsWith('/assets/')) {
    let decoded;
    try { decoded = decodeURIComponent(url); } catch (_) { res.writeHead(400); return res.end('Bad path'); }
    f = path.resolve(__dirname, '.' + decoded);
    const assetRoot = path.resolve(__dirname, 'assets') + path.sep;
    if (!f.startsWith(assetRoot)) { res.writeHead(403); return res.end('Forbidden'); }
    const ext = path.extname(f).toLowerCase();
    type = ({
      '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
      '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8',
      '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
      '.woff2': 'font/woff2'
    })[ext] || type;
  } else {
    res.writeHead(404); return res.end('Not found');
  }
  let stat;
  try { stat = fs.statSync(f); } catch (_) { res.writeHead(404); return res.end('Not found'); }
  if (!stat.isFile()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': url.startsWith('/assets/') ? 'public, max-age=604800, immutable' : 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin'
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(f).pipe(res);
}).listen(PORT, () => console.log(`BeautyKart running → http://localhost:${PORT}`));
