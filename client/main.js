// PC-side client: full-screen lock screen while idle, small always-on-top widget during a session.
const { app, BrowserWindow, ipcMain, globalShortcut, screen, powerMonitor, shell } = require('electron');
const path = require('path');
const ICON = path.join(__dirname, '..', 'build-assets', 'icon.png');
const os = require('os');
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');
const { io } = require('socket.io-client');
const remote = require('./remote');
const diag = require('./diag');
const admintools = require('./admintools');
const files = require('./files');

let cfg = { server: 'http://localhost:3000', hostName: os.hostname(), enrollKey: '', caFile: 'ca.pem', allowExit: false, dev: false, killAppsOnLogout: true };
// Settings live in config.json. Source runs: next to main.js. CafeClient.exe (portable build): next to the .exe,
// and a template is written there the first time so the owner only has to edit it.
const exeDir = app.isPackaged ? (process.env.PORTABLE_EXECUTABLE_DIR || (process.env.APPIMAGE ? path.dirname(process.env.APPIMAGE) : path.dirname(process.execPath))) : null;
const cfgDirs = [exeDir, __dirname].filter(Boolean);
let cfgDir = cfgDirs.find((d) => fs.existsSync(path.join(d, 'config.json')));
if (!cfgDir && exeDir) {
  cfgDir = exeDir;
  try { fs.writeFileSync(path.join(exeDir, 'config.json'), JSON.stringify({ server: 'https://192.168.1.10:3000', hostName: os.hostname(), enrollKey: '', caFile: 'ca.pem' }, null, 2)); cfg.needsSetup = true; } catch (e) {}
}
cfgDir = cfgDir || __dirname;
let cfgError = '';
try { Object.assign(cfg, JSON.parse(fs.readFileSync(path.join(cfgDir, 'config.json'), 'utf8').replace(/^\uFEFF/, ''))); }   // tolerate the byte-order mark Windows tools add
catch (e) { cfgError = 'Could not read ' + path.join(cfgDir, 'config.json') + ' (' + e.message + ')'; }
if (process.env.CAFE_SERVER) cfg.server = process.env.CAFE_SERVER;
if (process.env.CAFE_HOST) cfg.hostName = process.env.CAFE_HOST;
if (process.env.CAFE_ENROLL_KEY) cfg.enrollKey = process.env.CAFE_ENROLL_KEY;

// Per-PC secret issued by the server at enrollment. Kept next to the app data, not in config.json.
const tokenFile = () => path.join(app.getPath('userData'), 'host-token.json');
const readToken = () => { try { return JSON.parse(fs.readFileSync(tokenFile(), 'utf8')).token || ''; } catch (e) { return ''; } };
const writeToken = (t) => { try { fs.mkdirSync(path.dirname(tokenFile()), { recursive: true }); fs.writeFileSync(tokenFile(), JSON.stringify({ token: t }), { mode: 0o600 }); } catch (e) {} };
if (process.argv.includes('--dev')) cfg.dev = true;

let lockWin, widgetWin, desktopWin, sock;
let info = { cafe: '', orderTheme: 'premium-dark', currency: '₹', upiId: '', message: '', apps: [], products: [], wallpaper: { key: 'slate' }, terms: { enabled: false } };
let session = null, connected = false, loginError = '', idleMin = 0;

// ---- program icons: ask the OS for each program's own icon ----
const iconCache = new Map();
function resolveExe(exe) {
  if (!exe) return null;
  if (path.isAbsolute(exe)) return fs.existsSync(exe) ? exe : null;
  const dirs = (process.env.PATH || '').split(path.delimiter).concat(process.env.SystemRoot ? [path.join(process.env.SystemRoot, 'System32')] : []);
  const names = /\.\w+$/.test(exe) ? [exe] : [exe + '.exe', exe];
  for (const d of dirs) for (const n of names) { const f = path.join(d, n); try { if (fs.statSync(f).isFile()) return f; } catch (e) {} }
  return null;
}
const isUrl = (t) => /^https?:\/\//i.test(t || '');
async function iconFor(a) {
  if (isUrl(a.exe)) return '';
  const key = a.exe;
  if (iconCache.has(key)) return iconCache.get(key);
  let url = '';
  try { const f = resolveExe(a.exe); if (f) { const img = await app.getFileIcon(f, { size: 'large' }); if (!img.isEmpty()) url = img.toDataURL(); } } catch (e) {}
  iconCache.set(key, url); return url;
}
async function withIcons(apps) { return Promise.all(apps.map(async (a) => ({ ...a, icon: await iconFor(a) }))); }

