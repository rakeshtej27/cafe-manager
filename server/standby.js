// Standby replica: keeps a fresh copy of the primary's database and can take over. Started by server/index.js when the role is "replica".
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const cluster = require('./cluster');

const PORT = +process.env.PORT || 3000;
const replicaDb = path.join(cluster.dataDir, 'replica.db');
const replicaCerts = path.join(cluster.dataDir, 'replica-certs');
const st = { lastOk: 0, lastTry: 0, fails: 0, firstFail: 0, size: 0, error: '', primaryVersion: '', fpMismatch: false };

function request(cfg, urlPath, { toFile } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlPath, cfg.primary.replace(/\/?$/, '/'));
    const lib = u.protocol === 'https:' ? https : http;
    const opts = { method: 'GET', headers: { 'X-Replication-Key': cfg.key }, timeout: 20000 };
    if (u.protocol === 'https:') {
      // Pin the primary's certificate on first contact (trust on first use), then require the same one.
      opts.rejectUnauthorized = false; opts.checkServerIdentity = () => undefined;
    }
    const req = lib.request(u, opts, (res) => {
      if (u.protocol === 'https:') {
        const fp = res.socket.getPeerCertificate && res.socket.getPeerCertificate().fingerprint256;
        const c = cluster.load();
        if (fp) {
          if (!c.primaryFp) { c.primaryFp = fp; cluster.save(c); }
          else if (c.primaryFp !== fp) { st.fpMismatch = true; res.resume(); return reject(new Error('The primary\'s certificate changed. Check it, then press "Trust new certificate".')); }
        }
      }
      st.fpMismatch = false;
      if (res.statusCode !== 200) { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => { let m = ''; try { m = JSON.parse(b).error; } catch (e) {} reject(new Error(m || ('HTTP ' + res.statusCode))); }); return; }
      if (toFile) { const w = fs.createWriteStream(toFile); res.pipe(w); w.on('finish', () => resolve({})); w.on('error', reject); res.on('error', reject); }
      else { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); }
    });
    req.on('timeout', () => req.destroy(new Error('Timed out')));
    req.on('error', reject); req.end();
  });
}

