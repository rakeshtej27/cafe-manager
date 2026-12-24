'use strict';

const express = require('express');
const net = require('net');
const { db, now, getSetting, audit } = require('./db');
const { operatorFromToken } = require('./api');

const router = express.Router();

// Console records and billing are additive to the existing PC host/session tables.
db.exec(`
CREATE TABLE IF NOT EXISTS consoles (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL CHECK(platform IN ('PS5','Xbox','Other')),
  location TEXT DEFAULT '',
  bridge_url TEXT DEFAULT '',
  bridge_secret TEXT DEFAULT '',
  rate_per_hour REAL NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS console_sessions (
  id INTEGER PRIMARY KEY,
  console_id INTEGER NOT NULL REFERENCES consoles(id),
  user_id INTEGER REFERENCES users(id),
  started INTEGER NOT NULL,
  last_tick INTEGER NOT NULL,
  ended INTEGER,
  end_reason TEXT,
  rate REAL NOT NULL DEFAULT 0,
  seconds_used INTEGER NOT NULL DEFAULT 0,
  time_bank_used INTEGER NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_console_one_open_session ON console_sessions(console_id) WHERE ended IS NULL;
CREATE INDEX IF NOT EXISTS idx_console_sessions_user ON console_sessions(user_id, ended);
`);

const money = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const round6 = n => Math.round((Number(n) + Number.EPSILON) * 1e6) / 1e6;
const validId = n => Number.isSafeInteger(+n) && +n > 0;
const fail = (res, code, error) => res.status(code).json({ error });

router.use((req, res, next) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const op = operatorFromToken(token);
  if (!op) return fail(res, 401, 'Not signed in');
  req.operator = op;
  next();
});

function staffOnly(req, res) {
  if (req.operator.role === 'admin') return true;
  fail(res, 403, 'Admin only');
  return false;
}
function row(id) { return db.prepare('SELECT * FROM consoles WHERE id=?').get(+id); }
function userRow(id) { return db.prepare('SELECT u.*,g.discount_pct,g.allow_negative FROM users u LEFT JOIN user_groups g ON g.id=u.group_id WHERE u.id=?').get(+id); }
function publicConsole(c) {
  if (!c) return c;
  const { bridge_secret, ...safe } = c;
  return safe;
}
function privateBridgeAddress(value) {
  let u;
  try { u = new URL(value); } catch { return false; }
  if (u.protocol !== 'http:' || u.username || u.password || u.search || u.hash) return false;
  const host = u.hostname;
  if (net.isIP(host) !== 4) return false;
  const p = host.split('.').map(Number);
  return p[0] === 10 || (p[0] === 192 && p[1] === 168) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31);
}
function cleanConsole(body, current = {}) {
  const name = String(body.name ?? current.name ?? '').trim().slice(0, 60);
  const platform = String(body.platform ?? current.platform ?? 'Other');
  const location = String(body.location ?? current.location ?? '').trim().slice(0, 100);
  const bridge_url = String(body.bridge_url ?? current.bridge_url ?? '').trim().replace(/\/$/, '');
  const bridge_secret = String(body.bridge_secret ?? current.bridge_secret ?? '');
  const rate = Number(body.rate_per_hour ?? current.rate_per_hour ?? 0);
  const enabled = body.enabled === undefined ? (current.enabled ?? 1) : (body.enabled ? 1 : 0);
  if (!name) throw new Error('Station name is required');
  if (!['PS5','Xbox','Other'].includes(platform)) throw new Error('Choose PS5, Xbox, or Other');
  if (!Number.isFinite(rate) || rate < 0 || rate > 50000) throw new Error('Rate must be between 0 and 50000');
  if (bridge_url && !privateBridgeAddress(bridge_url)) throw new Error('Bridge URL must be an HTTP address on a private IPv4 LAN (10/8, 172.16/12, or 192.168/16)');
  if (bridge_secret.length > 256) throw new Error('Bridge key is too long');
  if (bridge_url && !bridge_secret) throw new Error('A bridge key is required when a bridge address is set');
  return { name, platform, location, bridge_url, bridge_secret, rate_per_hour: rate, enabled };
}