// List programs from the Start Menu (shortcut targets) so the owner can pick them instead of typing paths.
function scanDesktopFiles() {
  // Linux: read the .desktop launchers the distribution installs
  const dirs = ['/usr/share/applications', '/usr/local/share/applications', '/var/lib/flatpak/exports/share/applications', path.join(os.homedir(), '.local/share/applications')];
  const found = new Map();
  for (const d of dirs) {
    let files = []; try { files = fs.readdirSync(d).filter((f) => f.endsWith('.desktop')); } catch (e) { continue; }
    for (const f of files) {
      let t = ''; try { t = fs.readFileSync(path.join(d, f), 'utf8'); } catch (e) { continue; }
      const sec = t.split(/\n\[(?!Desktop Entry)/)[0];
      const get = (k) => { const m = new RegExp('^' + k + '=(.*)$', 'm').exec(sec); return m ? m[1].trim() : ''; };
      if (get('Type') !== 'Application' || /^true$/i.test(get('NoDisplay')) || /^true$/i.test(get('Hidden'))) continue;
      const name = get('Name'); let exec = get('Exec').replace(/%[a-zA-Z]/g, '').replace(/"/g, '').trim();
      if (!name || !exec) continue;
      const parts = exec.split(/\s+/), exe = resolveExe(parts[0]) || parts[0];
      if (!/^\//.test(exe)) continue;
      found.set(exe + ' ' + parts.slice(1).join(' '), { name, exe, args: parts.slice(1).join(' ') });
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 400);
}
function scanStartMenu() {
  if (process.platform === 'linux') return scanDesktopFiles();
  if (process.platform !== 'win32') return [];
  const roots = [path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs')];
  const skip = /uninstall|readme|help|manual|release notes|web ?site|licen[cs]e|documentation|updater|repair|configur/i;
  const found = new Map();
  const walk = (dir, depth) => {
    if (depth > 4 || found.size > 600) return;
    let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { walk(f, depth + 1); continue; }
      if (!/\.lnk$/i.test(e.name)) continue;
      const name = e.name.replace(/\.lnk$/i, '');
      if (skip.test(name)) continue;
      try { const l = shell.readShortcutLink(f); if (l.target && /\.exe$/i.test(l.target)) found.set(l.target.toLowerCase(), { name, exe: l.target, args: l.args || '' }); } catch (e) {}
    }
  };
  roots.forEach((r) => walk(r, 0));
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 400);
}

// A previous customer's browser must not be left open for the next one.
function closeCustomerApps() {
  if (cfg.dev || !cfg.killAppsOnLogout || !['win32', 'linux'].includes(process.platform)) return;
  for (const a of info.apps || []) {
    if (isUrl(a.exe)) continue;
    const base = path.basename(a.exe || '');
    try {
      if (process.platform === 'win32') { if (/^[\w .-]+\.exe$/i.test(base)) spawn('taskkill', ['/F', '/IM', base], { stdio: 'ignore', detached: true }).unref(); }
      else if (/^[\w.+-]{1,60}$/.test(base)) spawn('pkill', ['-x', base.slice(0, 15)], { stdio: 'ignore', detached: true }).unref();
    } catch (e) {}
  }
}

const send = (win, ch, d) => { if (win && !win.isDestroyed()) win.webContents.send(ch, d); };
const pushState = () => {
  const st = { connected, session, info, host: cfg.hostName, error: loginError, staffAccount: staffAccount() };
  send(lockWin, 'state', st); send(widgetWin, 'state', st); send(desktopWin, 'state', st);
};

function createWindows() {
  const prefs = { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: false };
  lockWin = new BrowserWindow({ icon: ICON,
    fullscreen: !cfg.dev, kiosk: !cfg.dev, alwaysOnTop: !cfg.dev, frame: cfg.dev, width: 900, height: 600,
    skipTaskbar: !cfg.dev, show: false, backgroundColor: '#111315', webPreferences: prefs
  });
  if (!cfg.dev) lockWin.setAlwaysOnTop(true, 'screen-saver');
  harden(lockWin);
  lockWin.loadFile(path.join(__dirname, 'lock.html'));
  lockWin.once('ready-to-show', () => lockWin.show());
  lockWin.on('close', (e) => { if (!cfg.dev && !app.isQuitting) e.preventDefault(); });
  // if something steals focus from the lock screen (Win key, Start menu, another app), take it straight back
  lockWin.on('blur', () => { if (!cfg.dev && !session && !adminActive && lockWin && lockWin.isVisible()) setTimeout(() => { try { lockWin.setAlwaysOnTop(true, 'screen-saver'); lockWin.show(); lockWin.focus(); lockWin.moveTop(); } catch (e) {} }, 50); });
  lockWin.webContents.on('did-finish-load', pushState);

  // The desktop sits BELOW launched programs (not always-on-top) so they open in front of it, like a normal PC.
  const b = screen.getPrimaryDisplay().bounds;
  desktopWin = new BrowserWindow(cfg.dev
    ? { icon: ICON, width: 1100, height: 700, show: false, backgroundColor: '#111315', webPreferences: prefs }
    : { icon: ICON, x: b.x, y: b.y, width: b.width, height: b.height, frame: false, resizable: false, movable: false, minimizable: false,
        skipTaskbar: true, show: false, backgroundColor: '#111315', webPreferences: prefs });
  harden(desktopWin);
  desktopWin.loadFile(path.join(__dirname, 'desktop.html'));
  desktopWin.webContents.on('did-finish-load', pushState);
  desktopWin.on('close', (e) => { if (!app.isQuitting) e.preventDefault(); });

  const { width } = screen.getPrimaryDisplay().workAreaSize;
  widgetWin = new BrowserWindow({ icon: ICON,
    width: WIDGET.w, height: WIDGET.h, x: Math.max(0, width - WIDGET.bw), y: Math.round(screen.getPrimaryDisplay().workAreaSize.height * 0.3), frame: false, alwaysOnTop: true, resizable: false, show: false,
    skipTaskbar: true, transparent: true, hasShadow: false, backgroundColor: '#00000000', webPreferences: prefs
  });
  widgetWin.setAlwaysOnTop(true, 'screen-saver'); widgetShape(false); widgetDock();
  harden(widgetWin);
  widgetWin.loadFile(path.join(__dirname, 'widget.html'));
  widgetWin.webContents.on('did-finish-load', pushState);
  widgetWin.on('close', (e) => { if (!app.isQuitting) e.preventDefault(); });
}

// The session widget is a small see-through half circle that shows the time. Drag it anywhere; click it to open the panel (balance, Desktop, Sign out).
// The window never changes size (resizing transparent windows is unreliable); setShape limits the part of it that shows and takes clicks.
const WIDGET = { w: 330, h: 54, bw: 76, bh: 38 };
let widgetOpen = false;
const widgetPosFile = () => path.join(app.getPath('userData'), 'widget-pos.json');
function widgetShape(open) {
  widgetOpen = !!open;
  if (!widgetWin || widgetWin.isDestroyed()) return;
  try { widgetWin.setShape([open ? { x: 0, y: 0, width: WIDGET.w, height: WIDGET.h } : { x: 0, y: 0, width: WIDGET.bw, height: WIDGET.bh }]); } catch (e) {}
}
// keep the visible part (half circle or panel) on a screen
function widgetClamp(x, y) {
  const vw = widgetOpen ? WIDGET.w : WIDGET.bw, vh = widgetOpen ? WIDGET.h : WIDGET.bh;
  const wa = screen.getDisplayNearestPoint({ x: Math.round(x + vw / 2), y: Math.round(y + vh / 2) }).workArea;
  return { x: Math.round(Math.min(Math.max(x, wa.x), wa.x + wa.width - vw)), y: Math.round(Math.min(Math.max(y, wa.y), wa.y + wa.height - vh)) };
}
function widgetMoveTo(x, y, save) {
  if (!widgetWin || widgetWin.isDestroyed()) return;
  const c = widgetClamp(x, y);
  widgetWin.setBounds({ x: c.x, y: c.y, width: WIDGET.w, height: WIDGET.h });
  if (save) { try { fs.writeFileSync(widgetPosFile(), JSON.stringify(c)); } catch (e) {} }
}
// put the widget back on screen, visible and on top (display changes, the staff desktop, another always-on-top window)
function widgetDock() {
  if (!widgetWin || widgetWin.isDestroyed()) return;
  let pos = null; try { pos = JSON.parse(fs.readFileSync(widgetPosFile(), 'utf8')); } catch (e) {}
  const b = widgetWin.getBounds(), wa = screen.getPrimaryDisplay().workArea;
  widgetMoveTo(pos && Number.isFinite(pos.x) ? pos.x : (b.x || wa.x + wa.width - WIDGET.bw), pos && Number.isFinite(pos.y) ? pos.y : Math.round(wa.y + wa.height * 0.3), false);
  widgetWin.setAlwaysOnTop(true, 'screen-saver');
}
const fromWidget = (e) => widgetWin && !widgetWin.isDestroyed() && e.sender === widgetWin.webContents;
let widgetClosedBounds = null, widgetOpenOrigin = null;
ipcMain.handle('widget-open', (e, open) => {
  if (!fromWidget(e)) return false;
  const wasOpen = widgetOpen, before = widgetWin.getBounds();
  if (open) {
    if (!wasOpen) widgetClosedBounds = { x: before.x, y: before.y };
    widgetShape(true);
    widgetMoveTo(before.x, before.y, false);   // keep the expanded panel visible without changing the saved closed position
    if (!wasOpen) { const b = widgetWin.getBounds(); widgetOpenOrigin = { x: b.x, y: b.y }; }
  } else {
    const origin = widgetOpenOrigin || { x: before.x, y: before.y };
    const closed = widgetClosedBounds || { x: before.x, y: before.y };
    widgetShape(false);
    widgetMoveTo(closed.x + before.x - origin.x, closed.y + before.y - origin.y, true);
    widgetClosedBounds = widgetOpenOrigin = null;
  }
  return true;
});
ipcMain.handle('widget-move', (e, x, y, done) => {
  if (!fromWidget(e) || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  widgetMoveTo(x, y, !!done); return true;
});
// If the widget is hidden by accident while a customer is signed in, bring it back.
setInterval(() => {
  if (!widgetWin || widgetWin.isDestroyed() || !session || adminActive) return;
  if (!widgetWin.isVisible()) { widgetDock(); widgetWin.showInactive(); widgetShape(widgetOpen); }
  else widgetWin.moveTop();
}, 2000);
function harden(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('before-input-event', (e, input) => {
    const k = (input.key || '').toLowerCase();
    if (input.type === 'keyDown' && !cfg.dev && ((input.control && input.shift && (k === 'i' || k === 'j')) || k === 'f12' || (input.alt && k === 'f4'))) e.preventDefault();
  });
}

const guard = require('./guard');
if (!cfg.dev) { guard.start(); setInterval(() => guard.setMode(adminActive ? 'off' : session ? 'session' : 'lock'), 700); app.on('before-quit', () => guard.stop()); }
function showLock() { if (widgetWin) widgetWin.hide(); if (desktopWin) desktopWin.hide(); closeCustomerApps(); info.apps = []; if (lockWin) { lockWin.show(); lockWin.setFullScreen(!cfg.dev); lockWin.focus(); } }
function showWidget() {
  if (lockWin) lockWin.hide();
  if (desktopWin) { desktopWin.show(); desktopWin.focus(); }
  if (widgetWin) widgetWin.showInactive();
}
function applyView() { if (adminActive) return pushState(); session ? showWidget() : showLock(); pushState(); }

// "server" may list several addresses separated by commas or spaces (primary first, then standby replicas).
// After 3 failed attempts in a row the client moves to the next address, so a failover server takes over by itself.
const serverUrls = () => String(cfg.server || '').split(/[\s,]+/).map((x) => x.trim().replace(/\/$/, '')).filter(Boolean);
let urlIdx = 0, urlFails = 0;
function connect() {
  const urls = serverUrls(); if (!urls.length) urls.push('http://localhost:3000');
  const url = urls[urlIdx % urls.length];
  const opts = { reconnectionDelay: 1000, reconnectionDelayMax: 5000, timeout: 8000 };
  if (url.startsWith('https')) {
    // trust only the cafe server's own certificate (copy server.crt here as ca.pem)
    const caPath = path.isAbsolute(cfg.caFile) ? cfg.caFile : path.join(cfgDir, cfg.caFile);
    try {
      opts.ca = fs.readFileSync(caPath);
      // Trust exactly this certificate. The host name is not compared, so connecting by another name or IP still works.
      opts.agent = new (require('https').Agent)({ ca: opts.ca, checkServerIdentity: () => undefined });
    } catch (e) { loginError = 'Missing ' + cfg.caFile + ' (looked in ' + cfgDir + '). Copy the server\'s certs\\server.crt there and rename it ca.pem'; }
  }
  sock = io(url + '/client', opts);
  const hello = () => sock.emit('hello', { name: cfg.hostName, mac: firstMac(), nets: netInfo(), token: readToken(), enrollKey: cfg.enrollKey, adminToken: adminActive ? adminToken : undefined }, (r) => {
    if (!r || r.error) { loginError = (r && r.error) || 'Registration failed'; pushState(); return; }
    if (r.token) writeToken(r.token);
    urlFails = 0;
    idleMin = r.idleMinutes || 0;
    loginError = ''; info = { cafe: r.cafe, orderTheme: r.orderTheme || 'premium-dark', currency: r.currency, upiId: r.upiId || '', message: r.message, wallpaper: r.wallpaper, terms: r.terms, apps: r.apps, products: r.products, reserved: r.reserved || null };
    withIcons(r.apps).then((apps) => { info.apps = apps; pushState(); });
    session = r.session || null; applyView();
  });
  sock.on('connect', () => { connected = true; urlFails = 0; hello(); });
  // say WHY the server cannot be reached, so a wrong URL, a stopped server or a certificate mismatch is obvious
  sock.on('connect_error', (e) => {
    const m = String((e && (e.description && e.description.message || e.message)) || e);
    const d = e && e.description;
    const detail = [e && e.message, d && (d.code || d.message || (typeof d === 'object' ? JSON.stringify(d) : d)), e && e.context && e.context.code].filter(Boolean).join(' / ');
    try { fs.appendFileSync(path.join(cfgDir, 'client-log.txt'), new Date().toISOString() + ' ' + cfg.server + ' ' + detail + '\n'); } catch (x) {}
    let why = m;
    if (/CERT|self.signed|unable to verify|certificate/i.test(m)) why = 'the certificate does not match ca.pem (copy the server\'s current certs\\server.crt to client\\ca.pem)';
    else if (/ECONNREFUSED/.test(m)) why = 'nothing is listening there. Is the server running? Does the URL use http vs https correctly?';
    else if (/ETIMEDOUT|ENOTFOUND|EHOSTUNREACH/.test(m)) why = 'the address is wrong or unreachable';
    else if (/xhr poll error|websocket error/i.test(m)) why = 'could not connect. Check: (1) the server window is running, (2) the URL scheme matches the server (it prints http:// or https:// when it starts), (3) client\\ca.pem is the same certs\\server.crt the server uses';
    if (urls.length > 1 && ++urlFails >= 3) {      // try the next server in the list
      urlFails = 0; urlIdx = (urlIdx + 1) % urls.length;
      try { fs.appendFileSync(path.join(cfgDir, 'client-log.txt'), new Date().toISOString() + ' switching to ' + urls[urlIdx] + '\n'); } catch (x) {}
      sock.removeAllListeners(); sock.close(); setTimeout(connect, 500); return;
    }
    loginError = `${cfgError ? cfgError + '. Using defaults. ' : ''}Cannot reach ${url}${urls.length > 1 ? ' (' + (urlIdx % urls.length + 1) + ' of ' + urls.length + ')' : ''}: ${why}${detail ? ' [' + detail + ']' : ''} (config: ${path.join(cfgDir, 'config.json')})`; connected = false; pushState();
  });
  sock.on('disconnect', () => { connected = false; pushState(); });
  sock.on('session:start', (s) => { session = s; loginError = ''; if (!adminActive) applyView(); });
  sock.on('session:tick', (s) => { session = s; send(widgetWin, 'tick', s); send(desktopWin, 'tick', s); });
  sock.on('reserved', (r) => { info.reserved = r; pushState(); });
  sock.on('wallpaper', (w) => { info.wallpaper = w; pushState(); });
  sock.on('terms', (t) => { info.terms = t; pushState(); });
  sock.on('products', (p) => { info.products = p; pushState(); });
  sock.on('payment:settings', (p) => { info.upiId = p && p.upiId || ''; pushState(); });
  sock.on('shop:settings', (p) => { if (p && typeof p === 'object') { if (typeof p.cafeName === 'string') info.cafe = p.cafeName; if (['premium-dark','fresh-bright'].includes(p.orderTheme)) info.orderTheme = p.orderTheme; pushState(); } });
  sock.on('rpc', async (m, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      if (!m || typeof m !== 'object') return reply({ error: 'Bad request' });
      if (m.type === 'screenshot') { const r = await remote.screenshot(m.width); r.stats = remote.stats(); r.session = session ? { name: session.name, free: !!session.free } : null; return reply(r); }
      if (m.type === 'banner') { showBanner(m.mode === 'control' ? 'control' : 'off', m.by); return reply({ ok: true }); }
      if (m.type === 'input') { showBanner('control', m.by); await remote.input(m); return reply({ ok: true }); }
      if (m.type === 'fs') { showBanner('files', m.by); return reply(files.handle(m)); }
      if (m.type === 'wol') return reply({ ok: await sendWol(m.mac) });
      if (m.type === 'diag') return reply(await diag(m.id, m.arg, serverUrls()[urlIdx % serverUrls().length]));
      reply({ error: 'Unknown request' });
    } catch (e) { reply({ error: e.message || String(e) }); }
  });
  sock.on('apps', (list) => { withIcons(list).then((apps) => { info.apps = apps; pushState(); }); });
  sock.on('session:end', () => { session = null; applyView(); });
  sock.on('warn', (w) => { send(widgetWin, 'toast', w.text); send(desktopWin, 'toast', w.text); });
  sock.on('toast', (w) => { send(widgetWin, 'toast', w.text); send(desktopWin, 'toast', w.text); });
  sock.on('cmd', (c) => {
    if (c.type === 'message') { send(widgetWin, 'toast', c.text || ''); send(lockWin, 'toast', c.text || ''); if (session) { widgetWin.showInactive(); } send(desktopWin, 'toast', c.text || ''); }
    if (c.type === 'scan-apps') sock.emit('inventory', scanStartMenu());
    if (c.type === 'shutdown') power(['/s', '/t', '5'], ['poweroff']);
    if (c.type === 'restart') power(['/r', '/t', '5'], ['reboot']);
  });
}
function power(winArgs, nixArgs) {
  if (cfg.dev) return console.log('[dev] power command ignored');
  if (process.platform === 'win32') spawn('shutdown', winArgs, { detached: true, stdio: 'ignore' }).unref();
  else spawn('systemctl', nixArgs, { detached: true, stdio: 'ignore' }).unref();      // Linux: works for the logged-in desktop user
}
// Whenever staff watch, control or open files on this PC, the customer sees a popup naming them. It goes 8 s after the last request.
let bannerWin = null, bannerMode = 'off', bannerBy = '', bannerTimer = null;
function showBanner(mode, by) {
  clearTimeout(bannerTimer);
  if (mode === 'off') {
    if (bannerWin && !bannerWin.isDestroyed()) bannerWin.destroy();
    bannerWin = null; bannerMode = 'off'; remote.stopHelper(); return;
  }
  by = String(by || bannerBy || 'Staff').replace(/[^\w .@-]/g, '').slice(0, 30) || 'Staff';
  const rank = { view: 1, files: 2, control: 3 };
  if (bannerMode !== 'off' && rank[bannerMode] > rank[mode]) mode = bannerMode;        // never downgrade while someone is controlling
  if (!bannerWin || bannerWin.isDestroyed() || bannerMode !== mode || bannerBy !== by) {
    if (bannerWin && !bannerWin.isDestroyed()) bannerWin.destroy();
    const b = screen.getPrimaryDisplay().bounds, w = 380, h = 68;
    bannerWin = new BrowserWindow({ icon: ICON, width: w, height: h, x: b.x + b.width - w - 16, y: b.y + 16, frame: false, alwaysOnTop: true, focusable: false, skipTaskbar: true,
      resizable: false, show: false, backgroundColor: '#15181b', webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: false } });
    bannerWin.setAlwaysOnTop(true, 'screen-saver'); bannerWin.setIgnoreMouseEvents(true);
    bannerWin.loadFile(path.join(__dirname, 'banner.html'), { query: { mode, by } });
    bannerWin.once('ready-to-show', () => { if (bannerWin && !bannerWin.isDestroyed()) bannerWin.showInactive(); });
    bannerMode = mode; bannerBy = by;
  }
  bannerTimer = setTimeout(() => showBanner('off'), 8000);
}
// Every IPv4 interface (address, mask, MAC) so the server knows which subnet / VLAN this PC is in.
function netInfo() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const n of list || [])
    if (n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.')) out.push({ ip: n.address, mask: n.netmask, mac: n.mac && n.mac !== '00:00:00:00:00:00' ? n.mac : null });
  return out.slice(0, 12);
}
// Wake-on-LAN relay: the server asks a PC in the same VLAN to send the magic packet on its own network.
function sendWol(mac) {
  return new Promise((resolve) => {
    const hex = String(mac || '').replace(/[^0-9a-f]/gi, '');
    if (hex.length !== 12) return resolve(false);
    const m = Buffer.from(hex, 'hex'), pkt = Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(m)]);
    const targets = ['255.255.255.255'];
    for (const n of netInfo()) {
      const ip = n.ip.split('.').map(Number), mk = n.mask.split('.').map(Number);
      targets.push(ip.map((b, i) => (b & mk[i]) | (~mk[i] & 255)).join('.'));
    }
    const sk = require('dgram').createSocket('udp4');
    sk.once('error', () => { try { sk.close(); } catch (e) {} resolve(false); });
    sk.bind(() => {
      try { sk.setBroadcast(true); } catch (e) {}
      const jobs = []; for (const t of new Set(targets)) for (const port of [9, 7]) jobs.push([t, port]);
      let left = jobs.length, ok = false;
      for (const [t, port] of jobs) sk.send(pkt, port, t, (err) => { if (!err) ok = true; if (--left === 0) { try { sk.close(); } catch (e) {} resolve(ok); } });
    });
  });
}
function firstMac() {
  for (const list of Object.values(os.networkInterfaces())) for (const n of list || []) if (!n.internal && n.mac && n.mac !== '00:00:00:00:00:00') return n.mac;
  return null;
}


