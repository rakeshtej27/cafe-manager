// Cluster settings (primary / standby replica) and the primary's replication endpoints.
// SQLite allows only one writer, so this is active + warm standby, not active-active:
//   primary  serves PCs and the console; replicas pull a consistent copy of its database every few seconds
//   replica  serves a status page only; "Promote" (or auto-promote) turns it into the primary using its last copy
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const net = require('./net');

const root = path.join(__dirname, '..');
const dbFile = process.env.CAFE_DB || path.join(root, 'cafe.db');
const dataDir = path.dirname(dbFile);
const certDir = process.env.CAFE_CERT_DIR || path.join(root, 'certs');
const file = path.join(dataDir, 'cluster.json');

function load() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    // first start: take the initial role from the environment, then cluster.json is the truth (promotion edits it)
    if (process.env.CAFE_ROLE === 'replica') {
      c = { role: 'replica', primary: process.env.CAFE_PRIMARY || '', key: process.env.CAFE_REPL_KEY || '', autoPromoteSeconds: +process.env.CAFE_AUTO_PROMOTE || 0, pullSeconds: +process.env.CAFE_PULL_SECONDS || 20 };
      save(c);
    }
  }
  return { role: 'primary', pullSeconds: 20, autoPromoteSeconds: 0, ...c };
}
function save(c) { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(c, null, 2), { mode: 0o600 }); }

function localAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) for (const n of list || [])
    if (n.family === 'IPv4' && !n.internal) out.push({ iface: name, ip: n.address, subnet: net.subnetOf(n.address, n.netmask) });
  return out;
}

const same = (a, b) => { a = Buffer.from(String(a || '')); b = Buffer.from(String(b || '')); return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b); };
const seen = new Map();            // replica address -> { at, bytes }
const bad = new Map();             // ip -> { n, until }

function keyGuard(getKey) {
  return (req, res, next) => {
    const ip = req.ip, f = bad.get(ip) || { n: 0, until: 0 };
    if (f.until > Date.now()) return res.status(429).json({ error: 'Too many attempts' });
    if (!same(req.headers['x-replication-key'], getKey())) {
      f.n++; if (f.n >= 5) { f.until = Date.now() + 60000; f.n = 0; } bad.set(ip, f);
      return res.status(401).json({ error: 'Wrong replication key' });
    }
    bad.delete(ip); next();
  };
}

// Mounted by the primary at /api/replication
function primaryRouter() {
  const { db, getSetting, audit } = require('./db');
  const r = express.Router();
  r.use(keyGuard(() => getSetting('repl_key')));
  r.get('/ping', (req, res) => res.json({ role: 'primary', time: Date.now(), version: require('../package.json').version }));
  let busy = false;
  r.get('/snapshot', async (req, res) => {
    if (busy) return res.status(429).json({ error: 'A snapshot is already being made' });
    busy = true;
    const tmp = path.join(os.tmpdir(), 'cafe-snap-' + crypto.randomBytes(6).toString('hex') + '.db');
    try {
      await db.backup(tmp);
      const size = fs.statSync(tmp).size;
      seen.set((req.ip || '').replace('::ffff:', ''), { at: Date.now(), bytes: size });
      res.set({ 'Content-Type': 'application/octet-stream', 'Content-Length': size });
      fs.createReadStream(tmp).pipe(res).on('close', () => { try { fs.unlinkSync(tmp); } catch (e) {} });
    } catch (e) { try { fs.unlinkSync(tmp); } catch (x) {} if (!res.headersSent) res.status(500).json({ error: 'Snapshot failed' }); }
    finally { busy = false; }
  });
  r.get('/certs', (req, res) => {
    const out = {};
    for (const n of ['server.crt', 'server.key']) { try { out[n] = fs.readFileSync(path.join(certDir, n), 'utf8'); } catch (e) {} }
    audit('system', 'cluster.certs.pulled', { ip: req.ip });
    res.json(out);
  });
  return r;
}

function adminView() {
  const { getSetting } = require('./db');
  const c = load();
  return {
    role: c.role, key: getSetting('repl_key'), version: require('../package.json').version,
    replicas: [...seen.entries()].map(([ip, v]) => ({ ip, at: v.at, bytes: v.bytes })),
    addresses: localAddresses(), port: +process.env.PORT || 3000
  };
}

module.exports = { load, save, file, dbFile, dataDir, certDir, localAddresses, primaryRouter, adminView, same };
