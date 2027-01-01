const express = require('express');
const fs = require('fs'), path = require('path');
const crypto = require('crypto');
const { db, hash, verify, now, getSetting, allSettings, setSetting, audit } = require('./db');
const engine = require('./engine');
const { r2 } = engine;

const router = express.Router();
const tokens = new Map(); // token -> {operator, exp}
const TOKEN_TTL = 12 * 3600 * 1000;

function issueToken(op) {
  const t = crypto.randomBytes(24).toString('hex');
  tokens.set(t, { op, exp: Date.now() + TOKEN_TTL });
  return t;
}
function operatorFromToken(t) {
  const e = tokens.get(t);
  if (!e) return null;
  if (e.exp < Date.now()) { tokens.delete(t); return null; }
  const op = db.prepare('SELECT id,username,role,disabled FROM operators WHERE id=?').get(e.op);
  return op && !op.disabled ? op : null;
}

class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const bad = (msg, code = 400) => { throw new HttpError(code, msg); };

function route(method, path, opts, fn) {
  if (typeof opts === 'function') { fn = opts; opts = {}; }
  router[method](path, (req, res) => {
    const fail = (e) => {
      if (res.headersSent) { console.error('stream aborted:', e.message); return res.destroy(); }
      if (e instanceof HttpError || e.rpc) return res.status(e.code).json({ error: e.message });
      if (/UNIQUE/.test(e.message)) return res.status(409).json({ error: 'That name is already taken' });
      console.error(e);
      res.status(500).json({ error: 'Server error' });
    };
    try {
      const tok = (req.headers.authorization || '').replace('Bearer ', '');
      const op = operatorFromToken(tok);
      if (!op) return res.status(401).json({ error: 'Not signed in' });
      if (opts.admin && op.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
      if (opts.perm && !require('./perms').can(op, opts.perm)) return res.status(403).json({ error: 'Your account is not allowed to ' + require('./perms').LABELS[opts.perm] + '. An admin can change this under Setup > Permissions.' });
      req.op = op;
      const out = fn(req, res);
      if (out && typeof out.then === 'function') out.then((v) => { if (v !== undefined && !res.headersSent) res.json(v); }).catch(fail);
      else if (out !== undefined) res.json(out);
    } catch (e) { fail(e); }
  });
}

// product pictures are stored as small data URLs; refuse anything else or anything large
function checkImage(b) {
  if (b.image === undefined || b.image === null || b.image === '') { if (b.image === '') b.image = null; return; }
  if (typeof b.image !== 'string' || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(b.image)) bad('Picture must be a PNG, JPEG or WebP image');
  if (b.image.length > 300000) bad('Picture is too large (max about 220 KB)');
}

/* generic CRUD for simple lookup tables */
function crud(name, table, cols, { admin = false, orderBy = 'id', required = [] } = {}) {
  route('get', `/${name}`, () => db.prepare(`SELECT * FROM ${table} ORDER BY ${orderBy}`).all());
  route('post', `/${name}`, { admin }, (req) => {
    checkImage(req.body);
    if (name === 'apps' && !okTarget(req.body.exe)) bad('Program path or web address is not valid');
    for (const r of required) if (req.body[r] === undefined || req.body[r] === '') bad(`${r} is required`);
    const keys = cols.filter((c) => req.body[c] !== undefined);
    const id = db.prepare(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`).run(...keys.map((k) => req.body[k])).lastInsertRowid;
    audit(req.op.username, `${name}.create`, { id, ...req.body });
    if (name === 'apps') engine.refreshApps();
    if (name === 'products') engine.refreshProducts();
    engine.changed();
    return db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
  });
  route('put', `/${name}/:id`, { admin }, (req) => {
    checkImage(req.body);
    if (name === 'apps' && req.body.exe !== undefined && !okTarget(req.body.exe)) bad('Program path or web address is not valid');
    const keys = cols.filter((c) => req.body[c] !== undefined);
    if (keys.length) db.prepare(`UPDATE ${table} SET ${keys.map((k) => k + '=?').join(',')} WHERE id=?`).run(...keys.map((k) => req.body[k]), req.params.id);
    audit(req.op.username, `${name}.update`, { id: req.params.id, ...req.body });
    if (name === 'apps') engine.refreshApps();
    if (name === 'products') engine.refreshProducts();
    engine.changed();
    return db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(req.params.id);
  });
  route('delete', `/${name}/:id`, { admin: true }, (req) => {
    try { db.prepare(`DELETE FROM ${table} WHERE id=?`).run(req.params.id); }
    catch (e) { bad('This item is in use and cannot be deleted. Disable it instead.', 409); }
    audit(req.op.username, `${name}.delete`, { id: req.params.id });
    if (name === 'apps') engine.refreshApps();
    if (name === 'products') engine.refreshProducts();
    engine.changed();
    return { ok: true };
  });
}

/* ---------- auth ---------- */
const fails = new Map(); // ip -> {n, until}
router.post('/login', (req, res) => {
  const ip = req.ip, f = fails.get(ip) || { n: 0, until: 0 };
  if (f.until > Date.now()) return res.status(429).json({ error: `Too many attempts. Try again in ${Math.ceil((f.until - Date.now()) / 1000)}s` });
  const { username, password } = req.body || {};
  const op = db.prepare('SELECT * FROM operators WHERE username=?').get(String(username || ''));
  if (!op || op.disabled || !verify(password, op.pass)) { f.n++; if (f.n >= 5) { f.until = Date.now() + 60000; f.n = 0; } fails.set(ip, f); audit(username, 'operator.login.fail', { ip }); return res.status(401).json({ error: 'Wrong username or password' }); }
  fails.delete(ip);
  audit(op.username, 'operator.login', {});
  res.json({ token: issueToken(op.id), operator: { id: op.id, username: op.username, role: op.role } });
});
const visibleSettings = (op) => { const o = allSettings(); if (!op || op.role !== 'admin') delete o.repl_key; delete o.staff_pc_pass; return o; };   // the replication key can copy the whole database
route('get', '/me', (req) => ({ operator: req.op, perms: require('./perms').permsOf(req.op), shift: engine.currentShift(req.op.id) || null, settings: visibleSettings(req.op) }));
route('post', '/password', (req) => {
  const op = db.prepare('SELECT * FROM operators WHERE id=?').get(req.op.id);
  if (!verify(req.body.current, op.pass)) bad('Current password is wrong');
  if (!req.body.next || req.body.next.length < 4) bad('New password must be at least 4 characters');
  db.prepare('UPDATE operators SET pass=? WHERE id=?').run(hash(req.body.next), op.id);
  return { ok: true };
});

/* ---------- live state ---------- */
route('get', '/state', () => engine.snapshot());

/* ---------- lookups ---------- */
crud('user-groups', 'user_groups', ['name', 'discount_pct', 'allow_negative'], { admin: true, required: ['name'] });
crud('host-groups', 'host_groups', ['name', 'rate_per_hour', 'min_charge_seconds'], { admin: true, required: ['name'] });
crud('packages', 'packages', ['name', 'minutes', 'price', 'enabled'], { admin: true, required: ['name', 'minutes', 'price'] });
crud('product-groups', 'product_groups', ['name'], { admin: true, required: ['name'] });
crud('products', 'products', ['name', 'group_id', 'price', 'cost', 'stock', 'track_stock', 'barcode', 'enabled', 'image'], { admin: true, orderBy: 'name', required: ['name', 'price'] });
crud('apps', 'apps', ['name', 'exe', 'args', 'category', 'enabled', 'user_group_id', 'host_group_id'], { admin: true, orderBy: 'name', required: ['name', 'exe'] });

/* ---------- apps: easier management ---------- */
// An app target is either a program path or a web address. Newlines/quotes would break launching, so refuse them.
const okTarget = (t) => typeof t === 'string' && t.length > 0 && t.length <= 500 && !/[\r\n\0"]/.test(t) && (!/^[a-z][a-z0-9+.-]+:/i.test(t) || /^https?:\/\//i.test(t) || /^file:\d{1,9}$/.test(t));  // drive letters (C:) are one character, so any other scheme must be http(s)
route('post', '/apps/bulk', { admin: true }, (req) => {
  const items = Array.isArray(req.body.items) ? req.body.items.slice(0, 300) : [];
  const have = new Set(db.prepare('SELECT exe FROM apps').all().map((a) => a.exe.toLowerCase()));
  let added = 0, skipped = 0;
  db.transaction(() => {
    for (const i of items) {
      if (!i || !String(i.name || '').trim() || !okTarget(i.exe) || have.has(i.exe.toLowerCase())) { skipped++; continue; }
      db.prepare('INSERT INTO apps(name,exe,args,category) VALUES(?,?,?,?)').run(String(i.name).trim().slice(0, 80), i.exe, String(i.args || '').slice(0, 200), i.category ? String(i.category).slice(0, 40) : null);
      have.add(i.exe.toLowerCase()); added++;
    }
  })();
  audit(req.op.username, 'apps.bulk', { added, skipped });
  engine.refreshApps(); engine.changed();
  return { added, skipped };
});
route('post', '/apps/bulk-delete', { admin: true }, (req) => {
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger);
  db.transaction(() => { for (const id of ids) db.prepare('DELETE FROM apps WHERE id=?').run(id); })();
  audit(req.op.username, 'apps.bulk-delete', { n: ids.length });
  engine.refreshApps(); engine.changed();
  return { removed: ids.length };
});
route('post', '/apps/bulk-enable', { admin: true }, (req) => {
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger), on = req.body.enabled ? 1 : 0;
  db.transaction(() => { for (const id of ids) db.prepare('UPDATE apps SET enabled=? WHERE id=?').run(on, id); })();
  engine.refreshApps(); engine.changed();
  return { updated: ids.length };
});
// "Add from a PC": ask the PC to list its installed programs, then read the answer
route('post', '/hosts/:id/scan-apps', (req) => { const r = engine.requestScan(+req.params.id); if (r.error) bad(r.error); return r; });
route('get', '/hosts/:id/inventory', (req) => {
  const inv = engine.inventory.get(+req.params.id);
  if (!inv) return { ready: false };
  const have = new Set(db.prepare('SELECT exe FROM apps').all().map((a) => a.exe.toLowerCase()));
  return { ready: true, ts: inv.ts, items: inv.items.map((i) => ({ ...i, added: have.has(i.exe.toLowerCase()) })) };
});

// staff may adjust stock
route('post', '/products/:id/stock', (req) => {
  const n = +req.body.delta; if (!Number.isFinite(n)) bad('Invalid amount');
  db.prepare('UPDATE products SET stock=stock+? WHERE id=?').run(n, req.params.id);
  audit(req.op.username, 'product.stock', { id: req.params.id, delta: n }); engine.refreshProducts();
  return db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id);
});

/* ---------- hosts ---------- */
route('get', '/hosts', () => engine.snapshot().hosts);
route('post', '/hosts', { admin: true }, (req) => {
  if (!req.body.name) bad('name is required');
  const id = db.prepare('INSERT INTO hosts(name,host_group_id,note) VALUES(?,?,?)').run(req.body.name, req.body.host_group_id || null, req.body.note || null).lastInsertRowid;
  engine.changed(); return { id };
});
route('put', '/hosts/:id', { admin: true }, (req) => {
  const b = req.body, h = db.prepare('SELECT * FROM hosts WHERE id=?').get(req.params.id);
  if (!h) bad('Host not found', 404);
  let wp = h.wallpaper;
  if (b.wallpaper !== undefined) { wp = b.wallpaper || null; if (wp && !wallpaperOk(wp)) bad('Unknown wallpaper'); }
  db.prepare('UPDATE hosts SET name=?, host_group_id=?, maintenance=?, note=?, wallpaper=? WHERE id=?')
    .run(b.name ?? h.name, b.host_group_id ?? h.host_group_id, b.maintenance === undefined ? h.maintenance : (b.maintenance ? 1 : 0), b.note ?? h.note, wp, h.id);
  engine.refreshWallpapers();
  audit(req.op.username, 'host.update', { id: h.id, ...b });
  engine.changed(); return { ok: true };
});
route('post', '/hosts/:id/reserve', (req) => {
  const on = !!req.body.reserved, r = engine.reserveHost(+req.params.id, on, req.body.note);
  if (r.error) bad(r.error, 409);
  audit(req.op.username, on ? 'host.reserve' : 'host.unreserve', { id: +req.params.id, note: req.body.note || '' });
  return { ok: true };
});
route('delete', '/hosts/:id', { admin: true }, (req) => {
  const e = engine.live.get(+req.params.id); if (e && e.online) bad('Host is online');
  try { db.prepare('DELETE FROM hosts WHERE id=?').run(req.params.id); } catch (er) { bad('Host has session history; set it to maintenance instead.', 409); }
  engine.changed(); return { ok: true };
});
route('post', '/hosts/:id/command', (req) => {
  const type = req.body.type;
  if (!['lock', 'unlock', 'logout', 'shutdown', 'restart', 'message'].includes(type)) bad('Unknown command');
  const id = +req.params.id;
  if (type === 'unlock') {
    const r = engine.startSession(id, null, { free: true }); if (r.error) bad(r.error);
  } else {
    const r = engine.command(id, type, { text: req.body.text }); if (r.error) bad(r.error);
  }
  audit(req.op.username, `host.${type}`, { id, text: req.body.text });
  return { ok: true };
});
route('post', '/hosts/:id/start', (req) => {
  const r = engine.startSession(+req.params.id, +req.body.userId); if (r.error) bad(r.error);
  audit(req.op.username, 'session.start', { host: req.params.id, user: req.body.userId });
  return r;
});
route('post', '/hosts/:id/transfer', (req) => {
  const r = engine.transfer(+req.params.id, +req.body.toHostId); if (r.error) bad(r.error);
  audit(req.op.username, 'session.transfer', { from: req.params.id, to: req.body.toHostId });
  return r;
});
route('post', '/hosts/command-all', (req) => {
  const type = req.body.type; if (!['lock', 'message', 'shutdown', 'restart'].includes(type)) bad('Unknown command');
  let n = 0;
  for (const h of engine.snapshot().hosts) {
    if (!h.online) continue;
    if (type === 'lock' && h.session && !h.session.free) continue; // never kick paying users on "lock idle"
    if (!engine.command(h.id, type, { text: req.body.text }).error) n++;
  }
  audit(req.op.username, `hosts.${type}.all`, { n });
  return { ok: true, count: n };
});
route('get', '/sessions', (req) => {
  const q = req.query; const lim = Math.min(+q.limit || 100, 500);
  return db.prepare(`SELECT s.*, u.username, COALESCE(h.name,c.name) host, c.platform console_platform FROM sessions s LEFT JOIN users u ON u.id=s.user_id LEFT JOIN hosts h ON h.id=s.host_id LEFT JOIN consoles c ON c.id=s.console_id
    ORDER BY s.id DESC LIMIT ?`).all(lim);
});

/* ---------- users ---------- */
const userCols = 'u.id,u.username,u.name,u.phone,u.email,u.group_id,u.balance,u.seconds,u.disabled,u.note,u.created,u.last_login,g.name group_name';
route('get', '/users', (req) => {
  const q = `%${req.query.q || ''}%`;
  const rows = db.prepare(`SELECT ${userCols} FROM users u LEFT JOIN user_groups g ON g.id=u.group_id
    WHERE u.username LIKE ? OR u.name LIKE ? OR u.phone LIKE ? ORDER BY u.username LIMIT 300`).all(q, q, q);
  const active = new Set(db.prepare('SELECT user_id FROM sessions WHERE ended IS NULL AND user_id IS NOT NULL').all().map((r) => r.user_id));
  return rows.map((r) => ({ ...r, online: active.has(r.id) }));
});
route('post', '/users', (req) => {
  const b = req.body;
  if (!b.username || !/^[\w.\-]{2,32}$/.test(b.username)) bad('Username must be 2-32 letters, digits, dot, dash or underscore');
  if (!b.password || String(b.password).length < 3) bad('Password must be at least 3 characters');
  const id = db.prepare('INSERT INTO users(username,pass,name,phone,email,group_id,note,created) VALUES(?,?,?,?,?,?,?,?)')
    .run(b.username, hash(b.password), b.name || null, b.phone || null, b.email || null, b.group_id || null, b.note || null, now()).lastInsertRowid;
  audit(req.op.username, 'user.create', { id, username: b.username });
  engine.changed();
  return db.prepare(`SELECT ${userCols} FROM users u LEFT JOIN user_groups g ON g.id=u.group_id WHERE u.id=?`).get(id);
});
route('put', '/users/:id', (req) => {
  const b = req.body, u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!u) bad('User not found', 404);
  db.prepare('UPDATE users SET name=?,phone=?,email=?,group_id=?,note=?,disabled=?,pass=? WHERE id=?')
    .run(b.name ?? u.name, b.phone ?? u.phone, b.email ?? u.email, b.group_id === undefined ? u.group_id : (b.group_id || null), b.note ?? u.note,
      b.disabled === undefined ? u.disabled : (b.disabled ? 1 : 0), b.password ? hash(b.password) : u.pass, u.id);
  if (b.disabled) { const s = engine.activeSessionForUser(u.id); if (s) engine.endSession(s.id, 'account disabled'); }
  audit(req.op.username, 'user.update', { id: u.id });
  engine.changed(); return { ok: true };
});
route('delete', '/users/:id', { admin: true }, (req) => {
  if (engine.activeSessionForUser(+req.params.id)) bad('User is logged in');
  try { db.prepare('DELETE FROM users WHERE id=?').run(req.params.id); } catch (e) { bad('User has history; disable the account instead.', 409); }
  audit(req.op.username, 'user.delete', { id: req.params.id }); engine.changed(); return { ok: true };
});

function needShift(op) {
  const s = engine.currentShift(op.id);
  if (!s && allSettings().require_shift === '1') bad('Open a shift before handling money', 409);
  return s;
}
function money(v) { const n = +v; if (!Number.isFinite(n) || n <= 0 || n > 100000) bad('Enter a valid amount'); return n; }

route('post', '/users/:id/deposit', (req) => {
  needShift(req.op);
  const amt = money(req.body.amount), id = +req.params.id;
  if (!engine.userRow(id)) bad('User not found', 404);
  engine.adjust(id, { amount: amt, type: 'deposit', method: req.body.method || 'cash', note: req.body.note, operatorId: req.op.id });
  audit(req.op.username, 'user.deposit', { id, amt });
  return { balance: r2(engine.userRow(id).balance) };
});
route('post', '/users/:id/withdraw', (req) => {
  needShift(req.op);
  const amt = money(req.body.amount), id = +req.params.id, u = engine.userRow(id);
  if (!u) bad('User not found', 404);
  if (u.balance < amt) bad('Balance is lower than the amount');
  engine.adjust(id, { amount: -amt, type: 'withdraw', method: 'cash', note: req.body.note, operatorId: req.op.id });
  audit(req.op.username, 'user.withdraw', { id, amt });
  return { balance: r2(engine.userRow(id).balance) };
});
route('post', '/users/:id/time', (req) => {
  const mins = Math.round(+req.body.minutes);
  if (!Number.isFinite(mins) || mins === 0 || Math.abs(mins) > 100000) bad('Enter minutes');
  engine.adjust(+req.params.id, { seconds: mins * 60, type: 'time-adjust', note: req.body.note || 'Manual time adjustment', operatorId: req.op.id });
  audit(req.op.username, 'user.time', { id: req.params.id, mins });
  return { seconds: engine.userRow(+req.params.id).seconds };
});
route('post', '/users/:id/package', (req) => {
  const id = +req.params.id, p = db.prepare('SELECT * FROM packages WHERE id=? AND enabled=1').get(req.body.packageId);
  if (!p) bad('Package not found'); const u = engine.userRow(id); if (!u) bad('User not found', 404);
  const method = req.body.payWith === 'cash' ? 'cash' : 'balance';
  needShift(req.op);
  if (method === 'balance') {
    if (u.balance < p.price) bad('Balance too low for this package');
    engine.adjust(id, { amount: -p.price, seconds: p.minutes * 60, type: 'package', method: 'balance', note: p.name, operatorId: req.op.id, ref: p.id });
  } else {
    // cash purchase: money in and time granted, balance unchanged
    engine.adjust(id, { amount: 0, seconds: p.minutes * 60, type: 'package', method: 'cash', note: `${p.name} (cash ${p.price})`, operatorId: req.op.id, ref: p.id });
  }
  audit(req.op.username, 'user.package', { id, pkg: p.id, method });
  const nu = engine.userRow(id); return { balance: r2(nu.balance), seconds: nu.seconds };
});
route('post', '/users/quick', (req) => {
  // walk-in customer: create a ticket account with a random PIN, and take payment
  needShift(req.op);
  const amt = money(req.body.amount);
  let uname; do { uname = 'g' + Math.floor(1000 + Math.random() * 9000); } while (db.prepare('SELECT 1 FROM users WHERE username=?').get(uname));
  const pin = String(Math.floor(1000 + Math.random() * 9000));
  const id = db.prepare('INSERT INTO users(username,pass,name,created) VALUES(?,?,?,?)').run(uname, hash(pin), 'Walk-in', now()).lastInsertRowid;
  engine.adjust(id, { amount: amt, type: 'deposit', method: 'cash', note: 'Walk-in ticket', operatorId: req.op.id });
  audit(req.op.username, 'user.quick', { id, amt });
  return { id, username: uname, password: pin, balance: amt };
});
route('get', '/users/:id/history', (req) => ({
  transactions: db.prepare('SELECT * FROM transactions WHERE user_id=? ORDER BY id DESC LIMIT 100').all(req.params.id),
  sessions: db.prepare('SELECT s.*, COALESCE(h.name,c.name) host, c.platform console_platform FROM sessions s LEFT JOIN hosts h ON h.id=s.host_id LEFT JOIN consoles c ON c.id=s.console_id WHERE s.user_id=? ORDER BY s.id DESC LIMIT 50').all(req.params.id)
}));

/* ---------- point of sale ---------- */
function makeSale({ op, userId, hostId, items, method }) {
  const shift = needShift(op);
  if (!Array.isArray(items) || !items.length) bad('Cart is empty');
  const lines = [];
  for (const it of items) {
    const p = db.prepare('SELECT * FROM products WHERE id=?').get(it.productId); const q = Math.round(+it.qty);
    if (!p || !p.enabled) bad('Product unavailable'); if (!(q > 0 && q <= 100)) bad('Invalid quantity');
    if (p.track_stock && p.stock < q) bad(`Not enough stock: ${p.name} (${p.stock} left)`);
    lines.push({ p, q });
  }
  const total = r2(lines.reduce((a, l) => a + l.p.price * l.q, 0));
  const pay = ['cash', 'card', 'balance', 'upi'].includes(method) ? method : 'cash';
  if (pay === 'balance') {
    const u = userId && engine.userRow(userId); if (!u) bad('Choose a user to charge');
    if (u.balance < total && !u.allow_negative) bad('Balance too low');
  }
  const tx = db.transaction(() => {
    const inv = db.prepare('INSERT INTO invoices(user_id,host_id,operator_id,shift_id,total,method,created) VALUES(?,?,?,?,?,?,?)')
      .run(userId || null, hostId || null, op.id, shift ? shift.id : null, total, pay, now()).lastInsertRowid;
    for (const { p, q } of lines) {
      db.prepare('INSERT INTO invoice_lines(invoice_id,product_id,name,qty,price,cost) VALUES(?,?,?,?,?,?)').run(inv, p.id, p.name, q, p.price, p.cost);
      if (p.track_stock) db.prepare('UPDATE products SET stock=stock-? WHERE id=?').run(q, p.id);
    }
    if (pay === 'balance') engine.adjust(userId, { amount: -total, type: 'purchase', method: 'balance', note: `Invoice #${inv}`, operatorId: op.id, ref: inv });
    return inv;
  });
  const id = tx();
  audit(op.username, 'sale', { id, total, pay });
  engine.refreshProducts();
  engine.changed();
  return { id, total };
}
route('post', '/sales', (req) => makeSale({ op: req.op, userId: req.body.userId, hostId: req.body.hostId, items: req.body.items, method: req.body.method }));
route('get', '/invoices', () => {
  const inv = db.prepare(`SELECT i.*, u.username, o.username operator FROM invoices i LEFT JOIN users u ON u.id=i.user_id LEFT JOIN operators o ON o.id=i.operator_id ORDER BY i.id DESC LIMIT 100`).all();
  const lines = db.prepare('SELECT * FROM invoice_lines WHERE invoice_id=?');
  return inv.map((i) => ({ ...i, lines: lines.all(i.id) }));
});
route('post', '/invoices/:id/refund', { admin: true }, (req) => {
  const inv = db.prepare('SELECT * FROM invoices WHERE id=?').get(req.params.id);
  if (!inv) bad('Invoice not found', 404); if (inv.status !== 'paid') bad('Already refunded');
  const lines = db.prepare('SELECT * FROM invoice_lines WHERE invoice_id=?').all(inv.id);
  db.transaction(() => {
    db.prepare("UPDATE invoices SET status='refunded' WHERE id=?").run(inv.id);
    for (const l of lines) if (l.product_id) db.prepare('UPDATE products SET stock=stock+? WHERE id=? AND track_stock=1').run(l.qty, l.product_id);
    if (inv.method === 'balance' && inv.user_id) engine.adjust(inv.user_id, { amount: inv.total, type: 'refund', method: 'balance', note: `Refund invoice #${inv.id}`, operatorId: req.op.id, ref: inv.id });
  })();
  audit(req.op.username, 'invoice.refund', { id: inv.id });
  engine.changed(); return { ok: true };
});

/* client orders (customer requests from lock-screen client) */
route('post', '/orders/:id/accept', (req) => {
  const o = engine.orders.get(+req.params.id); if (!o) bad('Payment request not found', 404);
  if (o.paid) {
    engine.orders.delete(o.id);
    engine.emitHost(o.hostId, 'toast', { text: 'Your paid food order was accepted by the counter.' });
    audit(req.op.username, 'pinelabs.order-accepted', { orderId: o.id, invoiceId: o.invoiceId });
    engine.changed(); return { ok: true, invoiceId: o.invoiceId };
  }
  if (o.kind === 'topup') {
    needShift(req.op);
    const u = o.userId && engine.userRow(o.userId);
    if (!u || u.disabled) bad('Customer account is unavailable', 404);
    engine.adjust(o.userId, { amount: o.amount, type: 'deposit', method: 'upi', note: `Verified UPI recharge from ${(engine.hostRow(o.hostId) || {}).name || 'customer PC'}`, operatorId: req.op.id });
    engine.orders.delete(o.id);
    audit(req.op.username, 'user.upi-deposit', { userId: o.userId, amount: o.amount, requestId: o.id });
    engine.emitHost(o.hostId, 'toast', { text: `UPI payment verified. ${o.amount.toFixed(2)} added to your account.` });
    engine.changed();
    return { ok: true, balance: r2(engine.userRow(o.userId).balance) };
  }
  const method = o.paymentMethod === 'upi' ? 'upi' : (o.userId ? 'balance' : 'cash');
  const r = makeSale({ op: req.op, userId: o.userId, hostId: o.hostId, items: o.lines.map((l) => ({ productId: l.productId, qty: l.qty })), method: req.body.method || method });
  engine.orders.delete(o.id); engine.emitHost(o.hostId, 'toast', { text: o.paymentMethod === 'upi' ? 'UPI payment verified. Your order was accepted.' : 'Your order was accepted' });
  engine.changed(); return r;
});
route('post', '/orders/:id/reject', (req) => {
  const o = engine.orders.get(+req.params.id); if (!o) bad('Order not found', 404);
  if (o.paid) bad('This order is already paid. Accept it or handle a refund from the invoice.', 409);
  engine.orders.delete(o.id); engine.emitHost(o.hostId, 'toast', { text: 'Your order was declined' });
  engine.changed(); return { ok: true };
});

/* ---------- bills ---------- */
const billing = require('./billing');
route('get', '/bill-preview', (req) => {
  let sid = +req.query.sessionId;
  if (!sid && req.query.hostId) {   // the PC's current session, otherwise its most recent one
    const e = engine.live.get(+req.query.hostId);
    sid = e && e.sessionId ? e.sessionId : (db.prepare('SELECT id FROM sessions WHERE host_id=? ORDER BY id DESC LIMIT 1').get(+req.query.hostId) || {}).id;
  }
  const b = sid && billing.buildBill(sid);
  if (!b) bad('No session found for this bill', 404);
  return b;
});
route('post', '/bills', (req) => {
  const b = billing.createBill(+req.body.sessionId, req.op.id);
  if (!b) bad('Session not found', 404);
  audit(req.op.username, 'bill.create', { number: b.number, total: b.total });
  return b;
});
route('get', '/bills', () => db.prepare(`SELECT b.id,b.number,b.ts,b.total,b.session_id,o.username operator,h.name host,u.username customer
  FROM bills b LEFT JOIN operators o ON o.id=b.operator_id LEFT JOIN sessions s ON s.id=b.session_id LEFT JOIN hosts h ON h.id=s.host_id LEFT JOIN users u ON u.id=s.user_id ORDER BY b.id DESC LIMIT 200`).all());
route('get', '/bills/:id', (req) => {
  const r = db.prepare('SELECT json FROM bills WHERE id=?').get(req.params.id);
  if (!r) bad('Bill not found', 404);
  return JSON.parse(r.json);
});

/* ---------- shifts / register ---------- */
route('get', '/shift', (req) => {
  const s = engine.currentShift(req.op.id);
  return { shift: s || null, summary: s ? shiftSummary(s) : null };
});
function shiftSummary(s) {
  const sum = (sql, ...a) => db.prepare(sql).get(...a).v || 0;
  const to = s.closed || now() + 1;
  const depositsCash = sum("SELECT SUM(amount) v FROM transactions WHERE shift_id=? AND type='deposit' AND method='cash'", s.id);
  const withdrawals = sum("SELECT SUM(-amount) v FROM transactions WHERE shift_id=? AND type='withdraw'", s.id);
  const cashSales = sum("SELECT SUM(total) v FROM invoices WHERE shift_id=? AND method='cash' AND status='paid'", s.id);
  const cardSales = sum("SELECT SUM(total) v FROM invoices WHERE shift_id=? AND method='card' AND status='paid'", s.id);
  const pkgCash = sum("SELECT SUM(CAST(substr(note, instr(note,'cash ')+5) AS REAL)) v FROM transactions WHERE shift_id=? AND type='package' AND method='cash'", s.id);
  const moves = sum('SELECT SUM(amount) v FROM cash_moves WHERE shift_id=?', s.id);
  const expected = r2(s.open_cash + depositsCash + cashSales + pkgCash - withdrawals + moves);
  return { depositsCash: r2(depositsCash), cashSales: r2(cashSales), cardSales: r2(cardSales), pkgCash: r2(pkgCash), withdrawals: r2(withdrawals), moves: r2(moves), expected, from: s.opened, to };
}
route('post', '/shift/open', (req) => {
  if (engine.currentShift(req.op.id)) bad('You already have an open shift');
  const id = db.prepare('INSERT INTO shifts(operator_id,opened,open_cash) VALUES(?,?,?)').run(req.op.id, now(), +req.body.openCash || 0).lastInsertRowid;
  audit(req.op.username, 'shift.open', { id }); return { id };
});
route('post', '/shift/cash', (req) => {
  const s = engine.currentShift(req.op.id); if (!s) bad('Open a shift first');
  const amt = +req.body.amount; if (!Number.isFinite(amt) || amt === 0) bad('Enter an amount (negative for pay-out)');
  db.prepare('INSERT INTO cash_moves(shift_id,ts,amount,note) VALUES(?,?,?,?)').run(s.id, now(), amt, req.body.note || null);
  audit(req.op.username, 'shift.cash', { amt }); return { ok: true };
});
route('post', '/shift/close', (req) => {
  const s = engine.currentShift(req.op.id); if (!s) bad('No open shift');
  const sum = shiftSummary(s);
  db.prepare('UPDATE shifts SET closed=?, close_cash=?, expected_cash=?, note=? WHERE id=?').run(now(), +req.body.closeCash || 0, sum.expected, req.body.note || null, s.id);
  audit(req.op.username, 'shift.close', { id: s.id, expected: sum.expected, counted: +req.body.closeCash });
  return { ok: true, expected: sum.expected, counted: +req.body.closeCash || 0, difference: r2((+req.body.closeCash || 0) - sum.expected) };
});
route('get', '/shifts', { admin: true }, () =>
  db.prepare('SELECT s.*, o.username operator FROM shifts s LEFT JOIN operators o ON o.id=s.operator_id ORDER BY s.id DESC LIMIT 60').all()
    .map((s) => ({ ...s, summary: shiftSummary(s) })));

/* ---------- reports ---------- */
route('get', '/reports', { admin: true }, (req) => {
  const from = +req.query.from || now() - 7 * 86400, to = +req.query.to || now() + 1;
  const one = (sql, ...a) => db.prepare(sql).get(from, to, ...a);
  const day = "strftime('%Y-%m-%d', ts, 'unixepoch', 'localtime')";
  const out = {
    from, to,
    cashIn: one("SELECT COALESCE(SUM(amount),0) v FROM transactions WHERE ts BETWEEN ? AND ? AND type='deposit'").v
      + one("SELECT COALESCE(SUM(total),0) v FROM invoices WHERE created BETWEEN ? AND ? AND method IN ('cash','card') AND status='paid'").v,
    usage: one("SELECT COALESCE(SUM(cost),0) v FROM sessions WHERE started BETWEEN ? AND ?").v,
    productSales: one("SELECT COALESCE(SUM(total),0) v FROM invoices WHERE created BETWEEN ? AND ? AND status='paid'").v,
    sessions: one("SELECT COUNT(*) v FROM sessions WHERE started BETWEEN ? AND ?").v,
    hoursUsed: r2(one("SELECT COALESCE(SUM(seconds_used),0) v FROM sessions WHERE started BETWEEN ? AND ?").v / 3600),
    profit: 0,
    byDay: db.prepare(`SELECT ${day.replace('ts', 'started')} day, COUNT(*) sessions, ROUND(SUM(cost),2) usage, ROUND(SUM(seconds_used)/3600.0,2) hours FROM sessions WHERE started BETWEEN ? AND ? GROUP BY day ORDER BY day`).all(from, to),
    salesByDay: db.prepare(`SELECT ${day.replace('ts', 'created')} day, ROUND(SUM(total),2) total FROM invoices WHERE created BETWEEN ? AND ? AND status='paid' GROUP BY day ORDER BY day`).all(from, to),
    topProducts: db.prepare(`SELECT l.name, SUM(l.qty) qty, ROUND(SUM(l.qty*l.price),2) revenue, ROUND(SUM(l.qty*(l.price-l.cost)),2) profit
      FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE i.created BETWEEN ? AND ? AND i.status='paid' GROUP BY l.name ORDER BY revenue DESC LIMIT 10`).all(from, to),
    byHost: db.prepare(`SELECT h.name, COUNT(*) sessions, ROUND(SUM(s.cost),2) usage, ROUND(SUM(s.seconds_used)/3600.0,2) hours
      FROM sessions s JOIN hosts h ON h.id=s.host_id WHERE s.started BETWEEN ? AND ? GROUP BY h.name
      UNION ALL
      SELECT c.name, COUNT(*) sessions, ROUND(SUM(s.cost),2) usage, ROUND(SUM(s.seconds_used)/3600.0,2) hours
      FROM sessions s JOIN consoles c ON c.id=s.console_id WHERE s.started BETWEEN ? AND ? GROUP BY c.name
      ORDER BY hours DESC`).all(from, to, from, to),
    topUsers: db.prepare(`SELECT u.username, ROUND(SUM(s.cost),2) usage, ROUND(SUM(s.seconds_used)/3600.0,2) hours
      FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.started BETWEEN ? AND ? GROUP BY u.username ORDER BY usage DESC LIMIT 10`).all(from, to)
  };
  out.productProfit = r2(out.topProducts.reduce((a, p) => a + p.profit, 0));
  for (const k of ['cashIn', 'usage', 'productSales']) out[k] = r2(out[k]);
  delete out.profit;
  return out;
});


/* ---------- extras: Wake-on-LAN, backups ---------- */
const { magicPacket } = require('./net');
route('post', '/hosts/:id/wake', async (req, res) => {
  const h = db.prepare('SELECT * FROM hosts WHERE id=?').get(req.params.id);
  if (!h) bad('Host not found', 404);
  const r = await engine.wakeHost(h.id);
  if (r.error) bad(r.error);
  audit(req.op.username, 'host.wake', { id: h.id, via: r.via });
  if (!r.ok) bad('Could not send the wake packet');
  res.json({ ok: true, via: r.via, note: r.via.length ? `Sent by ${r.via[0]} on the same network (${r.subnet})` : (r.subnet ? `Sent from the server only. No other PC is online in ${r.subnet}, so a router that blocks broadcasts will stop it.` : 'Sent from the server') });
});
route('post', '/hosts/wake-all', async (req, res) => {
  let n = 0;
  for (const h of engine.snapshot().hosts) { if (h.online) continue; const r = await engine.wakeHost(h.id); if (r.ok) n++; }
  audit(req.op.username, 'hosts.wake.all', { n }); res.json({ ok: true, count: n });
});

/* ----- networks (VLANs) seen from the PCs' own reports ----- */
const jsonSetting = (k) => { try { return JSON.parse(getSetting(k) || '{}'); } catch (e) { return {}; } };
route('get', '/networks', () => {
  const labels = jsonSetting('network_labels'), vlans = jsonSetting('network_vlans');
  const snap = engine.snapshot().hosts, map = new Map();
  for (const h of snap) {
    const k = h.subnet || 'unknown';
    const r = map.get(k) || { subnet: k, label: labels[k] || '', vlan: vlans[k] || '', total: 0, online: 0, hosts: [] };
    r.total++; if (h.online) r.online++; r.hosts.push(h.name); map.set(k, r);
  }
  for (const k of Object.keys(vlans)) if (!map.has(k)) map.set(k, { subnet: k, label: labels[k] || '', vlan: vlans[k], total: 0, online: 0, hosts: [] });
  const pcs = snap.map((h) => ({ id: h.id, name: h.name, status: h.status, seen_ip: h.ip || '', own_ip: h.local_ip || '', mac: h.mac || '', subnet: h.subnet || '', vlan: vlans[h.subnet] || '', label: labels[h.subnet] || '' }));
  return {
    networks: [...map.values()].sort((a, b) => a.subnet.localeCompare(b.subnet)), pcs,
    serverAddresses: require('./cluster').localAddresses(), serverName: require('os').hostname(), port: +process.env.PORT || 3000,
    access: { pc: getSetting('allow_pc_nets') || '', staff: getSetting('allow_staff_nets') || '' }
  };
});
route('put', '/networks/label', { admin: true }, (req) => {
  const { subnet, label, vlan } = req.body || {};
  if (!/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(String(subnet || ''))) bad('Bad subnet');
  if (label !== undefined) { const l = jsonSetting('network_labels'); const t = String(label || '').trim().slice(0, 60); if (t) l[subnet] = t; else delete l[subnet]; setSetting('network_labels', JSON.stringify(l)); }
  if (vlan !== undefined) {
    const v = String(vlan || '').trim(); if (v && !/^\d{1,4}$/.test(v)) bad('A VLAN tag is a number from 1 to 4094'); if (v && (+v < 1 || +v > 4094)) bad('A VLAN tag is a number from 1 to 4094');
    const m = jsonSetting('network_vlans'); if (v) m[subnet] = v; else delete m[subnet]; setSetting('network_vlans', JSON.stringify(m));
  }
  audit(req.op.username, 'network.label', { subnet, label, vlan }); engine.changed(); return { ok: true };
});
// Scan a VLAN (by its tag, mapped to subnets above) or a subnet for machines that answer, and say which are known cafe PCs.
route('post', '/networks/scan', { admin: true }, async (req) => {
  const b = req.body || {}, vlans = jsonSetting('network_vlans'); let cidrs = [];
  if (b.vlan !== undefined && String(b.vlan).trim()) {
    const tag = String(b.vlan).trim(); cidrs = Object.keys(vlans).filter((k) => String(vlans[k]) === tag);
    if (!cidrs.length) bad(`No subnet is assigned to VLAN ${tag} yet. Enter the subnet for it in the table above first.`);
  } else if (b.cidr) cidrs = [String(b.cidr).trim()]; else bad('Enter a VLAN tag or a subnet');
  const hosts = db.prepare('SELECT id,name,ip,local_ip,subnet,mac FROM hosts').all(), results = [];
  for (const c of cidrs) {
    let r; try { r = await require('./scan').scan(c); } catch (e) { bad(e.message); }
    const seen = new Set(r.found.map((f) => f.ip));
    for (const f of r.found) { const h = hosts.find((x) => x.ip === f.ip || x.local_ip === f.ip); f.pc = h ? h.name : ''; }
    r.missing = hosts.filter((h) => h.subnet === r.cidr && !seen.has(h.local_ip) && !seen.has(h.ip)).map((h) => h.name);
    results.push(r);
  }
  audit(req.op.username, 'network.scan', { cidrs }); return { results };
});
// Who may reach the server. PC networks may only open the PC connection; staff networks may use the console and API.
// Empty = no restriction. Refuses a staff list that would lock out the admin who is saving it.
route('put', '/networks/access', { admin: true }, (req) => {
  const N = require('./net'), b = req.body || {}, out = {};
  for (const [k, key] of [['pc', 'allow_pc_nets'], ['staff', 'allow_staff_nets']]) {
    if (b[k] === undefined) continue;
    const r = N.parseCidrList(b[k]); if (r.bad.length) bad('Not a valid subnet: ' + r.bad.join(', '));
    out[key] = r.list.map((c) => c.text).join(', ');
  }
  if (out.allow_staff_nets !== undefined && !N.ipAllowed(out.allow_staff_nets, req.ip)) bad(`That would lock you out: you are connecting from ${String(req.ip).replace('::ffff:', '')}, which is not in the staff list.`);
  for (const [k, v] of Object.entries(out)) setSetting(k, v);
  audit(req.op.username, 'network.access', out); return { ok: true, ...out };
});

/* ----- files on a PC: the server reaches into the PC over the PC's own connection, never the other way round ----- */
const fsPath = (p) => { p = String(p === undefined ? '' : p); if (p.length > 1024 || p.includes('\0')) bad('Bad path'); return p; };
route('get', '/hosts/:id/fs/list', { perm: 'files' }, async (req) => {
  const id = hid(req), p = fsPath(req.query.path); audit(req.op.username, 'files.list', { id, path: p });
  return engine.rpc(id, { type: 'fs', op: 'list', path: p, by: req.op.username }, 20000);
});
route('post', '/hosts/:id/fs/op', { perm: 'files' }, async (req) => {
  const id = hid(req), b = req.body || {};
  if (!['mkdir', 'delete', 'rename'].includes(b.op)) bad('Unknown action');
  const p = fsPath(b.path), to = b.to === undefined ? undefined : fsPath(b.to); if (!p) bad('Choose a file or folder');
  audit(req.op.username, 'files.' + b.op, { id, path: p, to });
  return engine.rpc(id, { type: 'fs', op: b.op, path: p, to, by: req.op.username }, 30000);
});
async function streamFromPc(res, id, p, by) {
  const CH = 1024 * 1024;
  let first = await engine.rpc(id, { type: 'fs', op: 'read', path: p, offset: 0, length: CH, by }, 30000);
  audit(by, 'files.download', { id, path: p, size: first.size });
  const name = p.split(/[\\/]/).pop().replace(/[^\w.\- ()]/g, '_') || 'file';
  res.set({ 'Content-Type': 'application/octet-stream', 'Content-Length': first.size, 'Content-Disposition': `attachment; filename="${name}"` });
  let off = 0, cur = first, gone = false; res.on('close', () => { gone = true; });
  for (;;) {
    const buf = Buffer.from(cur.data || '', 'base64'); if (buf.length) { if (!res.write(buf)) await new Promise((r) => res.once('drain', r)); off += buf.length; }
    if (gone || cur.eof || !buf.length || off >= first.size) break;
    cur = await engine.rpc(id, { type: 'fs', op: 'read', path: p, offset: off, length: CH, by }, 30000);
  }
  res.end();
}
route('get', '/hosts/:id/fs/download', { perm: 'files' }, async (req, res) => {
  const id = hid(req), p = fsPath(req.query.path); if (!p) bad('Choose a file');
  await streamFromPc(res, id, p, req.op.username);
});
// a one-use link lets the browser save a file of any size straight to disk (a normal fetch would hold the whole file in memory)
const tickets = new Map();
route('post', '/hosts/:id/fs/ticket', { perm: 'files' }, (req) => {
  const id = hid(req), p = fsPath(req.body.path); if (!p) bad('Choose a file');
  const t = crypto.randomBytes(18).toString('hex'); tickets.set(t, { id, p, by: req.op.username, exp: Date.now() + 60000 });
  for (const [k, v] of tickets) if (v.exp < Date.now()) tickets.delete(k);
  return { t };
});
router.get('/dl/:t', async (req, res) => {
  const k = tickets.get(req.params.t); tickets.delete(req.params.t);
  if (!k || k.exp < Date.now()) return res.status(410).type('text/plain').send('This download link expired. Start the download again.');
  try { await streamFromPc(res, k.id, k.p, k.by); } catch (e) { if (!res.headersSent) res.status(502).type('text/plain').send(e.message || 'The PC did not answer'); else res.destroy(); }
});
route('post', '/hosts/:id/fs/upload', { perm: 'files' }, (req) => new Promise((resolve, reject) => {
  const id = hid(req), p = fsPath(req.query.path); if (!p) return reject(new HttpError(400, 'Choose a destination file name'));
  // streamed to the PC in 1 MB pieces, one at a time, so a file of any size never has to fit in memory
  const CH = 1024 * 1024; let off = 0, buf = Buffer.alloc(0), chain = Promise.resolve(), failed = false, started = false;
  const send = (data) => { const o = off; off += data.length; started = true; chain = chain.then(() => engine.rpc(id, { type: 'fs', op: 'write', path: p, offset: o, data: data.toString('base64'), by: req.op.username }, 60000)); chain.catch(() => {}); return chain; };
  const fail = (e) => { if (failed) return; failed = true; req.destroy(); reject(e instanceof HttpError ? e : new HttpError(502, e.message || 'The PC stopped answering')); };
  req.on('data', (c) => { buf = Buffer.concat([buf, c]); while (buf.length >= CH) { const piece = buf.subarray(0, CH); buf = buf.subarray(CH); send(piece).catch(fail); } if (off > 0 && chain) { req.pause(); chain.then(() => req.resume(), () => {}); } });
  req.on('end', () => { if (failed) return; if (buf.length || !started) send(buf).catch(fail); chain.then(() => { audit(req.op.username, 'files.upload', { id, path: p, size: off }); resolve({ ok: true, size: off }); }, fail); });
  req.on('error', fail);
}));

/* ----- files for the PCs (zips, installers, whole game folders; any size) ----- */
const fstore = require('./filestore'), tarlib = require('./tar');
const filesDir = fstore.dir, cleanName = fstore.clean;
const fileRows = () => db.prepare('SELECT id,name,size,sha256,created,src,kind FROM files ORDER BY name').all();
route('get', '/files', () => fileRows().map((f) => ({ id: f.id, name: f.name, size: f.size, sha256: f.sha256, created: f.created, linked: !!f.src, kind: f.kind || 'file', src: f.src || null })));
// store an upload (or an import from a PC) on disk while hashing it; no size limit except the free space on the server's disk
function storeStream(readable, name, declared) {
  return new Promise((resolve, reject) => {
    const free = fstore.free(filesDir);
    if (declared && declared > free - 64 * 1024 * 1024) return reject(new HttpError(507, `Not enough free space on the server (${(free / 1073741824).toFixed(1)} GB free)`));
    const stored = crypto.randomBytes(12).toString('hex'), tmp = path.join(filesDir, stored + '.part'), h = crypto.createHash('sha256');
    const out = fs.createWriteStream(tmp); let size = 0, dead = false;
    const abort = (err) => { if (dead) return; dead = true; out.destroy(); fs.unlink(tmp, () => {}); reject(err); };
    readable.on('data', (c) => { size += c.length; h.update(c); });
    readable.on('aborted', () => abort(new HttpError(400, 'Upload interrupted')));
    readable.on('error', abort); out.on('error', (e) => abort(new HttpError(507, 'Could not write the file: ' + e.message)));
    out.on('finish', () => {
      if (dead) return;
      if (!size) { fs.unlink(tmp, () => {}); return reject(new HttpError(400, 'The file is empty')); }
      fs.renameSync(tmp, path.join(filesDir, stored));
      const id = db.prepare('INSERT INTO files(name,stored,size,sha256,created,kind) VALUES(?,?,?,?,?,?)').run(cleanName(name), stored, size, h.digest('hex'), now(), 'file').lastInsertRowid;
      resolve({ id, name: cleanName(name), size });
    });
    readable.pipe(out);
  });
}
route('post', '/files', { admin: true }, async (req) => {
  fs.mkdirSync(filesDir, { recursive: true });
  const r = await storeStream(req, req.query.name, +req.headers['content-length'] || 0);
  audit(req.op.username, 'files.add', r); return r;
});
route('delete', '/files/:id', { admin: true }, (req) => {
  const f = db.prepare('SELECT * FROM files WHERE id=?').get(+req.params.id); if (!f) bad('File not found', 404);
  db.prepare("DELETE FROM apps WHERE exe=?").run('file:' + f.id);
  db.prepare('DELETE FROM files WHERE id=?').run(f.id);
  if (!f.src) fs.unlink(path.join(filesDir, f.stored), () => {});   // a linked file or folder on the server is never deleted
  audit(req.op.username, 'files.delete', { id: f.id, name: f.name }); engine.refreshApps(); engine.changed();
  return { ok: true };
});

// the server's own disk: only folders under the library roots can be browsed or linked
route('get', '/library', { admin: true }, () => ({ roots: fstore.roots(), sep: path.sep }));
route('put', '/library', { admin: true }, (req) => {
  const dirs = [...new Set((Array.isArray(req.body.dirs) ? req.body.dirs : []).map((d) => String(d || '').trim()).filter(Boolean))].slice(0, 20);
  for (const d of dirs) { if (!path.isAbsolute(d)) bad('Use full folder paths, for example D:\\Games or /srv/games: ' + d); let st; try { st = fs.statSync(d); } catch (e) { bad('Folder not found on the server: ' + d); } if (!st.isDirectory()) bad('Not a folder: ' + d); }
  setSetting('library_dirs', JSON.stringify(dirs)); audit(req.op.username, 'library.update', { dirs });
  return { roots: dirs };
});
route('get', '/library/browse', { admin: true }, (req) => {
  const p = String(req.query.path || '');
  if (!p) return { path: '', parent: null, entries: fstore.roots().map((r) => ({ name: r, dir: true, path: r })) };
  const real = fstore.inRoot(p); if (!real) bad('That folder is outside the library folders', 403);
  let names; try { names = fs.readdirSync(real, { withFileTypes: true }); } catch (e) { bad('Cannot read that folder: ' + e.code); }
  const entries = names.slice(0, 3000).map((d) => { let st = null; try { st = fs.statSync(path.join(real, d.name)); } catch (e) {} return { name: d.name, dir: d.isDirectory(), size: st && !st.isDirectory() ? st.size : null, path: path.join(real, d.name) }; })
    .sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
  const par = path.dirname(real), parent = fstore.roots().some((r) => { try { return fs.realpathSync(r) === real; } catch (e) { return false; } }) ? '' : (fstore.inRoot(par) ? par : '');
  return { path: real, parent, entries, truncated: names.length > 3000 };
});
route('post', '/files/link', { admin: true }, async (req) => {
  const real = fstore.inRoot(req.body.path); if (!real) bad('Choose a file or folder inside a library folder', 403);
  const st = fs.statSync(real), name = cleanName(req.body.name || path.basename(real));
  const kind = st.isDirectory() ? 'dir' : 'file', row = { src: real };
  const d = await fstore.describe(row);
  const id = db.prepare('INSERT INTO files(name,stored,size,sha256,created,src,kind) VALUES(?,?,?,?,?,?,?)').run(name, '', d.size, null, now(), real, kind).lastInsertRowid;
  audit(req.op.username, 'files.link', { id, name, path: real, kind });
  return { id, name, size: d.size, kind };
});

// pull a file from a PC (through the PC file browser) into the server's files. Runs in the background; progress is listed here.
const jobs = new Map(); let jobSeq = 0;
route('post', '/hosts/:id/fs/import', { perm: 'files' }, async (req) => {
  const id = hid(req), p = fsPath(req.body.path); if (!p) bad('Choose a file');
  const CH = 1024 * 1024, first = await engine.rpc(id, { type: 'fs', op: 'read', path: p, offset: 0, length: CH, by: req.op.username }, 30000);
  if (!first.size) bad('The file is empty');
  const free = fstore.free(filesDir); if (first.size > free - 64 * 1024 * 1024) bad(`Not enough free space on the server (${(free / 1073741824).toFixed(1)} GB free)`, 507);
  const job = { id: ++jobSeq, name: p.split(/[\\/]/).pop(), total: first.size, done: 0, state: 'running', error: '' }; jobs.set(job.id, job);
  audit(req.op.username, 'files.import', { id, path: p, size: first.size });
  const { Readable } = require('stream');
  const src = Readable.from((async function* () {
    let cur = first, off = 0;
    for (;;) {
      const buf = Buffer.from(cur.data || '', 'base64'); if (buf.length) { off += buf.length; job.done = off; yield buf; }
      if (cur.eof || !buf.length || off >= first.size) break;
      cur = await engine.rpc(id, { type: 'fs', op: 'read', path: p, offset: off, length: CH, by: req.op.username }, 30000);
    }
  })());
  storeStream(src, job.name, 0).then((r) => { job.state = 'done'; job.fileId = r.id; engine.changed(); }).catch((e) => { job.state = 'failed'; job.error = e.message; });
  return { job: job.id };
});
route('get', '/files/jobs', { admin: true }, () => [...jobs.values()].slice(-20));
// PCs fetch files with their own enrollment token (not an operator login)
router.get('/client-files/:id', async (req, res) => {
  const tok = String(req.headers['x-host-token'] || ''), name = String(req.headers['x-host-name'] || '');
  const h = db.prepare('SELECT token FROM hosts WHERE name=?').get(name);
  const a = Buffer.from(tok), b = Buffer.from((h && h.token) || '');
  if (!h || !h.token || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Not authorised' });
  const row = db.prepare('SELECT * FROM files WHERE id=?').get(+req.params.id);
  if (!row) return res.status(404).json({ error: 'File not found' });
  try {
    const d = await fstore.describe(row); if (d.error) return res.status(404).json({ error: d.error });
    res.set({ 'Content-Type': d.kind === 'dir' ? 'application/x-tar' : 'application/octet-stream', 'X-File-Kind': d.kind, 'X-File-Ver': d.ver, 'X-File-Sha256': d.sha || '' });
    if (d.kind === 'dir') return tarlib.tarStream(d.real).on('error', () => res.destroy()).pipe(res);   // chunked: no length known in advance
    res.set('Content-Length', d.size);
    fs.createReadStream(d.file).on('error', () => res.destroy()).pipe(res);
  } catch (e) { res.status(500).json({ error: 'Could not read the file' }); }
});

/* ----- LanCache (lancache.net): shared game download cache ----- */
const lan = require('./lancache');
const lcSettings = () => ({ enabled: getSetting('lancache_enabled') === '1', size_gb: +getSetting('lancache_size_gb') || 500, dir: getSetting('lancache_dir') || '/srv/lancache', ip: getSetting('lancache_ip') || '', upstream: (getSetting('lancache_upstream_dns') || '8.8.8.8').replace(/;/g, ', ') });
route('get', '/lancache', { admin: true }, async () => {
  const s = lcSettings(), free = lan.nearestFree(s.dir);
  return { ...s, addresses: require('./cluster').localAddresses(), freeGb: free === null ? null : Math.floor(free / 1073741824), status: s.ip && lan.isIp(s.ip) ? await lan.probe(s.ip) : null };
});
route('put', '/lancache', { admin: true }, (req) => {
  let o; try { o = lan.validate(req.body); } catch (e) { bad(e.message); }
  setSetting('lancache_enabled', o.enabled ? '1' : '0'); setSetting('lancache_size_gb', String(o.size_gb)); setSetting('lancache_dir', o.dir); setSetting('lancache_ip', o.ip); setSetting('lancache_upstream_dns', o.upstream);
  audit(req.op.username, 'lancache.update', { size_gb: o.size_gb, dir: o.dir, ip: o.ip, enabled: o.enabled });
  engine.changed(); return { ok: true };
});
route('get', '/lancache/files', { admin: true }, () => { const s = lcSettings(); if (!s.ip) bad('Save the cache settings first'); return lan.files({ ...s, upstream: s.upstream.replace(/, /g, ';') }); });

/* ----- what staff may do without an admin ----- */
// The Windows account the staff desktop runs as. Its password is kept on the server and handed to a PC only after a staff/admin sign-in has been verified.
route('get', '/staff-pc', { admin: true }, () => ({ user: getSetting('staff_pc_user') || 'cafestaff', hasPass: !!getSetting('staff_pc_pass') }));
route('put', '/staff-pc', { admin: true }, (req) => {
  const u = String(req.body.user || '').replace(/[^\w.\- ]/g, '').slice(0, 30);
  if (!u) bad('Enter the Windows account name');
  setSetting('staff_pc_user', u);
  if (req.body.password) { if (String(req.body.password).length < 4) bad('The Windows password must be at least 4 characters'); setSetting('staff_pc_pass', String(req.body.password)); }
  audit(req.op.username, 'staffpc.update', { user: u, passwordChanged: !!req.body.password });
  return { user: u, hasPass: !!getSetting('staff_pc_pass') };
});
route('get', '/permissions', { admin: true }, () => ({ perms: require('./perms').staffPerms(), labels: require('./perms').LABELS }));
route('put', '/permissions', { admin: true }, (req) => {
  const P = require('./perms'), cur = P.staffPerms(), b = req.body || {};
  for (const k of Object.keys(P.DEFAULTS)) if (k in b) cur[k] = !!b[k];
  setSetting('staff_perms', JSON.stringify(cur)); audit(req.op.username, 'permissions.update', cur); return { perms: cur };
});

/* ----- cluster: standby replicas ----- */
route('get', '/cluster', { admin: true }, () => require('./cluster').adminView());
route('post', '/cluster/rotate-key', { admin: true }, (req) => { setSetting('repl_key', crypto.randomBytes(16).toString('hex')); audit(req.op.username, 'cluster.key.rotate', {}); return require('./cluster').adminView(); });
route('post', '/backup', { admin: true }, async (req, res) => {
  const f = await require('./backup').runBackup();
  audit(req.op.username, 'backup', { file: f }); res.json({ ok: true, file: f });
});

/* ---------- balance: add or take away money / time for any user (also used from a PC card) ---------- */
// cash=true: money really moved over the counter (needs an open shift, shows in the register).
// cash=false: a correction or gift. Admin only, and a reason is required.
route('post', '/users/:id/adjust', (req) => {
  const id = +req.params.id, u = engine.userRow(id); if (!u) bad('User not found', 404);
  const amount = req.body.amount === undefined || req.body.amount === '' ? 0 : +req.body.amount;
  const minutes = req.body.minutes === undefined || req.body.minutes === '' ? 0 : Math.round(+req.body.minutes);
  if (!Number.isFinite(amount) || !Number.isFinite(minutes) || Math.abs(amount) > 100000 || Math.abs(minutes) > 100000) bad('Enter valid numbers');
  if (!amount && !minutes) bad('Enter an amount or minutes');
  const cash = req.body.cash === true || req.body.cash === 'true' || req.body.cash === 1;
  const note = String(req.body.note || '').trim().slice(0, 200);
  if (!cash) { if (!require('./perms').can(req.op, 'noncash')) bad('Your account may only change a balance together with cash. An admin can allow more under Setup > Permissions.', 403); if (!note) bad('Enter a reason'); }
  if (cash && amount) needShift(req.op);
  if (amount < 0 && u.balance + amount < 0 && !u.allow_negative) bad(`Balance is only ${r2(u.balance)}`);
  if (minutes < 0 && u.seconds + minutes * 60 < 0) bad(`Only ${Math.floor(u.seconds / 60)} minutes in the account`);
  if (amount) engine.adjust(id, { amount, type: cash ? (amount > 0 ? 'deposit' : 'withdraw') : 'adjust', method: cash ? 'cash' : null, note: note || (cash ? null : 'Adjustment'), operatorId: req.op.id });
  if (minutes) engine.adjust(id, { seconds: minutes * 60, type: 'time-adjust', note: note || 'Manual time adjustment', operatorId: req.op.id });
  audit(req.op.username, 'user.adjust', { id, amount, minutes, cash, note });
  const f = engine.userRow(id); return { balance: r2(f.balance), seconds: f.seconds };
});

/* ---------- wallpapers: built-in presets plus pictures you upload ---------- */
function wallpaperOk(k) { k = String(k); const m = /^custom:(\d+)$/.exec(k); return m ? !!db.prepare('SELECT 1 FROM wallpapers WHERE id=?').get(+m[1]) : engine.WALLPAPER_PRESETS.includes(k); }
route('get', '/wallpapers', () => ({ presets: engine.WALLPAPER_PRESETS, custom: db.prepare('SELECT id,name,length(data) size FROM wallpapers ORDER BY id').all() }));
route('get', '/wallpapers/:id', (req) => { const w = db.prepare('SELECT id,name,data FROM wallpapers WHERE id=?').get(+req.params.id); if (!w) bad('Not found', 404); return w; });
route('post', '/wallpapers', { admin: true }, (req) => {
  const name = String(req.body.name || 'Wallpaper').trim().slice(0, 60) || 'Wallpaper', data = req.body.data;
  if (typeof data !== 'string' || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(data)) bad('Wallpaper must be a PNG, JPEG or WebP picture');
  if (data.length > 1500000) bad('Wallpaper is too large (max about 1 MB)');
  if (db.prepare('SELECT COUNT(*) c FROM wallpapers').get().c >= 30) bad('Remove an old wallpaper first (limit 30)');
  const id = db.prepare('INSERT INTO wallpapers(name,data,created) VALUES(?,?,?)').run(name, data, now()).lastInsertRowid;
  audit(req.op.username, 'wallpaper.add', { id, name }); return { id, name };
});
route('delete', '/wallpapers/:id', { admin: true }, (req) => {
  const id = +req.params.id, key = 'custom:' + id;
  db.prepare('DELETE FROM wallpapers WHERE id=?').run(id);
  if (getSetting('wallpaper') === key) setSetting('wallpaper', 'slate');
  db.prepare('UPDATE hosts SET wallpaper=NULL WHERE wallpaper=?').run(key);
  audit(req.op.username, 'wallpaper.delete', { id }); engine.refreshWallpapers(); engine.changed(); return { ok: true };
});

/* ---------- terms and conditions: who accepted what, and when ---------- */
route('get', '/terms-log', { admin: true }, (req) => db.prepare(`SELECT t.ts,t.version,u.username,h.name host FROM terms_log t LEFT JOIN users u ON u.id=t.user_id LEFT JOIN hosts h ON h.id=t.host_id ORDER BY t.id DESC LIMIT ?`).all(Math.min(+req.query.limit || 100, 500)));

/* ---------- watching and remote support ---------- */
// Viewing a screen: any operator. Taking control or running diagnostics: admin only. Every remote session is audited and
// the customer sees a banner on the PC for as long as someone is watching or controlling it.
const hid = (req) => { const id = +req.params.id; if (!db.prepare('SELECT 1 FROM hosts WHERE id=?').get(id)) bad('Computer not found', 404); return id; };
route('get', '/hosts/:id/screen', async (req) => engine.rpc(hid(req), { type: 'screenshot', by: req.op.username, width: Math.min(Math.max(+req.query.w || 960, 320), 1600) }, 10000));
route('post', '/hosts/:id/remote', async (req) => {
  const id = hid(req), mode = req.body.mode;
  if (!['off', 'view', 'control'].includes(mode)) bad('Unknown mode');
  if (mode === 'control' && !require('./perms').can(req.op, 'control')) bad('Your account is not allowed to take control of a PC. An admin can change this under Setup > Permissions.', 403);
  const r = await engine.rpc(id, { type: 'banner', mode, by: req.op.username });
  if (req.body.audit !== false) audit(req.op.username, 'remote.' + mode, { id });
  return r;
});
route('post', '/hosts/:id/input', { perm: 'control' }, async (req) => {
  const b = req.body, id = hid(req), kinds = ['move', 'click', 'dblclick', 'rclick', 'scroll', 'text', 'key'];
  if (!kinds.includes(b.kind)) bad('Unknown input');
  const inb = (n) => Number.isFinite(+n) && +n >= 0 && +n <= 1;
  if (['move', 'click', 'dblclick', 'rclick'].includes(b.kind) && !(inb(b.x) && inb(b.y))) bad('Bad position');
  if (b.kind === 'text' && (typeof b.text !== 'string' || b.text.length > 200)) bad('Text too long');
  if (b.kind === 'key' && !/^(enter|escape|tab|backspace|delete|up|down|left|right|home|end|pageup|pagedown|space|f[1-9]|f1[0-2])$/.test(String(b.key))) bad('Unsupported key');
  return engine.rpc(id, { type: 'input', by: req.op.username, kind: b.kind, x: +b.x, y: +b.y, dy: Math.max(-10, Math.min(10, Math.round(+b.dy || 0))), text: b.text, key: b.key });
});
const DIAG = { sysinfo: 'System summary', network: 'Network', ping: 'Ping the server', processes: 'Running programs', disk: 'Disk space', 'kill-process': 'Close a program', 'restart-client': 'Restart the cafe client' };
route('get', '/diag-list', () => DIAG);
route('post', '/hosts/:id/diag', { perm: 'diag' }, async (req) => {
  const id = hid(req), t = req.body.id;
  if (!(t in DIAG)) bad('Unknown check');
  if (t === 'kill-process' && !/^[\w][\w .-]{0,59}$/.test(String(req.body.arg || ''))) bad('Enter a program name such as notepad.exe');
  const r = await engine.rpc(id, { type: 'diag', id: t, arg: req.body.arg, server: req.protocol + '://' + req.get('host'), by: req.op.username }, 25000);
  audit(req.op.username, 'remote.diag', { id, check: t, arg: t === 'kill-process' ? req.body.arg : undefined });
  return r;
});


/* ---------- public gaming lounge website and reservations ---------- */
function websiteContent() {
  try { const v = JSON.parse(getSetting('website_content') || '{}'); return v && typeof v === 'object' ? v : {}; }
  catch (_) { return {}; }
}
function reservationInput(b, source) {
  const name = String(b.name || b.customerName || '').trim().slice(0, 100);
  const phone = String(b.phone || '').trim();
  const email = String(b.email || '').trim().slice(0, 160);
  const hostId = Number(b.hostId);
  const startAt = String(b.startAt || '');
  const startMs = Date.parse(startAt);
  const duration = Number(b.durationMinutes || 60);
  const notes = String(b.notes || '').trim().slice(0, 1000);
  if (!name) bad('Customer name is required');
  if (!/^\+?[0-9 ()-]{7,20}$/.test(phone)) bad('Enter a valid phone number');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad('Enter a valid email address');
  if (!Number.isInteger(hostId) || hostId < 1) bad('Choose a PC');
  if (!Number.isFinite(startMs) || !/(Z|[+-]\d{2}:?\d{2})$/i.test(startAt)) bad('Choose a valid date and time');
  if (startMs < Date.now() - 5 * 60 * 1000) bad('Reservations must be in the future');
  if (startMs > Date.now() + 366 * 24 * 60 * 60 * 1000) bad('Reservations can only be made up to one year ahead');
  if (!Number.isInteger(duration) || duration < 30 || duration > 720 || duration % 30) bad('Choose a duration from 30 minutes to 12 hours in 30-minute steps');
  return { name, phone, email: email || null, hostId, startAt: new Date(startMs).toISOString(),
    endAt: new Date(startMs + duration * 60000).toISOString(), notes: notes || null, source };
}
function createReservation(b, source, actor) {
  const v = reservationInput(b, source);
  return db.transaction(() => {
    const host = db.prepare('SELECT id,name,maintenance,reserved FROM hosts WHERE id=?').get(v.hostId);
    if (!host) bad('That PC no longer exists', 404);
    if (host.maintenance) bad('That PC is under maintenance. Choose another PC.', 409);
    if (host.reserved) bad('That PC is marked unavailable. Choose another PC.', 409);
    const conflict = db.prepare("SELECT id FROM reservations WHERE host_id=? AND status='confirmed' AND start_at < ? AND end_at > ? LIMIT 1")
      .get(v.hostId, v.endAt, v.startAt);
    if (conflict) bad('That PC is already booked for part of this time. Choose another PC or time.', 409);
    const live = engine.live.get(v.hostId);
    if (live && live.online && live.sessionId && Date.parse(v.startAt) < Date.now() + 2 * 60 * 60 * 1000)
      bad('That PC is currently in use and cannot be guaranteed for a booking starting within two hours.', 409);
    const id = db.prepare("INSERT INTO reservations(customer_name,phone,email,host_id,start_at,end_at,status,source,notes,created_by,created_at) VALUES(?,?,?,?,?,?,'confirmed',?,?,?,?)")
      .run(v.name, v.phone, v.email, v.hostId, v.startAt, v.endAt, v.source, v.notes, actor || 'website', now()).lastInsertRowid;
    return db.prepare('SELECT r.*,h.name host_name FROM reservations r JOIN hosts h ON h.id=r.host_id WHERE r.id=?').get(id);
  })();
}
function availableReservationHosts(startAt, durationMinutes) {
  const startMs = Date.parse(String(startAt || '')), duration = Number(durationMinutes || 60);
  if (!Number.isFinite(startMs) || !/(Z|[+-]\d{2}:?\d{2})$/i.test(String(startAt || '')) ||
      !Number.isInteger(duration) || duration < 30 || duration > 720 || duration % 30) bad('Choose a valid date, time and duration');
  const endAt = new Date(startMs + duration * 60000).toISOString();
  return db.prepare('SELECT id,name FROM hosts WHERE maintenance=0 AND COALESCE(reserved,0)=0 ORDER BY name').all()
    .filter(h => {
      const conflict = db.prepare("SELECT 1 FROM reservations WHERE host_id=? AND status='confirmed' AND start_at < ? AND end_at > ? LIMIT 1").get(h.id, endAt, new Date(startMs).toISOString());
      if (conflict) return false;
      const live = engine.live.get(h.id);
      return !(live && live.online && live.sessionId && startMs < Date.now() + 2 * 60 * 60 * 1000);
    });
}
const publicBookingHits = new Map();
function publicRateLimit(req, res, next) {
  const key = req.ip || 'unknown', t = Date.now(), old = publicBookingHits.get(key) || [];
  const recent = old.filter(x => t - x < 15 * 60 * 1000);
  if (recent.length >= 8) return res.status(429).json({ error: 'Too many booking attempts. Please try again in 15 minutes.' });
  recent.push(t); publicBookingHits.set(key, recent); next();
}
router.get('/public/website', (_req, res) => {
  const s = allSettings();
  res.json({ content: websiteContent(), currency: s.currency || '₹', cafeName: s.cafe_name || 'Gaming lounge' });
});
router.get('/public/availability', (req, res) => {
  try { res.json({ hosts: availableReservationHosts(req.query.startAt, req.query.durationMinutes) }); }
  catch (e) { res.status(e.code || 400).json({ error: e.message }); }
});
router.post('/public/reservations', publicRateLimit, (req, res) => {
  try {
    const r = createReservation(req.body || {}, 'website', 'website');
    audit('website', 'reservation.create', { id: r.id, host_id: r.host_id, start_at: r.start_at });
    res.status(201).json({ ok: true, reservation: { id: r.id, name: r.customer_name, host: r.host_name, startAt: r.start_at, endAt: r.end_at, status: r.status } });
  } catch (e) { res.status(e.code || 400).json({ error: e.message || 'Could not create reservation' }); }
});

/* ---------- operator reservation desk ---------- */
route('get', '/reservations', () => db.prepare("SELECT r.*,h.name host_name FROM reservations r JOIN hosts h ON h.id=r.host_id ORDER BY CASE WHEN r.status='confirmed' THEN 0 ELSE 1 END, r.start_at DESC LIMIT 1000").all());
route('post', '/reservations', (req) => {
  const r = createReservation(req.body || {}, 'offline', req.op.username);
  audit(req.op.username, 'reservation.create', { id: r.id, host_id: r.host_id, start_at: r.start_at, source: 'offline' });
  return r;
});
route('delete', '/reservations/:id', (req) => {
  const r = db.prepare("SELECT * FROM reservations WHERE id=? AND status='confirmed'").get(+req.params.id);
  if (!r) bad('Active reservation not found', 404);
  db.prepare("UPDATE reservations SET status='cancelled',cancelled_at=?,cancelled_by=? WHERE id=?").run(now(), req.op.username, r.id);
  audit(req.op.username, 'reservation.cancel', { id: r.id, customer: r.customer_name });
  return { ok: true };
});

/* ---------- admin: settings, operators, audit ---------- */
route('get', '/settings', (req) => visibleSettings(req.op));
route('put', '/settings', { admin: true }, (req) => {
  const b = req.body || {};
  if (b.wallpaper !== undefined && !wallpaperOk(b.wallpaper)) bad('Unknown wallpaper');
  if (b.terms_text !== undefined && String(b.terms_text).length > 20000) bad('Terms are too long');
  if (b.website_content !== undefined) {
    let w; try { w = typeof b.website_content === 'string' ? JSON.parse(b.website_content) : b.website_content; } catch (_) { bad('Website content must be valid JSON'); }
    if (!w || typeof w !== 'object' || Array.isArray(w)) bad('Website content is invalid');
    const fields = ['name','tagline','address','phone','email','hours','hourlyPrice','dayPrice','squadPrice'];
    for (const k of fields) { w[k] = String(w[k] ?? '').trim(); if (w[k].length > (k === 'tagline' || k === 'address' ? 1000 : 160)) bad('Website field is too long: ' + k); }
    if (!w.name || w.name.length > 60) bad('Website name must be 1–60 characters');
    if (w.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(w.email)) bad('Website email is invalid');
    for (const k of ['offers','events']) { if (!Array.isArray(w[k]) || w[k].length > 20) bad('Website ' + k + ' must contain up to 20 entries'); w[k] = w[k].map(x => ({ title:String(x.title||'').trim().slice(0,100), detail:String(x.detail||'').trim().slice(0,300), meta:String(x.meta||'').trim().slice(0,100), type:String(x.type||'').trim().slice(0,40) })).filter(x => x.title); }
    b.website_content = JSON.stringify(w);
  }
  if (b.cafe_name !== undefined) { b.cafe_name = String(b.cafe_name).trim(); if (!b.cafe_name || b.cafe_name.length > 60 || /[\r\n\0]/.test(b.cafe_name)) bad('Cafe name must be 1–60 characters'); }
  if (b.order_theme !== undefined && !['premium-dark', 'fresh-bright'].includes(String(b.order_theme))) bad('Choose Premium dark or Fresh and bright');
  for (const [k, v] of Object.entries(b)) if (k in allSettings() && k !== 'repl_key' && k !== 'staff_pc_pass') setSetting(k, v);
  const keys = Object.keys(b);
  audit(req.op.username, 'settings.update', keys.some((k) => k === 'terms_text') ? { ...b, terms_text: '(changed)' } : b);
  if (keys.includes('wallpaper')) engine.refreshWallpapers();
  if (keys.some((k) => k.startsWith('terms_'))) engine.refreshTerms();
  if (keys.includes('upi_id')) for (const [id, host] of engine.live) if (host.online) engine.emitHost(id, 'payment:settings', { upiId: getSetting('upi_id') || '' });
  if (keys.includes('cafe_name') || keys.includes('order_theme')) for (const [id, host] of engine.live) if (host.online) engine.emitHost(id, 'shop:settings', { cafeName: getSetting('cafe_name') || 'Cafe counter', orderTheme: getSetting('order_theme') || 'premium-dark' });
  engine.changed(); return visibleSettings(req.op);
});
route('get', '/operators', { admin: true }, () => db.prepare('SELECT id,username,role,disabled,created FROM operators ORDER BY id').all());
route('post', '/operators', { admin: true }, (req) => {
  const b = req.body; if (!b.username || !b.password || b.password.length < 4) bad('Username and a password of 4+ characters are required');
  const id = db.prepare('INSERT INTO operators(username,pass,role,created) VALUES(?,?,?,?)').run(b.username, hash(b.password), b.role === 'admin' ? 'admin' : 'staff', now()).lastInsertRowid;
  audit(req.op.username, 'operator.create', { id, username: b.username }); return { id };
});
route('put', '/operators/:id', { admin: true }, (req) => {
  const o = db.prepare('SELECT * FROM operators WHERE id=?').get(req.params.id); if (!o) bad('Not found', 404);
  if (o.id === req.op.id && (req.body.disabled || req.body.role === 'staff')) bad('You cannot demote or disable yourself');
  db.prepare('UPDATE operators SET role=?, disabled=?, pass=? WHERE id=?').run(req.body.role || o.role, req.body.disabled === undefined ? o.disabled : (req.body.disabled ? 1 : 0), req.body.password ? hash(req.body.password) : o.pass, o.id);
  audit(req.op.username, 'operator.update', { id: o.id }); return { ok: true };
});
route('get', '/audit', { admin: true }, (req) => db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(Math.min(+req.query.limit || 200, 1000)));

module.exports = { router, operatorFromToken, magicPacket };
