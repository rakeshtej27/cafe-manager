// Runtime: connected hosts, live sessions, per-tick billing, remote commands.
const EventEmitter = require('events');
const crypto = require('crypto');
const { db, verify, now, getSetting, allSettings, audit } = require('./db');

const netx = require('./net');

const WALLPAPER_PRESETS = ['slate', 'midnight', 'graphite', 'dusk', 'forest', 'paper', 'aurora', 'sunset'];

const TICK_MS = +process.env.TICK_MS || 1000;
const r6 = (n) => Math.round(n * 1e6) / 1e6;
const r2 = (n) => Math.round(n * 100) / 100;

class Engine extends EventEmitter {
  constructor() {
    super();
    this.live = new Map();      // hostId -> {socket, online, sessionId, graceTimer, info}
    this.orders = new Map();    // pending client orders
    this.inventory = new Map(); // hostId -> {ts, items} programs found on that PC (for the 'add from PC' picker)
    this.orderSeq = 1;
    // sessions left open by a crash are closed on boot
    db.prepare("UPDATE sessions SET ended=?, end_reason='server restart' WHERE ended IS NULL").run(now());
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref && this.timer.unref();
  }

  changed() {
    if (this._pending) return;
    this._pending = setTimeout(() => { this._pending = null; this.emit('change'); }, 100);
  }

  /* ---------- programs shown on a customer's desktop ---------- */
  // Rules: an app may be limited to one user group and/or one computer group; staff sessions see everything enabled.
  appsFor(hostId, userId) {
    const host = db.prepare('SELECT host_group_id g FROM hosts WHERE id=?').get(hostId);
    const user = userId ? db.prepare('SELECT group_id g FROM users WHERE id=?').get(userId) : null;
    return db.prepare('SELECT id,name,exe,args,category,user_group_id,host_group_id FROM apps WHERE enabled=1 ORDER BY name').all()
      .filter((a) => (!userId || a.user_group_id == null || (user && a.user_group_id === user.g)) && (a.host_group_id == null || (host && a.host_group_id === host.g)))
      .map(({ user_group_id, host_group_id, ...rest }) => rest);
  }
  refreshApps() {
    for (const [hostId, e] of this.live) {
      if (!e.online || !e.sessionId) continue;
      const s = this.sessionRow(e.sessionId);
      this.emitHost(hostId, 'apps', this.appsFor(hostId, s && s.user_id));
    }
  }
  requestScan(hostId) {
    const e = this.live.get(hostId);
    if (!e || !e.online) return { error: 'That computer is offline' };
    this.inventory.delete(hostId);
    this.emitHost(hostId, 'cmd', { type: 'scan-apps' });
    return { ok: true };
  }
  setInventory(hostId, items) {
    // data from a PC is untrusted: keep only short plain strings, cap the list
    const clean = [];
    for (const i of Array.isArray(items) ? items.slice(0, 500) : []) {
      if (!i || typeof i.name !== 'string' || typeof i.exe !== 'string') continue;
      const name = i.name.trim().slice(0, 80), exe = i.exe.trim().slice(0, 400), args = typeof i.args === 'string' ? i.args.slice(0, 200) : '';
      if (name && exe && !/[\r\n\0]/.test(exe + name + args)) clean.push({ name, exe, args });
    }
    this.inventory.set(hostId, { ts: now(), items: clean });
  }