// ---------------- staff mode: a real, unrestricted desktop for staff ----------------
// The server checks the operator account (rate-limited, audited, permission-checked). The PC then hands the screen to a normal
// operating system desktop run by a local administrator account, so staff can do anything without further prompts:
//   Windows: explorer.exe (taskbar, Start menu, desktop) started as the local administrator account "cafestaff" (config: staffAccount)
//   Linux:   LightDM switches to its login screen; staff sign in with their own account (see linux/install-customer-pc.sh)
// A small bar stays on top with "Return to customer mode" and "Cafe tools".
let staffUserNow = '', adminActive = false, adminToken = '', adminUser = '', staffBar = null, toolsWin = null, returnTimer = null;
const SHORTCUTS = ['Alt+F4', 'CommandOrControl+W', 'CommandOrControl+R', 'F11', 'Alt+Tab'];
const registerShortcuts = () => { if (!cfg.dev) for (const k of SHORTCUTS) { try { globalShortcut.register(k, () => {}); } catch (e) {} } };
const staffAccount = () => String(cfg.staffAccount || 'cafestaff').replace(/[^\w.\- ]/g, '').slice(0, 30) || 'cafestaff';
const staffFlag = path.join(os.tmpdir(), 'cafe-staff.flag');          // tells windows/keyblock.ahk to stand down
const returnFlag = '/tmp/cafe-return.flag';                            // Linux: written by linux/cafe-return when staff press "Return to customer mode" in their desktop
const adminSenders = () => [staffBar, toolsWin].filter((w) => w && !w.isDestroyed()).map((w) => w.webContents);
const fromAdmin = (e) => adminActive && adminSenders().includes(e.sender);
const adminLog = (kind, detail) => { try { sock.emit('admin:log', { kind, detail }); } catch (e) {} };

