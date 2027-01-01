// Role check first: a standby replica must not open (or lock) the database.
if (require('./cluster').load().role === 'replica') { require('./standby').start(); return; }
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');
const { db, now, getSetting, allSettings } = require('./db');
const engine = require('./engine');
const { router, operatorFromToken } = require('./api');

const PORT = +process.env.PORT || 3000;
const app = express();
app.disable('x-powered-by');
if (process.env.CAFE_TRUST_PROXY) app.set('trust proxy', process.env.CAFE_TRUST_PROXY === '1' ? 1 : process.env.CAFE_TRUST_PROXY);   // behind a reverse proxy: real client IPs
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
    'Cache-Control': req.path.startsWith('/api') ? 'no-store' : 'no-cache'
  });
  next();
});
// Network allowlists (Setup > Network > Who may reach the server). PC networks may only open the PC connection;
// staff networks may use the console and API. Empty list = unrestricted. The replication endpoints are protected by their own key.
const { ipAllowed } = require('./net');
const { getSetting: gs } = require('./db');
let accCache = { at: 0, pc: '', staff: '' };
const access = () => { if (Date.now() - accCache.at > 3000) accCache = { at: Date.now(), pc: gs('allow_pc_nets') || '', staff: gs('allow_staff_nets') || '' }; return accCache; };
app.use((req, res, next) => {
  if (req.path === '/site' || req.path.startsWith('/site/') || req.path.startsWith('/api/public/')) return next();
  if (req.path.startsWith('/api/replication') || req.path.startsWith('/socket.io') || req.path === '/webhooks/pinelabs') return next();    // sockets are checked per namespace below
  if (req.path.startsWith('/api/client-files/')) { if (ipAllowed(access().pc, req.ip)) return next(); return res.status(403).type('text/plain').send('This network is not allowed.'); }   // PCs fetch files with their own token
  if (ipAllowed(access().staff, req.ip)) return next();
  res.status(403).type('text/plain').send('This network is not allowed to use the console.');
});
app.post('/webhooks/pinelabs', express.raw({ type: 'application/json', limit: '1mb' }), require('./pinelabs').handleWebhook);
app.use(express.json({ limit: '2mb' }));
app.use('/api/replication', require('./cluster').primaryRouter());
app.use('/api', router);
app.use('/api/consoles', require('./consoles').router);
app.use('/site', express.static(path.join(__dirname, '..', 'website')));
app.use(express.static(path.join(__dirname, '..', 'manager')));

// HTTPS when a certificate exists (run `npm run cert`); plain HTTP otherwise.
const certDir = process.env.CAFE_CERT_DIR || path.join(__dirname, '..', 'certs');
const keyF = path.join(certDir, 'server.key'), crtF = path.join(certDir, 'server.crt');
const useTls = fs.existsSync(keyF) && fs.existsSync(crtF);
const server = useTls ? https.createServer({ key: fs.readFileSync(keyF), cert: fs.readFileSync(crtF) }, app) : http.createServer(app);
const io = new Server(server, { cors: { origin: false }, maxHttpBufferSize: 6e6 });

/* ----- manager namespace: live host grid, orders ----- */
const mgr = io.of('/manager');
mgr.use((socket, next) => {
  if (!ipAllowed(access().staff, socket.handshake.address)) return next(new Error('unauthorized'));
  const op = operatorFromToken(socket.handshake.auth && socket.handshake.auth.token);
  if (!op) return next(new Error('unauthorized'));
  socket.data.op = op; next();
});
mgr.on('connection', (s) => s.emit('state', engine.snapshot()));
engine.on('change', () => mgr.emit('state', engine.snapshot()));
engine.on('order', (o) => mgr.emit('order', o));