  /* ---------- things every customer PC shows: wallpaper, terms, products ---------- */
  wallpaperFor(hostId) {
    const h = db.prepare('SELECT wallpaper w FROM hosts WHERE id=?').get(hostId);
    const key = (h && h.w) || getSetting('wallpaper') || 'slate';
    const m = /^custom:(\d+)$/.exec(key);
    if (m) {
      const w = db.prepare('SELECT id,data FROM wallpapers WHERE id=?').get(+m[1]);
      if (w) return { key: 'custom', id: w.id, data: w.data };
    }
    return { key: WALLPAPER_PRESETS.includes(key) ? key : 'slate' };
  }
  refreshWallpapers() { for (const [id, e] of this.live) if (e.online) this.emitHost(id, 'wallpaper', this.wallpaperFor(id)); }
  termsInfo() {
    const s = allSettings();
    return { enabled: s.terms_enabled === '1', title: s.terms_title, text: s.terms_text, version: crypto.createHash('sha1').update(String(s.terms_text)).digest('hex').slice(0, 8) };
  }
  refreshTerms() { const t = this.termsInfo(); for (const [id, e] of this.live) if (e.online) this.emitHost(id, 'terms', t); }
  productsForClient() { return db.prepare('SELECT id,name,price,stock,track_stock,image FROM products WHERE enabled=1 ORDER BY name').all(); }
  refreshProducts() {
    if (this._prodTimer) return;
    this._prodTimer = setTimeout(() => { this._prodTimer = null; const p = this.productsForClient(); for (const [id, e] of this.live) if (e.online) this.emitHost(id, 'products', p); }, 400);
  }

  /* ---------- ask a PC to do something and wait for its answer (screenshots, diagnostics, remote input) ---------- */
  rpc(hostId, payload, ms = 8000) {
    const e = this.live.get(hostId);
    if (!e || !e.online || !e.socket) return Promise.reject(Object.assign(new Error('That computer is offline'), { code: 409, rpc: true }));
    return new Promise((resolve, reject) => {
      e.socket.timeout(ms).emit('rpc', payload, (err, res) => {
        if (err) return reject(Object.assign(new Error('That computer did not answer. Its client may need updating (v1.5 or newer).'), { code: 504, rpc: true }));
        if (res && res.error) return reject(Object.assign(new Error(String(res.error).slice(0, 300)), { code: 400, rpc: true }));
        resolve(res || {});
      });
    });
  }

  /* ---------- helpers ---------- */
  hostRow(id) { return db.prepare('SELECT h.*, g.name group_name, g.rate_per_hour rate FROM hosts h LEFT JOIN host_groups g ON g.id=h.host_group_id WHERE h.id=?').get(id); }
  userRow(id) { return db.prepare('SELECT u.*, g.name group_name, g.discount_pct, g.allow_negative FROM users u LEFT JOIN user_groups g ON g.id=u.group_id WHERE u.id=?').get(id); }
  sessionRow(id) { return db.prepare('SELECT * FROM sessions WHERE id=?').get(id); }
  activeSessionForUser(userId) { return db.prepare('SELECT * FROM sessions WHERE user_id=? AND ended IS NULL').get(userId); }
  currentShift(operatorId) { return db.prepare('SELECT * FROM shifts WHERE operator_id=? AND closed IS NULL').get(operatorId); }