function startDesktop(pcPassword, pcUser) {
  return new Promise((resolve) => {
    if (cfg.dev) return resolve({ ok: true });
    if (process.platform === 'win32') {
      const acct = String(pcUser || '').replace(/^.*\\/, '').replace(/[^\w.\- ]/g, '').slice(0, 30) || staffAccount();
      if (!pcPassword) return resolve({ error: 'The Windows staff account password is not set on the server. An admin sets it in the manager console: Setup > Permissions > Staff desktop.' });
      const script = `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
$u=$env:CAFE_A; $p=$env:CAFE_PW
try {
  $acc = Get-LocalUser -Name $u -ErrorAction SilentlyContinue
  if (-not $acc) { $names = (Get-LocalUser | Where-Object Enabled | ForEach-Object Name) -join ', '; Write-Output "NOACCOUNT:There is no Windows account named '$u' on this PC. Accounts here: $names. Run windows\\install-customer-pc.ps1 again to create it, or type an existing administrator account."; exit 2 }
  if (-not $acc.Enabled) { Write-Output "DISABLED:The Windows account '$u' is disabled."; exit 2 }
  Add-Type -AssemblyName System.DirectoryServices.AccountManagement
  $ctx = New-Object System.DirectoryServices.AccountManagement.PrincipalContext('Machine')
  $valid = $false; try { $valid = $ctx.ValidateCredentials($u, $p) } catch {}
  $adm = Get-LocalGroupMember -SID S-1-5-32-544 -ErrorAction SilentlyContinue | Where-Object { $_.Name -like "*\\$u" }
  if (-not $adm) { Write-Output "NOTADMIN:'$u' is not in the Administrators group on this PC."; exit 2 }
  $c = New-Object System.Management.Automation.PSCredential(".\\$u", (ConvertTo-SecureString $p -AsPlainText -Force))
  try { Start-Process -FilePath explorer.exe -Credential $c -LoadUserProfile -WorkingDirectory $env:SystemRoot }
  catch {
    $m = $_.Exception.Message
    if (-not $valid -and $m -match 'incorrect|password|logon') { Write-Output "BADPASS:Windows rejected the saved password for '$u' on this PC. Make the password in the manager console (Setup > Permissions) the same as the Windows account's password, or run install-customer-pc.ps1 again."; exit 2 }
    Write-Output ('FAIL:' + $m); exit 1
  }
} catch { Write-Output ('FAIL:' + $_.Exception.Message); exit 1 }`;
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, env: { ...process.env, CAFE_A: acct, CAFE_PW: pcPassword } });
      let out = ''; p.stdout.on('data', (d) => { out += d; }); let err = ''; p.stderr.on('data', (d) => { err += d; });
      let timedOut = false; const t = setTimeout(() => { timedOut = true; try { p.kill(); } catch (e) {} }, 60000);
      p.on('error', (e) => { clearTimeout(t); resolve({ error: e.message }); });
      p.on('close', (code) => {
        clearTimeout(t);
        if (code === 0) { try { fs.writeFileSync(staffFlag, '1'); } catch (e) {} admintools.setCred({ user: '.\\' + acct, pass: pcPassword }); staffUserNow = acct; return resolve({ ok: true }); }
        const line = out.split('\n').map((x) => x.trim()).filter((x) => /^(NOACCOUNT|DISABLED|BADPASS|NOTADMIN|FAIL):/.test(x)).pop() || '';
        const m = /^(NOACCOUNT|DISABLED|BADPASS|NOTADMIN|FAIL):(.*)$/.exec(line);
        const plainErr = err.split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('#< CLIXML') && !x.startsWith('<Objs')).join(' ').slice(0, 300);
        try { fs.appendFileSync(path.join(cfgDir, 'client-log.txt'), new Date().toISOString() + ' staff desktop exit ' + code + ': ' + line + ' | ' + plainErr + ' | ' + out.slice(0, 300) + '\n'); } catch (e) {}
        resolve({ error: m ? (m[1] === 'FAIL' ?  'Windows could not start the desktop: ' + m[2] + ' (is the "Secondary Logon" service running?)' : m[2]) : (timedOut ? 'Windows took too long to answer (over 60 seconds). Try again; the first run loads PowerShell modules.' : 'Could not start the desktop (exit ' + code + ')' + (plainErr ? ': ' + plainErr : '. Details are in client-log.txt next to the client.')) });
      });
      return;
    }
    const sw = spawn('dm-tool', ['switch-to-greeter'], { stdio: 'ignore' });
    sw.on('error', () => resolve({ error: 'dm-tool (LightDM) was not found. Staff mode on Linux needs the LightDM setup from linux/install-customer-pc.sh.' }));
    sw.on('close', (code) => { if (code === 0) { try { fs.unlinkSync(returnFlag); } catch (e) {} resolve({ ok: true }); } else resolve({ error: 'Could not switch to the login screen (dm-tool exit ' + code + ').' }); });
  });
}
function stopDesktop() {
  try { fs.unlinkSync(staffFlag); } catch (e) {}
  admintools.setCred(null);
  if (cfg.dev) return;
  if (process.platform === 'win32') { try { spawnSync('taskkill', ['/F', '/T', '/FI', 'USERNAME eq ' + (process.env.COMPUTERNAME || os.hostname()) + '\\' + (staffUserNow || staffAccount())], { windowsHide: true, timeout: 15000 }); } catch (e) {} }
  else { try { spawn('dm-tool', ['switch-to-user', os.userInfo().username, 'cafe'], { stdio: 'ignore', detached: true }).unref(); } catch (e) {} }
}
function enterAdmin(user, token) {
  adminActive = true; adminToken = token; adminUser = user;
  globalShortcut.unregisterAll(); showBanner('off');
  if (lockWin) lockWin.hide(); if (widgetWin) widgetWin.hide(); if (desktopWin) desktopWin.hide();
  const prefs = { preload: path.join(__dirname, 'adminpreload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: false };
  const b = screen.getPrimaryDisplay().bounds, w = 560, h = 46;
  staffBar = new BrowserWindow({ icon: ICON, width: w, height: h, x: b.x + Math.round((b.width - w) / 2), y: b.y + 6, frame: false, alwaysOnTop: true, resizable: false, skipTaskbar: true, show: false, backgroundColor: '#15181b', webPreferences: prefs });
  staffBar.setAlwaysOnTop(true, 'floating'); harden(staffBar);
  staffBar.loadFile(path.join(__dirname, 'staffbar.html'), { query: { who: user } });
  staffBar.once('ready-to-show', () => { if (staffBar && !staffBar.isDestroyed()) staffBar.show(); });
  if (process.platform !== 'win32' && !cfg.dev) returnTimer = setInterval(() => { if (fs.existsSync(returnFlag)) { try { fs.unlinkSync(returnFlag); } catch (e) {} leaveAdmin(); } }, 1000);
}
function openTools() {
  if (toolsWin && !toolsWin.isDestroyed()) { toolsWin.show(); toolsWin.focus(); return; }
  const prefs = { preload: path.join(__dirname, 'adminpreload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: false };
  toolsWin = new BrowserWindow({ icon: ICON, width: 1040, height: 740, show: false, backgroundColor: '#111315', title: 'Cafe tools', webPreferences: prefs });
  toolsWin.setMenuBarVisibility(false); harden(toolsWin);
  toolsWin.loadFile(path.join(__dirname, 'admin.html'));
  toolsWin.once('ready-to-show', () => { if (toolsWin && !toolsWin.isDestroyed()) { toolsWin.show(); toolsWin.focus(); } });
  toolsWin.on('closed', () => { toolsWin = null; });
}
function leaveAdmin() {
  if (!adminActive) return;
  adminActive = false; adminToken = ''; adminUser = ''; clearInterval(returnTimer); returnTimer = null;
  for (const w of [staffBar, toolsWin]) if (w && !w.isDestroyed()) w.destroy();
  staffBar = toolsWin = null;
  stopDesktop();
  try { sock.emit('admin:exit', {}, () => {}); } catch (e) {}
  registerShortcuts(); applyView();
}
ipcMain.handle('admin-login', (e, d) => new Promise((resolve) => {
  if (e.sender !== (lockWin && lockWin.webContents)) return resolve({ error: 'Not allowed' });
  if (!connected) return resolve({ error: 'Not connected to the server. Staff sign-in needs the cafe server.' });
  if (session || adminActive) return resolve({ error: 'Not available right now' });
  sock.emit('admin:enter', { username: d && d.username, password: d && d.password }, async (r) => {
    if (!r || r.error) return resolve({ error: 'Server: ' + ((r && r.error) || 'No response') });
    const st = await startDesktop(String((r.pc && r.pc.pass) || ''), r.pc && r.pc.user);
    if (st.error) { sock.emit('admin:exit', {}, () => {}); return resolve({ error: 'This PC: ' + st.error }); }
    enterAdmin(r.operator, r.adminToken); resolve({ ok: true });
  });
}));
const guardAdmin = (name, fn) => ipcMain.handle('admin:' + name, async (e, ...a) => { if (!fromAdmin(e)) throw new Error('Not allowed'); return fn(...a); });
guardAdmin('info', () => ({
  host: cfg.hostName, operator: adminUser, server: serverUrls()[urlIdx % serverUrls().length] || cfg.server, connected, windows: process.platform === 'win32',
  os: `${os.type()} ${os.release()} (${os.arch()})`, addresses: netInfo().map((n) => n.ip + ' / ' + n.mask), uptime: Math.round(os.uptime() / 3600 * 10) / 10 + ' h', version: app.getVersion()
}));
guardAdmin('open-tools', () => { openTools(); return true; });
guardAdmin('tools', () => admintools.toolList());
guardAdmin('tool', (id) => { adminLog('tool', id); return admintools.launchTool(String(id)); });
guardAdmin('search', (q) => admintools.search(String(q || '')));
guardAdmin('install', async (id) => { adminLog('install', id); return admintools.install(String(id || '')); });
guardAdmin('refresh', () => { adminLog('apt-update', ''); return admintools.refreshLists(); });
guardAdmin('run', (cmd) => { adminLog('command', String(cmd || '').slice(0, 200)); return admintools.runCommand(cmd); });
guardAdmin('download', (url) => { adminLog('download', url); return admintools.download(String(url || '')); });
guardAdmin('run-downloaded', (t) => { adminLog('run-installer', t); return admintools.runDownloaded(String(t || '')); });
guardAdmin('power', (k) => { adminLog('power', k); if (cfg.dev) return true; admintools.power(k === 'restart' ? 'restart' : 'shutdown'); return true; });
guardAdmin('exit', () => { leaveAdmin(); return true; });

ipcMain.handle('login', (_e, d) => new Promise((resolve) => {
  if (!connected) return resolve({ error: 'Not connected to the server' });
  sock.emit('login', { username: d && d.username, password: d && d.password, accepted: !!(d && d.accepted) }, (r) => { if (r && r.error) loginError = r.error; resolve(r || { error: 'No response' }); });
}));
ipcMain.handle('focus-desktop', () => { if (desktopWin) { desktopWin.show(); desktopWin.focus(); desktopWin.webContents.send('desktop-focus'); } return true; });
ipcMain.handle('logout', () => new Promise((res) => sock.emit('logout', {}, res)));
ipcMain.handle('order', (_e, items, paymentMethod) => new Promise((res) => sock.emit('order', { items, paymentMethod }, res)));
ipcMain.handle('topup', (_e, amount) => new Promise((res) => sock.emit('topup', { amount }, res)));
// Files uploaded in the console (Setup > Apps > Files): fetched once into a cache, then opened, run, or unzipped and opened.
const filesCache = () => path.join(app.getPath('userData'), 'files');
function downloadFile(fid, dest, asTar) {
  return new Promise((resolve, reject) => {
    const u = new URL(serverUrls()[urlIdx % serverUrls().length] + '/api/client-files/' + fid), lib = u.protocol === 'https:' ? require('https') : require('http');
    const opts = { headers: { 'x-host-token': readToken(), 'x-host-name': cfg.hostName } };
    if (u.protocol === 'https:') { try { opts.ca = fs.readFileSync(path.isAbsolute(cfg.caFile) ? cfg.caFile : path.join(cfgDir, cfg.caFile)); } catch (e) {} opts.checkServerIdentity = () => undefined; }
    const req = lib.get(u, opts, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('The server refused the file (' + res.statusCode + ')')); }
      if (asTar) {   // game folders arrive as a tar stream and are unpacked as they come (tar.exe on Windows 10+, tar on Linux)
        const t = spawn('tar', ['-xf', '-', '-C', dest], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] }); let err = '';
        t.stderr.on('data', (d) => { err += d; }); t.on('error', (e) => reject(new Error('tar is missing on this PC: ' + e.message)));
        t.on('close', (code) => (code ? reject(new Error('Could not unpack the folder: ' + err.trim().slice(0, 200))) : resolve('')));
        res.pipe(t.stdin); res.on('error', reject); t.stdin.on('error', () => {}); return;
      }
      const want = String(res.headers['x-file-sha256'] || ''), h = require('crypto').createHash('sha256'), tmp = dest + '.part', out = fs.createWriteStream(tmp);
      res.on('data', (c) => h.update(c)); res.pipe(out);
      out.on('finish', () => { if (want && h.digest('hex') !== want) { fs.unlink(tmp, () => {}); return reject(new Error('The download was damaged. Try again.')); } fs.renameSync(tmp, dest); resolve(want); });
      out.on('error', reject); res.on('error', reject);
    });
    req.on('error', reject); req.setTimeout(60000, () => req.destroy(new Error('Download timed out')));
  });
}
const runChild = (cmd, args, cwd) => { const c = spawn(cmd, args, { detached: true, stdio: 'ignore', cwd, shell: false }); c.on('error', () => send(desktopWin, 'toast', 'Could not open it')); c.unref(); };
async function openUploaded(a) {
  const fid = +String(a.exe).slice(5), dir = path.join(filesCache(), String(fid));
  send(desktopWin, 'toast', `Getting ${a.name}...`);
  fs.mkdirSync(dir, { recursive: true });
  const meta = path.join(dir, 'meta.json');
  const m = await new Promise((res) => sock.emit('files:meta', { id: fid }, res));    // kind + version so a changed file is fetched again
  if (!m || m.error) throw new Error((m && m.error) || 'File not found');
  const fname = String(m.name).replace(/[\\/:*?"<>|]/g, '_'), file = path.join(dir, fname), out = path.join(dir, 'unpacked');
  let have = ''; try { have = JSON.parse(fs.readFileSync(meta, 'utf8')).ver || ''; } catch (e) {}
  const ready = m.kind === 'dir' ? fs.existsSync(out) : fs.existsSync(file);
  if (have !== m.ver || !ready) {
    const free = fs.statfsSync ? (() => { try { const s = fs.statfsSync(dir); return Number(s.bavail) * Number(s.bsize); } catch (e) { return Infinity; } })() : Infinity;
    if (m.size && m.size * (m.kind === 'dir' ? 1.05 : 1.0) > free) throw new Error(`Not enough free disk space on this PC (${(m.size / 1073741824).toFixed(1)} GB needed)`);
    for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
    if (m.kind === 'dir') { fs.mkdirSync(out, { recursive: true }); await downloadFile(fid, out, true); }
    else await downloadFile(fid, file, false);
    fs.writeFileSync(meta, JSON.stringify({ ver: m.ver }));
  }
  const rel = String(a.args || '').trim().replace(/^[\\/]+/, '');
  const runInside = (base) => { const t = path.resolve(base, rel); if (!t.startsWith(base)) throw new Error('Bad start file'); runChild(t, [], path.dirname(t)); };
  if (m.kind === 'dir') { if (rel) runInside(out); else await shell.openPath(out); return; }
  const ext = path.extname(fname).toLowerCase();
  if (ext === '.zip') {
    const zout = path.join(dir, 'unzipped');
    if (!fs.existsSync(zout)) {
      fs.mkdirSync(zout, { recursive: true });
      const r = process.platform === 'win32'
        ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath $env:CAFE_Z -DestinationPath $env:CAFE_O -Force'], { windowsHide: true, timeout: 3600000, env: { ...process.env, CAFE_Z: file, CAFE_O: zout } })
        : spawnSync('unzip', ['-o', '-q', file, '-d', zout], { timeout: 3600000 });
      if (r.status) { fs.rmSync(zout, { recursive: true, force: true }); throw new Error('Could not unzip it' + (process.platform === 'win32' ? '' : ' (install the unzip package on this PC)')); }
    }
    if (rel) runInside(zout); else await shell.openPath(zout);
  } else if (['.exe', '.msi', '.bat', '.cmd', '.com', '.lnk'].includes(ext)) {
    if (process.platform === 'win32') runChild('cmd.exe', ['/c', 'start', '""', file], dir); else await shell.openPath(file);
  } else if (['.appimage', '.sh', '.run'].includes(ext)) { fs.chmodSync(file, 0o755); runChild(file, [], dir); }
  else await shell.openPath(file);
}
ipcMain.handle('launch', (_e, id) => {
  const a = info.apps.find((x) => x.id === id); if (!a) return false;      // only programs the owner configured can start
  if (isUrl(a.exe)) { shell.openExternal(a.exe); return true; }
  if (/^file:\d+$/.test(a.exe)) { openUploaded(a).catch((e) => send(desktopWin, 'toast', 'Could not open ' + a.name + ': ' + e.message)); return true; }
  try {
    const child = spawn(a.exe, a.args ? a.args.split(' ') : [], { detached: true, stdio: 'ignore', shell: false });
    child.on('error', () => send(desktopWin, 'toast', `Could not open ${a.name}`));
    child.unref(); return true;
  } catch (e) { return false; }
});

const lock = app.requestSingleInstanceLock();
if (!lock) app.quit();
app.whenReady().then(() => {
  createWindows(); connect();
  registerShortcuts();
  if (cfg.allowExit) globalShortcut.register('CommandOrControl+Alt+Shift+Q', () => { app.isQuitting = true; app.quit(); });
});
// log the customer out after N idle minutes (set on the server: Setup > Settings > idle logout minutes)
setInterval(() => {
  if (!session || session.free || !idleMin || !connected) return;
  if (powerMonitor.getSystemIdleTime() >= idleMin * 60) sock.emit('logout', {}, () => {});
}, 15000);
app.on('window-all-closed', () => {});