function billingRow(sessionId) {
  return db.prepare(`SELECT s.*, c.name console_name, u.username, u.name customer_name, u.balance, u.seconds
    FROM console_sessions s JOIN consoles c ON c.id=s.console_id
    LEFT JOIN users u ON u.id=s.user_id WHERE s.id=?`).get(sessionId);
}
function billSession(s, timestamp = now()) {
  if (!s || s.ended || !s.user_id) {
    if (s && !s.ended) db.prepare('UPDATE console_sessions SET last_tick=? WHERE id=?').run(timestamp, s.id);
    return true;
  }
  const u = userRow(s.user_id);
  if (!u || u.disabled) return false;
  const dt = Math.max(0, Math.min(120, Math.floor((timestamp - s.last_tick) / 1000)));
  if (!dt) return true;
  const bank = Math.min(Math.max(0, u.seconds), dt);
  const paid = dt - bank;
  let cost = s.rate * paid / 3600;
  const ok = !!u.allow_negative || u.balance - cost >= 0;
  if (!ok) cost = Math.max(0, u.balance);
  db.prepare('UPDATE users SET seconds=?,balance=? WHERE id=?').run(u.seconds - bank, round6(u.balance - cost), u.id);
  db.prepare('UPDATE console_sessions SET last_tick=?,seconds_used=seconds_used+?,time_bank_used=time_bank_used+?,cost=cost+? WHERE id=?')
    .run(timestamp, dt, bank, round6(cost), s.id);
  return ok;
}
function finishSession(sessionId, reason, operator) {
  let s = billingRow(sessionId);
  if (!s || s.ended) return false;
  billSession(s);
  s = billingRow(sessionId);
  db.prepare('UPDATE console_sessions SET ended=?,end_reason=? WHERE id=?').run(now(), String(reason || 'ended by staff').slice(0, 80), s.id);
  if (s.user_id) {
    db.prepare('INSERT INTO transactions(ts,user_id,type,amount,seconds,note,operator_id,ref_id) VALUES(?,?,?,?,?,?,?,?)')
      .run(now(), s.user_id, 'session', -money(s.cost), -s.time_bank_used, `${s.console_name} · ${reason || 'ended by staff'}`, operator && operator.id || null, s.id);
  }
  audit(operator ? operator.username : 'system', 'console.session.end', { sessionId: s.id, consoleId: s.console_id, reason });
  return true;
}

// Charge console sessions using the same balance and time-bank columns as PC sessions.
const timer = setInterval(() => {
  const open = db.prepare('SELECT id FROM console_sessions WHERE ended IS NULL').all();
  for (const x of open) {
    const s = billingRow(x.id);
    try { if (!billSession(s)) finishSession(s.id, 'out of funds', null); }
    catch (e) { console.error('console session billing error', e); }
  }
}, 1000);
if (timer.unref) timer.unref();

router.get('/', (req, res) => {
  const consoles = db.prepare(`SELECT c.*, s.id session_id,s.user_id,s.started,s.seconds_used,s.cost,s.rate,u.username,u.name customer_name
    FROM consoles c LEFT JOIN console_sessions s ON s.console_id=c.id AND s.ended IS NULL
    LEFT JOIN users u ON u.id=s.user_id ORDER BY c.name`).all();
  res.json(consoles.map(publicConsole));
});

router.post('/', (req, res) => {
  if (!staffOnly(req, res)) return;
  try {
    const c = cleanConsole(req.body || {});
    const id = db.prepare('INSERT INTO consoles(name,platform,location,bridge_url,bridge_secret,rate_per_hour,enabled,created) VALUES(?,?,?,?,?,?,?,?)')
      .run(c.name,c.platform,c.location,c.bridge_url,c.bridge_secret,c.rate_per_hour,c.enabled,now()).lastInsertRowid;
    audit(req.operator.username, 'console.create', { id, name: c.name, platform: c.platform });
    res.status(201).json(publicConsole(row(id)));
  } catch (e) { fail(res, /UNIQUE/.test(e.message) ? 409 : 400, /UNIQUE/.test(e.message) ? 'That station name already exists' : e.message); }
});

router.put('/:id', (req, res) => {
  if (!staffOnly(req, res)) return;
  if (!validId(req.params.id)) return fail(res, 400, 'Invalid station id');
  const current = row(req.params.id);
  if (!current) return fail(res, 404, 'Station not found');
  try {
    const c = cleanConsole(req.body || {}, current);
    db.prepare('UPDATE consoles SET name=?,platform=?,location=?,bridge_url=?,bridge_secret=?,rate_per_hour=?,enabled=? WHERE id=?')
      .run(c.name,c.platform,c.location,c.bridge_url,c.bridge_secret,c.rate_per_hour,c.enabled,current.id);
    audit(req.operator.username, 'console.update', { id: current.id, name: c.name });
    res.json(publicConsole(row(current.id)));
  } catch (e) { fail(res, /UNIQUE/.test(e.message) ? 409 : 400, /UNIQUE/.test(e.message) ? 'That station name already exists' : e.message); }
});