async function pullOnce() {
  const cfg = cluster.load(); st.lastTry = Date.now();
  const tmp = replicaDb + '.incoming';
  try {
    const ping = await request(cfg, 'api/replication/ping'); st.primaryVersion = ping.version || '';
    await request(cfg, 'api/replication/snapshot', { toFile: tmp });
    const Database = require('better-sqlite3');
    const t = new Database(tmp, { readonly: true });
    try {
      if (t.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('Snapshot failed its integrity check');
      if (!t.prepare('SELECT count(*) n FROM operators').get().n) throw new Error('Snapshot has no operators');
    } finally { t.close(); for (const x of ['-wal', '-shm']) { try { fs.unlinkSync(tmp + x); } catch (e) {} } }
    fs.renameSync(tmp, replicaDb);
    st.size = fs.statSync(replicaDb).size;
    try {
      const certs = await request(cfg, 'api/replication/certs');
      if (certs['server.crt'] && certs['server.key']) {
        fs.mkdirSync(replicaCerts, { recursive: true });
        fs.writeFileSync(path.join(replicaCerts, 'server.crt'), certs['server.crt']);
        fs.writeFileSync(path.join(replicaCerts, 'server.key'), certs['server.key'], { mode: 0o600 });
      }
    } catch (e) {}
    st.lastOk = Date.now(); st.fails = 0; st.firstFail = 0; st.error = '';
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (x) {}
    st.error = e.message; st.fails++; if (!st.firstFail) st.firstFail = Date.now();
    const auto = (cfg.autoPromoteSeconds || 0) * 1000;
    if (auto && fs.existsSync(replicaDb) && Date.now() - st.firstFail >= auto && !st.fpMismatch) { console.log(`Primary unreachable for ${Math.round((Date.now() - st.firstFail) / 1000)}s. Promoting this replica.`); promote(); }
  }
}

let promoting = false;
function promote() {
  if (promoting) return { ok: true }; 
  if (!fs.existsSync(replicaDb)) return { error: 'No copy of the primary\'s database has been received yet.' };
  promoting = true;
  try {
    if (fs.existsSync(cluster.dbFile)) fs.renameSync(cluster.dbFile, cluster.dbFile + '.before-promote-' + Date.now());
    for (const x of ['-wal', '-shm']) { try { fs.unlinkSync(cluster.dbFile + x); } catch (e) {} }
    fs.copyFileSync(replicaDb, cluster.dbFile);
    for (const n of ['server.crt', 'server.key']) {
      const dest = path.join(cluster.certDir, n), src = path.join(replicaCerts, n);
      if (!fs.existsSync(dest) && fs.existsSync(src)) { fs.mkdirSync(cluster.certDir, { recursive: true }); fs.copyFileSync(src, dest); }
    }
    const c = cluster.load(); const old = c.primary;
    cluster.save({ ...c, role: 'primary', formerPrimary: old, promotedAt: new Date().toISOString() });
  } catch (e) { promoting = false; return { error: 'Promotion failed: ' + e.message }; }
  console.log('Promoted. Restarting as primary...');
  setTimeout(() => process.exit(75), 600);        // 75 = "restart me": systemd (Restart=always) and Start-Server.sh do that
  return { ok: true };
}

function page() {
  const c = cluster.load(), ago = st.lastOk ? Math.round((Date.now() - st.lastOk) / 1000) + ' s ago' : 'never';
  const esc = (s) => String(s || '').replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cafe standby</title>
<style>:root{color-scheme:dark}body{margin:0;background:#111315;color:#e6e9ec;font:15px/1.5 system-ui,Segoe UI,Roboto,sans-serif}
main{max-width:560px;margin:8vh auto;padding:0 20px}h1{font-size:22px;margin:0 0 4px}p{color:#9aa4ad;margin:0 0 20px}
dl{display:grid;grid-template-columns:160px 1fr;gap:8px 16px;margin:0 0 24px;padding:16px;border:1px solid #2a3036;border-radius:8px;background:#171a1d}dt{color:#9aa4ad}dd{margin:0;word-break:break-all}
input,button{font:inherit;padding:9px 12px;border-radius:6px;border:1px solid #2a3036;background:#1d2125;color:inherit}button{background:#3b82f6;border-color:#3b82f6;color:#fff;cursor:pointer}
.err{color:#f0716b}.row{display:flex;gap:8px;margin-bottom:8px}.row input{flex:1}</style>
<main><h1>Standby server</h1><p>This server is a warm copy. It does not serve PCs or the console until it is promoted.</p>
<dl><dt>Primary</dt><dd>${esc(c.primary)}</dd><dt>Last copy</dt><dd>${ago}${st.size ? ' (' + (st.size / 1024).toFixed(0) + ' KB)' : ''}</dd>
<dt>Primary version</dt><dd>${esc(st.primaryVersion) || '-'}</dd><dt>Checks every</dt><dd>${c.pullSeconds} s</dd>
<dt>Auto-promote</dt><dd>${c.autoPromoteSeconds ? 'after ' + c.autoPromoteSeconds + ' s without the primary' : 'off (manual only)'}</dd>
<dt>Status</dt><dd class="${st.error ? 'err' : ''}">${st.error ? esc(st.error) + ' (' + st.fails + ' failed)' : 'In sync'}</dd></dl>
<div class="row"><input id="k" type="password" placeholder="Replication key" autocomplete="off"><button id="p">Promote to primary</button></div>
<div class="row"><button id="t" style="background:#1d2125;border-color:#2a3036">Trust new certificate</button></div>
<p id="m"></p><p>Promote only when the primary is really down. Two primaries at once will split your data.</p></main>
<script>const $=i=>document.getElementById(i);async function call(u){const r=await fetch(u,{method:'POST',headers:{'Content-Type':'application/json','X-Replication-Key':$('k').value}});const j=await r.json().catch(()=>({}));$('m').textContent=j.error||'Done. If you promoted, this page will be the full console in a few seconds.';$('m').className=j.error?'err':''}
$('p').onclick=()=>confirm('Make this server the primary now?')&&call('/api/cluster/promote');$('t').onclick=()=>call('/api/cluster/trust');setTimeout(()=>location.reload(),10000)</script></html>`;
}

function start() {
  const c = cluster.load();
  if (!c.primary || !c.key) { console.error('Replica role needs a primary address and the replication key. Run: npm run cluster -- replica https://PRIMARY:3000 KEY'); process.exit(1); }
  const guard = (req, res, next) => (cluster.same(req.headers['x-replication-key'], cluster.load().key) ? next() : res.status(401).json({ error: 'Wrong replication key' }));
  const express = require('express'); const app = express(); app.disable('x-powered-by');
  app.get('/', (req, res) => res.type('html').send(page()));
  app.get('/api/cluster/status', (req, res) => res.json({ role: 'replica', ...st, primary: cluster.load().primary }));
  app.post('/api/cluster/promote', guard, (req, res) => { const r = promote(); res.status(r.error ? 400 : 200).json(r); });
  app.post('/api/cluster/trust', guard, (req, res) => { const x = cluster.load(); delete x.primaryFp; cluster.save(x); res.json({ ok: true }); });
  app.use((req, res) => res.status(503).json({ error: 'This server is a standby replica' }));
  const pick = (d) => ['server.key', 'server.crt'].every((n) => fs.existsSync(path.join(d, n))) ? d : null;
  const td = pick(cluster.certDir) || pick(replicaCerts);
  const srv = td ? https.createServer({ key: fs.readFileSync(path.join(td, 'server.key')), cert: fs.readFileSync(path.join(td, 'server.crt')) }, app) : http.createServer(app);
  srv.listen(PORT, () => console.log(`Standby replica of ${c.primary} listening on ${td ? 'https' : 'http'}://localhost:${PORT}`));
  const loop = async () => { await pullOnce(); setTimeout(loop, Math.max(5, cluster.load().pullSeconds) * 1000); };
  loop();
}
module.exports = { start, promote, pullOnce, st };