  adjust(userId, { amount = 0, seconds = 0, type, method, note, operatorId, ref }) {
    const u = this.userRow(userId);
    db.prepare('UPDATE users SET balance=?, seconds=? WHERE id=?').run(r6(u.balance + amount), Math.max(0, u.seconds + seconds), userId);
    const shift = operatorId ? this.currentShift(operatorId) : null;
    db.prepare('INSERT INTO transactions(ts,user_id,type,amount,seconds,method,note,operator_id,shift_id,ref_id) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(now(), userId, type, r2(amount), seconds, method || null, note || null, operatorId || null, shift ? shift.id : null, ref || null);
    this.pushUser(userId);
    this.changed();
  }

  /* ---------- host connection ---------- */
  connectHost(socket, info) {
    const name = String(info.name || '').trim();
    if (!name) return { error: 'Host name required' };
    const crypto = require('crypto');
    const key = getSetting('enroll_key');
    const same = (a, b) => { a = Buffer.from(String(a || '')); b = Buffer.from(String(b || '')); return a.length === b.length && crypto.timingSafeEqual(a, b); };
    let h = db.prepare('SELECT * FROM hosts WHERE name=?').get(name);
    let issued = null;
    if (h && h.token) {
      // enrolled PC: must present its own secret
      if (!same(info.token, h.token)) { audit('system', 'host.reject', { name, ip: info.ip }); return { error: 'This PC is not authorised. Ask staff to re-enroll it.' }; }
    } else {
      // new PC (or one added by hand, still without a secret): needs the enrollment key
      if (key && !same(info.enrollKey, key)) { audit('system', 'host.reject', { name, ip: info.ip, why: 'bad enroll key' }); return { error: 'Enrollment key required. Ask staff.' }; }
      if (!h && getSetting('host_autoregister') !== '1') return { error: 'Unknown host. Ask staff to register this PC.' };
      if (!h) {
        const g = db.prepare('SELECT id FROM host_groups ORDER BY id LIMIT 1').get();
        const id = db.prepare('INSERT INTO hosts(name,host_group_id,mac,ip,last_seen) VALUES(?,?,?,?,?)').run(name, g && g.id, info.mac || null, info.ip || null, now()).lastInsertRowid;
        h = db.prepare('SELECT * FROM hosts WHERE id=?').get(id);
        audit('system', 'host.register', { name });
      }
      issued = crypto.randomBytes(24).toString('hex');
      db.prepare('UPDATE hosts SET token=? WHERE id=?').run(issued, h.id);
    }
    // Which network card talks to the server? Its address, mask and MAC give the PC's subnet (VLAN) and the right MAC for Wake-on-LAN.
    const nic = netx.pickNet(info.nets, info.ip);
    const mac = (nic && nic.mac) || (netx.macOk(info.mac) ? String(info.mac).toLowerCase() : null);
    db.prepare('UPDATE hosts SET last_seen=?, ip=COALESCE(?,ip), mac=COALESCE(?,mac), subnet=COALESCE(?,subnet), local_ip=COALESCE(?,local_ip) WHERE id=?')
      .run(now(), info.ip || null, mac, nic ? netx.subnetOf(nic.ip, nic.mask) : null, nic ? nic.ip : null, h.id);
    const prev = this.live.get(h.id);
    if (prev && prev.socket && prev.socket !== socket) { try { prev.socket.disconnect(true); } catch (e) {} }
    const entry = prev || { sessionId: null };
    // Admin mode survives a dropped connection only for the same running client (it presents the token it was given).
    if (entry.admin && !same(info.adminToken, entry.admin.token)) { audit(entry.admin.user, 'client.admin.exit', { host: name, why: 'client restarted' }); entry.admin = null; }
    if (entry.graceTimer) { clearTimeout(entry.graceTimer); entry.graceTimer = null; }
    entry.socket = socket; entry.online = true; entry.info = info;
    this.live.set(h.id, entry);
    socket.data.hostId = h.id;
    this.changed();
    return { host: this.hostRow(h.id), token: issued, session: entry.sessionId ? this.sessionPayload(entry.sessionId) : null };
  }

  disconnectHost(socket) {
    const id = socket.data.hostId; const e = id && this.live.get(id);
    if (!e || e.socket !== socket) return;
    e.online = false; e.socket = null;
    if (e.sessionId) {
      const grace = +getSetting('grace_seconds') * 1000;
      e.graceTimer = setTimeout(() => this.endSession(e.sessionId, 'host disconnected'), grace);
    }
    this.changed();
  }

  reserveHost(hostId, on, note) {
    const h = this.hostRow(hostId); if (!h) return { error: 'Host not found' };
    const e = this.live.get(hostId);
    if (on && e && e.sessionId) return { error: 'This computer is in use; reserve it after the session ends' };
    note = String(note || '').trim().slice(0, 60);
    db.prepare('UPDATE hosts SET reserved=?, reserved_note=? WHERE id=?').run(on ? 1 : 0, on ? note : null, hostId);
    this.emitHost(hostId, 'reserved', on ? { note } : null);
    this.changed(); return { ok: true };
  }
  emitHost(hostId, ev, data) { const e = this.live.get(hostId); if (e && e.socket) e.socket.emit(ev, data); }

  /* ---------- sessions ---------- */
  rateFor(host, user) {
    const base = host.rate || 0;
    return r6(base * (1 - ((user && user.discount_pct) || 0) / 100));
  }

  sessionPayload(sessionId) {
    const s = this.sessionRow(sessionId); if (!s) return null;
    const u = s.user_id ? this.userRow(s.user_id) : null;
    return {
      id: s.id, userId: s.user_id, username: u ? u.username : null, name: u ? (u.name || u.username) : 'Staff',
      free: !s.user_id, started: s.started, elapsed: s.seconds_used, cost: r2(s.cost), rate: s.rate,
      balance: u ? r2(u.balance) : null, seconds: u ? u.seconds : null
    };
  }

  startSession(hostId, userId, { free = false } = {}) {
    const e = this.live.get(hostId);
    if (!e || !e.online) return { error: 'Host is offline' };
    if (e.sessionId) return { error: 'Host already has an active session' };
    if (e.admin) return { error: 'This PC is in admin mode (' + e.admin.user + ' is working on it)' };
    const host = this.hostRow(hostId);
    if (host.maintenance) return { error: 'Host is in maintenance mode' };
    if (host.reserved && !free) return { error: 'This computer is reserved' + (host.reserved_note ? ' (' + host.reserved_note + ')' : '') };
    let user = null, rate = 0;
    if (!free) {
      user = this.userRow(userId);
      if (!user) return { error: 'User not found' };
      if (user.disabled) return { error: 'Account is disabled' };
      if (this.activeSessionForUser(userId)) return { error: 'User is already logged in on another PC' };
      rate = this.rateFor(host, user);
      const need = +getSetting('min_session_balance');
      if (user.seconds <= 0 && user.balance < need && !user.allow_negative) return { error: 'Insufficient balance or time' };
    }
    const t = now();
    const sid = db.prepare('INSERT INTO sessions(user_id,host_id,started,last_tick,rate) VALUES(?,?,?,?,?)').run(free ? null : userId, hostId, t, t, rate).lastInsertRowid;
    e.sessionId = sid;
    if (user) db.prepare('UPDATE users SET last_login=? WHERE id=?').run(t, user.id);
    const payload = this.sessionPayload(sid);
    this.emitHost(hostId, 'session:start', payload);
    this.emitHost(hostId, 'apps', this.appsFor(hostId, free ? null : userId));
    this.changed();
    return { ok: true, session: payload };
  }

  endSession(sessionId, reason = 'logout') {
    const s = this.sessionRow(sessionId);
    if (!s || s.ended) return false;
    this.billSession(s);                                   // final partial tick
    const fresh = this.sessionRow(sessionId);
    const host = this.hostRow(s.host_id);
    // minimum charge per session (host group setting)
    const g = host && db.prepare('SELECT min_charge_seconds m FROM host_groups WHERE id=?').get(host.host_group_id);
    if (s.user_id && g && g.m > fresh.seconds_used && fresh.time_bank_used === 0 && fresh.rate > 0) {
      const extra = fresh.rate * (g.m - fresh.seconds_used) / 3600;
      const u = this.userRow(s.user_id);
      const take = u.allow_negative ? extra : Math.min(extra, Math.max(0, u.balance));
      db.prepare('UPDATE users SET balance=? WHERE id=?').run(r6(u.balance - take), s.user_id);
      db.prepare('UPDATE sessions SET cost=cost+? WHERE id=?').run(r6(take), sessionId);
    }
    db.prepare('UPDATE sessions SET ended=?, end_reason=? WHERE id=?').run(now(), reason, sessionId);
    const done = this.sessionRow(sessionId);
    if (s.user_id) {
      db.prepare('INSERT INTO transactions(ts,user_id,type,amount,seconds,note,ref_id) VALUES(?,?,?,?,?,?,?)')
        .run(now(), s.user_id, 'session', -r2(done.cost), -done.time_bank_used, `${host ? host.name : (s.console_id && (db.prepare('SELECT name FROM consoles WHERE id=?').get(s.console_id) || {}).name) || 'host'} · ${reason}`, sessionId);
    }
    for (const [oid, o] of this.orders) if (o.hostId === s.host_id) this.orders.delete(oid);
    const e = this.live.get(s.host_id);
    if (e) { e.sessionId = null; if (e.graceTimer) { clearTimeout(e.graceTimer); e.graceTimer = null; } }
    this.emitHost(s.host_id, 'session:end', { reason, cost: r2(done.cost), seconds: done.seconds_used });
    if (s.console_id && reason === 'out of funds') this.emit('console:session-expired', { consoleId: s.console_id, sessionId: s.id });
    if (s.user_id) this.pushUser(s.user_id);
    this.changed();
    return true;
  }

  // Bill elapsed time since last tick. Returns false if the user ran out of funds.
  billSession(s) {
    const t = now();
    const dt = Math.max(0, t - s.last_tick);
    if (!s.user_id) { db.prepare('UPDATE sessions SET last_tick=?, seconds_used=seconds_used+? WHERE id=?').run(t, dt, s.id); return true; }
    if (!dt) return true;
    const u = this.userRow(s.user_id);
    const bank = Math.min(u.seconds, dt);
    const paid = dt - bank;
    let cost = s.rate * paid / 3600;
    let ok = true;
    if (!u.allow_negative && u.balance - cost < 0) { cost = Math.max(0, u.balance); ok = false; }
    db.prepare('UPDATE users SET seconds=?, balance=? WHERE id=?').run(u.seconds - bank, r6(u.balance - cost), u.id);
    db.prepare('UPDATE sessions SET last_tick=?, seconds_used=seconds_used+?, time_bank_used=time_bank_used+?, cost=cost+? WHERE id=?').run(t, dt, bank, r6(cost), s.id);
    return ok;
  }

  tick() {
    for (const [oid, o] of this.orders) if (!o.paid && now() - o.ts > 900) { this.orders.delete(oid); this.changed(); }
    const open = db.prepare('SELECT * FROM sessions WHERE ended IS NULL').all();
    for (const s of open) {
      try {
        const ok = this.billSession(s);
        if (!ok) { this.endSession(s.id, 'out of funds'); continue; }
        const p = this.sessionPayload(s.id);
        this.emitHost(s.host_id, 'session:tick', p);
        this.emit('tick', { hostId: s.host_id, session: p });
        const u = s.user_id && this.userRow(s.user_id);
        if (u && u.seconds <= 0 && s.rate > 0) {
          const left = Math.floor(u.balance / s.rate * 3600);
          this.warned = this.warned || new Set();
          if (left <= 300 && left > 0 && !this.warned.has(s.id) && this.warned.add(s.id)) this.emitHost(s.host_id, 'warn', { text: `Low balance: about ${Math.ceil(left / 60)} min left` });
        }
      } catch (err) { console.error('tick error', err); }
    }
    if (open.length) this.changed();
  }

  /* ---------- client login (from lock screen) ---------- */
  clientLogin(hostId, username, password, accepted) {
    this.guess = this.guess || new Map();
    const key = String(username || '').trim().toLowerCase();
    const g = this.guess.get(key) || { n: 0, until: 0 };
    if (g.until > Date.now()) return { error: `Too many attempts. Try again in ${Math.ceil((g.until - Date.now()) / 1000)}s` };
    const le = this.live.get(hostId);
    if (le && le.admin) return { error: 'This PC is being serviced by staff. Please wait.' };
    const t = this.termsInfo();
    if (t.enabled && accepted !== true) return { error: 'Please accept the terms and conditions to continue.', terms: true };
    const r = this._clientLogin(hostId, username, password);
    if (!r.error && t.enabled && r.session) db.prepare('INSERT INTO terms_log(ts,user_id,host_id,version) VALUES(?,?,?,?)').run(now(), r.session.userId, hostId, t.version);
    if (r.error === 'Wrong username or password') { g.n++; if (g.n >= 5) { g.until = Date.now() + 30000; g.n = 0; } this.guess.set(key, g); }
    else if (!r.error) this.guess.delete(key);
    return r;
  }
  _clientLogin(hostId, username, password) {
    const u = db.prepare('SELECT id,pass,disabled FROM users WHERE username=?').get(String(username || '').trim());
    if (!u || !verify(password, u.pass)) { audit('client', 'login.fail', { hostId, username }); return { error: 'Wrong username or password' }; }
    return this.startSession(hostId, u.id);
  }

  /* ---------- commands from manager ---------- */
  command(hostId, type, payload = {}) {
    const e = this.live.get(hostId);
    if (!e || !e.online) return { error: 'Host is offline' };
    const ended = ['lock', 'logout', 'shutdown', 'restart'].includes(type);
    if (ended && e.sessionId) this.endSession(e.sessionId, type === 'lock' || type === 'logout' ? 'ended by staff' : type);
    this.emitHost(hostId, 'cmd', { type, ...payload });
    return { ok: true };
  }

  transfer(fromHostId, toHostId) {
    const from = this.live.get(fromHostId), to = this.live.get(toHostId);
    if (!from || !from.sessionId) return { error: 'No session on the source host' };
    if (!to || !to.online) return { error: 'Target host is offline' };
    if (to.sessionId) return { error: 'Target host is busy' };
    const dest = this.hostRow(toHostId); if (dest.maintenance) return { error: 'Target host is in maintenance' };
    const s = this.sessionRow(from.sessionId);
    this.billSession(s);
    const u = s.user_id && this.userRow(s.user_id);
    // close the old segment, open a new one on the target host with the destination rate
    this.endSession(s.id, 'transferred');
    const r = u ? this.startSession(toHostId, u.id) : this.startSession(toHostId, null, { free: true });
    return r;
  }

  pushUser(userId) {
    const s = this.activeSessionForUser(userId);
    if (s) this.emitHost(s.host_id, 'session:tick', this.sessionPayload(s.id));
  }

  /* ---------- client orders ---------- */
  createOrder(hostId, items, paymentMethod) {
    if (paymentMethod === 'upi' && !String(getSetting('upi_id') || '').trim()) return { error: 'UPI payments are not configured. Ask staff.' };
    const lines = [];
    for (const it of items || []) {
      const p = db.prepare('SELECT * FROM products WHERE id=? AND enabled=1').get(it.productId);
      const qty = Math.max(1, Math.min(20, +it.qty || 1));
      if (p) lines.push({ productId: p.id, name: p.name, qty, price: p.price });
    }
    if (!lines.length) return { error: 'Empty order' };
    const e = this.live.get(hostId); const s = e && e.sessionId && this.sessionRow(e.sessionId);
    const id = this.orderSeq++;
    const o = { id, kind: 'food', hostId, userId: s ? s.user_id : null, userName: s && s.user_id ? ((this.userRow(s.user_id) || {}).name || (this.userRow(s.user_id) || {}).username) : null, paymentMethod: paymentMethod === 'upi' ? 'upi' : null, lines, total: r2(lines.reduce((a, l) => a + l.price * l.qty, 0)), ts: now() };
    this.orders.set(id, o);
    this.emit('order', o);
    this.changed();
    return { ok: true, order: o };
  }

  createTopup(hostId, amount) {
    const value = Number(amount);
    if (!Number.isFinite(value) || value < 1 || value > 50000) return { error: 'Enter an amount between ₹1 and ₹50,000' };
    if (!String(getSetting('upi_id') || '').trim()) return { error: 'UPI payments are not configured. Ask staff.' };
    const e = this.live.get(hostId);
    const s = e && e.sessionId && this.sessionRow(e.sessionId);
    if (!s || !s.user_id) return { error: 'Sign in to a customer account before adding money' };
    const u = this.userRow(s.user_id);
    if (!u || u.disabled) return { error: 'Customer account is unavailable' };
    const id = this.orderSeq++;
    const amountRounded = r2(value);
    const o = { id, kind: 'topup', hostId, userId: u.id, userName: u.name || u.username, amount: amountRounded, total: amountRounded, ts: now() };
    this.orders.set(id, o);
    this.emit('order', o);
    this.changed();
    return { ok: true, order: o };
  }

  /* ---------- admin mode on the PC itself ---------- */
  // Staff sign in on the PC's lock screen with their cafe operator account (admin role). Checked here, never on the PC.
  adminEnter(hostId, username, password, ip) {
    const e = this.live.get(hostId);
    if (!e || !e.online) return { error: 'Not connected' };
    if (e.sessionId) return { error: 'A customer is logged in on this PC' };
    this.adminGuess = this.adminGuess || new Map();
    const gk = hostId + '|' + ip, g = this.adminGuess.get(gk) || { n: 0, until: 0 };
    if (g.until > Date.now()) return { error: `Too many attempts. Try again in ${Math.ceil((g.until - Date.now()) / 1000)}s` };
    const op = db.prepare('SELECT * FROM operators WHERE username=?').get(String(username || '').trim());
    if (!op || op.disabled || !verify(password, op.pass)) {
      g.n++; if (g.n >= 5) { g.until = Date.now() + 60000; g.n = 0; } this.adminGuess.set(gk, g);
      audit(username || '?', 'client.admin.fail', { host: this.hostRow(hostId).name, ip }); return { error: 'Wrong username or password' };
    }
    if (!require('./perms').can(op, 'pc_admin')) { audit(op.username, 'client.admin.denied', { host: this.hostRow(hostId).name }); return { error: 'This account may not open staff mode on a PC. An admin can allow it under Setup > Permissions.' }; }
    this.adminGuess.delete(gk);
    e.admin = { user: op.username, since: now(), token: crypto.randomBytes(16).toString('hex') };
    audit(op.username, 'client.admin.enter', { host: this.hostRow(hostId).name });
    this.changed();
    return { ok: true, operator: op.username, adminToken: e.admin.token };
  }
  adminExit(hostId) {
    const e = this.live.get(hostId);
    if (!e || !e.admin) return { ok: true };
    audit(e.admin.user, 'client.admin.exit', { host: this.hostRow(hostId).name });
    e.admin = null; this.changed();
    return { ok: true };
  }
  adminAudit(hostId, what) { const e = this.live.get(hostId); if (e && e.admin) audit(e.admin.user, 'client.admin.' + String(what.kind || 'action').slice(0, 20), { host: this.hostRow(hostId).name, detail: String(what.detail || '').slice(0, 300) }); }

  /* ---------- Wake-on-LAN across VLANs ---------- */
  // Magic packets are broadcasts, which routers do not forward. So an online PC in the SAME subnet as the sleeping one is asked
  // to send it locally; the server also tries its own broadcasts (works when the server is in that subnet or the router relays).
  async wakeHost(id) {
    const h = db.prepare('SELECT * FROM hosts WHERE id=?').get(id);
    if (!h || !h.mac) return { ok: false, error: 'This PC has no MAC address yet. Start the client on it once.' };
    const via = [];
    if (h.subnet) {
      const peers = db.prepare('SELECT id,name FROM hosts WHERE subnet=? AND id<>?').all(h.subnet, id).filter((p) => { const e = this.live.get(p.id); return e && e.online && e.socket; });
      for (const p of peers.slice(0, 3)) { try { await this.rpc(p.id, { type: 'wol', mac: h.mac }, 5000); via.push(p.name); break; } catch (e) {} }
    }
    const targets = ['255.255.255.255']; const d = h.subnet && netx.broadcastOfSubnet(h.subnet); if (d) targets.push(d);
    const direct = await netx.sendMagic(h.mac, targets);
    return { ok: via.length > 0 || direct, via, direct, subnet: h.subnet || null };
  }

  /* ---------- snapshot for manager ---------- */
  snapshot() {
    const hosts = db.prepare('SELECT h.*, g.name group_name, g.rate_per_hour rate FROM hosts h LEFT JOIN host_groups g ON g.id=h.host_group_id ORDER BY h.name').all();
    return {
      hosts: hosts.map((h) => {
        const e = this.live.get(h.id);
        const online = !!(e && e.online);
        const session = e && e.sessionId ? this.sessionPayload(e.sessionId) : null;
        let status = !online ? 'offline' : e.admin ? 'admin' : h.maintenance ? 'maintenance' : session ? (session.free ? 'staff' : 'in-use') : h.reserved ? 'reserved' : 'free';
        return { id: h.id, name: h.name, wallpaper: h.wallpaper || null, group_id: h.host_group_id, group: h.group_name, rate: h.rate, ip: h.ip, local_ip: h.local_ip || null, subnet: h.subnet || null, mac: h.mac || null, admin: e && e.admin ? e.admin.user : null, maintenance: !!h.maintenance, reserved: !!h.reserved, reserved_note: h.reserved_note || null, status, online, session };
      }),
      orders: [...this.orders.values()],
      ts: now()
    };
  }
}

module.exports = new Engine();
module.exports.WALLPAPER_PRESETS = WALLPAPER_PRESETS;
module.exports.r2 = r2;