/* ----- client namespace: lock-screen programs on each PC ----- */
const cli = io.of('/client');
cli.use((socket, next) => (ipAllowed(access().pc, socket.handshake.address) ? next() : next(new Error('network not allowed'))));
cli.on('connection', (socket) => {
  const ip = (socket.handshake.address || '').replace('::ffff:', '');
  // brute-force guard: a connection that sends more than a few failed hellos is dropped
  let badHellos = 0;
  socket.on('hello', (info, ack) => {
    info = info && typeof info === 'object' ? info : {};
    const r = engine.connectHost(socket, { ...info, ip });
    if (r.error && ++badHellos >= 3) { ack && ack({ error: r.error }); return socket.disconnect(true); }
    if (r.error) { ack && ack({ error: r.error }); return socket.disconnect(true); }
    const s = allSettings();
    ack && ack({
      ok: true, token: r.token, idleMinutes: +s.idle_logout_minutes || 0, host: { id: r.host.id, name: r.host.name, group: r.host.group_name, rate: r.host.rate, maintenance: !!r.host.maintenance },
      reserved: r.host.reserved ? { note: r.host.reserved_note || '' } : null,
      session: r.session, cafe: s.cafe_name, orderTheme: s.order_theme || 'premium-dark', currency: s.currency, message: s.client_message, wallpaper: engine.wallpaperFor(r.host.id), terms: engine.termsInfo(),
      apps: r.session ? engine.appsFor(r.host.id, r.session.userId) : [],
      products: engine.productsForClient(), upiId: s.upi_id || ''
    });
  });
  socket.on('login', (d, ack) => {
    if (!socket.data.hostId) return ack && ack({ error: 'Not registered' });
    const r = engine.clientLogin(socket.data.hostId, d && d.username, d && d.password, d && d.accepted === true);
    ack && ack(r);
  });
  socket.on('logout', (_d, ack) => {
    const e = engine.live.get(socket.data.hostId);
    if (e && e.sessionId) engine.endSession(e.sessionId, 'logout');
    ack && ack({ ok: true });
  });
  // admin mode on the PC: staff sign in on the lock screen; the server decides (admin role, rate limited, audited)
  socket.on('files:meta', async (d, ack) => {   // a PC asks what an app's file is (kind, size, version) so it only downloads when something changed
    if (!ack || !socket.data.hostId) return;
    try { const m = await require('./filestore').describe(require('./db').db.prepare('SELECT * FROM files WHERE id=?').get(+(d && d.id))); ack(m ? (m.error ? { error: m.error } : { name: m.name, kind: m.kind, size: m.size, ver: m.ver }) : { error: 'File not found on the server' }); }
    catch (e) { ack({ error: 'Could not read the file on the server' }); }
  });
  socket.on('admin:enter', (d, ack) => {
    if (!ack) return;
    const r = socket.data.hostId ? engine.adminEnter(socket.data.hostId, d && d.username, d && d.password, ip) : { error: 'Not registered' };
    if (r && !r.error) r.pc = { user: getSetting('staff_pc_user') || 'cafestaff', pass: getSetting('staff_pc_pass') || '' };   // only after the operator has been verified
    ack(r);
  });
  socket.on('admin:exit', (_d, ack) => ack && ack(socket.data.hostId ? engine.adminExit(socket.data.hostId) : { ok: true }));
  socket.on('admin:log', (d) => { if (socket.data.hostId && d && typeof d === 'object') engine.adminAudit(socket.data.hostId, d); });
  socket.on('inventory', (list) => { if (socket.data.hostId) engine.setInventory(socket.data.hostId, list); });
  socket.on('order', async (d, ack) => { if (!ack) return; if (!d || d.paymentMethod !== 'upi') return ack(engine.createOrder(socket.data.hostId, d && d.items, d && d.paymentMethod)); try { ack(await require('./pinelabs').createCheckout(socket.data.hostId, 'food', { items: d && d.items })); } catch (e) { ack({ error: e.message || 'Could not start payment' }); } });
  socket.on('topup', async (d, ack) => { if (!ack) return; try { ack(await require('./pinelabs').createCheckout(socket.data.hostId, 'topup', { amount: d && d.amount })); } catch (e) { ack({ error: e.message || 'Could not start payment' }); } });
  socket.on('disconnect', () => engine.disconnectHost(socket));
});

app.get('/payment-return', (_req, res) => res.type('html').send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment status</title><main style="font:16px system-ui;max-width:560px;margin:12vh auto;padding:24px"><h1>Thanks for your payment attempt</h1><p>Your payment status is being confirmed securely by Pine Labs. You can return to Cafe Manager; your wallet or order updates only after the server receives and verifies the payment notification.</p></main>'));

server.listen(PORT, () => {
  console.log(`Cafe manager listening on ${useTls ? 'https' : 'http'}://localhost:${PORT}  (first login: admin / admin, change it)`);
  if (!useTls) console.log('Warning: running without HTTPS. Run "npm run cert" and restart to enable it.');
  console.log(`PC enrollment key: ${getSetting('enroll_key')}   (Setup > Settings)`);
  if (!process.env.CAFE_NO_BACKUP) require('./backup').schedule();
});

module.exports = { server, io };