router.delete('/:id', (req, res) => {
  if (!staffOnly(req, res)) return;
  if (!validId(req.params.id)) return fail(res, 400, 'Invalid station id');
  const c = row(req.params.id);
  if (!c) return fail(res, 404, 'Station not found');
  if (db.prepare('SELECT 1 FROM console_sessions WHERE console_id=? AND ended IS NULL').get(c.id)) return fail(res, 409, 'End the active session before removing this station');
  db.prepare('DELETE FROM consoles WHERE id=?').run(c.id);
  audit(req.operator.username, 'console.delete', { id: c.id, name: c.name });
  res.json({ ok: true });
});

router.post('/:id/command', async (req, res) => {
  if (!validId(req.params.id)) return fail(res, 400, 'Invalid station id');
  const c = row(req.params.id);
  if (!c || !c.enabled) return fail(res, 404, 'Station not found or disabled');
  const command = String(req.body && req.body.command || '');
  if (!['power_on','power_off','display_cut','display_restore','home','launch'].includes(command)) return fail(res, 400, 'Unsupported console command');
  if (!c.bridge_url) return fail(res, 409, 'No control bridge is configured for this station');
  try {
    const response = await fetch(`${c.bridge_url}/v1/command`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${c.bridge_secret}` },
      redirect: 'error',
      body: JSON.stringify({ command, ...(command === 'launch' && typeof req.body.titleId === 'string' ? { titleId: req.body.titleId.slice(0, 100) } : {}) }),
      signal: AbortSignal.timeout(3500)
    });
    let result = {}; try { result = await response.json(); } catch {}
    if (!response.ok) return fail(res, 502, result.error || `Bridge returned HTTP ${response.status}`);
    audit(req.operator.username, 'console.command', { id: c.id, platform: c.platform, command });
    res.json({ ok: true, result });
  } catch (e) { fail(res, 502, `Control bridge unavailable: ${e.name === 'TimeoutError' ? 'request timed out' : 'connection failed'}`); }
});

router.post('/:id/sessions', (req, res) => {
  if (!validId(req.params.id)) return fail(res, 400, 'Invalid station id');
  const c = row(req.params.id);
  if (!c || !c.enabled) return fail(res, 404, 'Station not found or disabled');
  if (db.prepare('SELECT 1 FROM console_sessions WHERE console_id=? AND ended IS NULL').get(c.id)) return fail(res, 409, 'This station already has an active session');
  const free = req.body && req.body.free === true;
  const u = free ? null : userRow(req.body && req.body.userId);
  if (!free && (!u || u.disabled)) return fail(res, 400, 'Choose an active customer account');
  if (u && (db.prepare('SELECT 1 FROM sessions WHERE user_id=? AND ended IS NULL').get(u.id) || db.prepare('SELECT 1 FROM console_sessions WHERE user_id=? AND ended IS NULL').get(u.id))) return fail(res, 409, 'This customer already has an active session');
  const rate = u ? c.rate_per_hour * (1 - (u.discount_pct || 0) / 100) : 0;
  const minimum = +(getSetting('min_session_balance') || 0);
  if (u && u.seconds <= 0 && u.balance < minimum && !u.allow_negative) return fail(res, 409, 'Customer has insufficient balance or time');
  const t = now();
  const id = db.prepare('INSERT INTO console_sessions(console_id,user_id,started,last_tick,rate) VALUES(?,?,?,?,?)').run(c.id,u && u.id || null,t,t,rate).lastInsertRowid;
  if (u) db.prepare('UPDATE users SET last_login=? WHERE id=?').run(t,u.id);
  audit(req.operator.username, 'console.session.start', { sessionId: id, consoleId: c.id, userId: u && u.id || null });
  res.status(201).json({ ok: true, session: billingRow(id) });
});

router.post('/:id/sessions/end', (req, res) => {
  if (!validId(req.params.id)) return fail(res, 400, 'Invalid station id');
  const s = db.prepare('SELECT id FROM console_sessions WHERE console_id=? AND ended IS NULL').get(+req.params.id);
  if (!s) return fail(res, 404, 'No active session');
  finishSession(s.id, String(req.body && req.body.reason || 'ended by staff').slice(0,80), req.operator);
  res.json({ ok: true, session: billingRow(s.id) });
});

module.exports = { router };

