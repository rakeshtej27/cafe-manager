'use strict';

const express = require('express');
const net = require('net');
const { db, now, getSetting, audit } = require('./db');
const { operatorFromToken } = require('./api');
const engine = require('./engine');
const router = express.Router();

db.exec(`CREATE TABLE IF NOT EXISTS consoles (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL CHECK(platform IN ('PS5','Xbox','Other')),
  location TEXT DEFAULT '',
  bridge_url TEXT DEFAULT '',
  bridge_secret TEXT DEFAULT '',
  rate_per_hour REAL NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created INTEGER NOT NULL
)`);
// Console time uses the app's canonical session ledger. This keeps balance deductions,
// time banks, customer history, restart settlement, and daily reports consistent.
try { db.exec('ALTER TABLE sessions ADD COLUMN console_id INTEGER REFERENCES consoles(id)'); } catch (e) {}
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_one_console ON sessions(console_id) WHERE console_id IS NOT NULL AND ended IS NULL;
CREATE INDEX IF NOT EXISTS idx_sessions_console_history ON sessions(console_id, started)`);

const fail = (res, code, error) => res.status(code).json({ error });
const validId = n => Number.isSafeInteger(+n) && +n > 0;
router.use((req, res, next) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const op = operatorFromToken(token);
  if (!op) return fail(res, 401, 'Not signed in');
  req.operator = op;
  next();
});
function admin(req, res) {
  if (req.operator.role === 'admin') return true;
  fail(res, 403, 'Admin only');
  return false;
}
function row(id) { return db.prepare('SELECT * FROM consoles WHERE id=?').get(+id); }
function safe(c) { if (!c) return c; const { bridge_secret, ...out } = c; return out; }
function privateBridgeAddress(value) {
  let u; try { u = new URL(value); } catch { return false; }
  if (u.protocol !== 'http:' || u.username || u.password || u.search || u.hash || net.isIP(u.hostname) !== 4) return false;
  const p = u.hostname.split('.').map(Number);
  return p[0] === 10 || (p[0] === 192 && p[1] === 168) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31);
}
function clean(b, current = {}) {
  const c = {
    name: String(b.name ?? current.name ?? '').trim().slice(0, 60),
    platform: String(b.platform ?? current.platform ?? 'Other'),
    location: String(b.location ?? current.location ?? '').trim().slice(0, 100),
    bridge_url: String(b.bridge_url ?? current.bridge_url ?? '').trim().replace(/\/$/, ''),
    bridge_secret: String(b.bridge_secret ?? current.bridge_secret ?? ''),
    rate_per_hour: Number(b.rate_per_hour ?? current.rate_per_hour ?? 0),
    enabled: b.enabled === undefined ? (current.enabled ?? 1) : (b.enabled ? 1 : 0)
  };
  if (!c.name) throw Error('Station name is required');
  if (!['PS5','Xbox','Other'].includes(c.platform)) throw Error('Choose PS5, Xbox, or Other');
  if (!Number.isFinite(c.rate_per_hour) || c.rate_per_hour < 0 || c.rate_per_hour > 50000) throw Error('Rate must be between 0 and 50000');
  if (c.bridge_url && !privateBridgeAddress(c.bridge_url)) throw Error('Bridge URL must use a private IPv4 LAN address');
  if (c.bridge_url && !c.bridge_secret) throw Error('A bridge key is required when a bridge address is set');
  if (c.bridge_secret.length > 256) throw Error('Bridge key is too long');
  return c;
}
function joinedSession(id) {
  return db.prepare(`SELECT s.*, c.name console_name, c.platform, u.username, u.name customer_name, u.balance, u.seconds
    FROM sessions s JOIN consoles c ON c.id=s.console_id LEFT JOIN users u ON u.id=s.user_id WHERE s.id=?`).get(id);
}

engine.on('console:session-expired', async ({ consoleId, sessionId }) => {
  const c = row(consoleId);
  if (!c || !c.bridge_url) return;
  try {
    const r = await fetch(`${c.bridge_url}/v1/command`, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', authorization: `Bearer ${c.bridge_secret}` }, body: JSON.stringify({ command: 'display_cut' }), signal: AbortSignal.timeout(3500) });
    if (r.ok) audit('system', 'console.expired.display_cut', { consoleId, sessionId });
    else console.error('Console expiry display cut was rejected', consoleId, r.status);
  } catch (e) { console.error('Console expiry display cut failed', consoleId, e.message); }
});

router.get('/', (req, res) => {
  const list = db.prepare(`SELECT c.*, s.id session_id,s.user_id,s.started,s.seconds_used,s.cost,s.rate,u.username,u.name customer_name
    FROM consoles c LEFT JOIN sessions s ON s.console_id=c.id AND s.ended IS NULL
    LEFT JOIN users u ON u.id=s.user_id ORDER BY c.name`).all();
  res.json(list.map(safe));
});
router.post('/', (req, res) => {
  if (!admin(req, res)) return;
  try {
    const c = clean(req.body || {});
    const id = db.prepare('INSERT INTO consoles(name,platform,location,bridge_url,bridge_secret,rate_per_hour,enabled,created) VALUES(?,?,?,?,?,?,?,?)')
      .run(c.name,c.platform,c.location,c.bridge_url,c.bridge_secret,c.rate_per_hour,c.enabled,now()).lastInsertRowid;
    audit(req.operator.username, 'console.create', { id, name: c.name, platform: c.platform });
    res.status(201).json(safe(row(id)));
  } catch (e) { fail(res, /UNIQUE/.test(e.message) ? 409 : 400, /UNIQUE/.test(e.message) ? 'That station name already exists' : e.message); }
});
router.put('/:id', (req, res) => {
  if (!admin(req, res)) return;
  if (!validId(req.params.id)) return fail(res, 400, 'Invalid station id');
  const old = row(req.params.id); if (!old) return fail(res, 404, 'Station not found');
  try {
    const c = clean(req.body || {}, old);
    db.prepare('UPDATE consoles SET name=?,platform=?,location=?,bridge_url=?,bridge_secret=?,rate_per_hour=?,enabled=? WHERE id=?')
      .run(c.name,c.platform,c.location,c.bridge_url,c.bridge_secret,c.rate_per_hour,c.enabled,old.id);
    audit(req.operator.username, 'console.update', { id: old.id, name: c.name });
    res.json(safe(row(old.id)));
  } catch (e) { fail(res, /UNIQUE/.test(e.message) ? 409 : 400, /UNIQUE/.test(e.message) ? 'That station name already exists' : e.message); }
});
router.delete('/:id', (req, res) => {
  if (!admin(req, res)) return;
  if (!validId(req.params.id)) return fail(res, 400, 'Invalid station id');
  const c = row(req.params.id); if (!c) return fail(res, 404, 'Station not found');
  if (db.prepare('SELECT 1 FROM sessions WHERE console_id=? AND ended IS NULL').get(c.id)) return fail(res, 409, 'End the active session before removing this station');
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
  if (db.prepare('SELECT 1 FROM sessions WHERE console_id=? AND ended IS NULL').get(c.id)) return fail(res, 409, 'This station already has an active session');
  const free = req.body && req.body.free === true;
  const u = free ? null : db.prepare('SELECT u.*,g.discount_pct,g.allow_negative FROM users u LEFT JOIN user_groups g ON g.id=u.group_id WHERE u.id=?').get(+req.body.userId);
  if (!free && (!u || u.disabled)) return fail(res, 400, 'Choose an active customer account');
  if (u && db.prepare('SELECT 1 FROM sessions WHERE user_id=? AND ended IS NULL').get(u.id)) return fail(res, 409, 'This customer already has an active session');
  const rate = u ? c.rate_per_hour * (1 - (u.discount_pct || 0) / 100) : 0;
  const minimum = +(getSetting('min_session_balance') || 0);
  if (u && u.seconds <= 0 && u.balance < minimum && !u.allow_negative) return fail(res, 409, 'Customer has insufficient balance or time');
  const t = now();
  const id = db.prepare('INSERT INTO sessions(user_id,host_id,started,last_tick,rate,console_id) VALUES(?,NULL,?,?,?,?)').run(u && u.id || null,t,t,rate,c.id).lastInsertRowid;
  if (u) db.prepare('UPDATE users SET last_login=? WHERE id=?').run(t,u.id);
  audit(req.operator.username, 'console.session.start', { sessionId: id, consoleId: c.id, userId: u && u.id || null });
  engine.changed();
  res.status(201).json({ ok: true, session: joinedSession(id) });
});
router.post('/:id/sessions/end', (req, res) => {
  if (!validId(req.params.id)) return fail(res, 400, 'Invalid station id');
  const s = db.prepare('SELECT id FROM sessions WHERE console_id=? AND ended IS NULL').get(+req.params.id);
  if (!s) return fail(res, 404, 'No active session');
  const reason = String(req.body && req.body.reason || 'ended by staff').slice(0,80);
  engine.endSession(s.id, reason);
  audit(req.operator.username, 'console.session.end', { sessionId: s.id, consoleId: +req.params.id, reason });
  res.json({ ok: true, session: joinedSession(s.id) });
});

module.exports = { router };

