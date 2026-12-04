// Server control panel: starts/stops the cafe server, shows its address and enrollment key,
// opens the manager console in its own window (with the order alarm), makes HTTPS certificates, backs up.
const { app, BrowserWindow, ipcMain, dialog, clipboard, shell } = require('electron');
const ICON = require('path').join(__dirname, '..', 'build-assets', 'icon.png');
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const NODE = process.platform === 'win32' ? 'node.exe' : 'node';   // system Node: the database module is built for it, not for Electron
const cfgFile = () => path.join(app.getPath('userData'), 'admin.json');
let cfg = { port: 3000, autoStartServer: true };
try { Object.assign(cfg, JSON.parse(fs.readFileSync(cfgFile(), 'utf8'))); } catch (e) {}
const saveCfg = () => { try { fs.mkdirSync(path.dirname(cfgFile()), { recursive: true }); fs.writeFileSync(cfgFile(), JSON.stringify(cfg)); } catch (e) {} };

let win, consoleWin, proc = null, state = 'stopped', scheme = 'http', enrollKey = '', logs = [], quitting = false;

const log = (t) => { for (const l of String(t).split(/\r?\n/)) if (l.trim()) logs.push(new Date().toLocaleTimeString() + '  ' + l); if (logs.length > 400) logs = logs.slice(-400); push(); };
const hasCert = () => fs.existsSync(path.join(ROOT, 'certs', 'server.key')) && fs.existsSync(path.join(ROOT, 'certs', 'server.crt'));
function lanIps() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const n of list || []) if (n.family === 'IPv4' && !n.internal) out.push(n.address);
  return out;
}
function status() {
  return { state, scheme, port: cfg.port, enrollKey, logs, https: hasCert(), autoStartServer: cfg.autoStartServer,
    login: app.getLoginItemSettings().openAtLogin, urls: ['localhost', ...lanIps()].map((h) => `${scheme}://${h}:${cfg.port}`), host: os.hostname() };
}
function push() { if (win && !win.isDestroyed()) win.webContents.send('status', status()); }
const envWithOpenssl = () => {
  const extra = process.platform === 'win32' ? ['C:\\Program Files\\OpenSSL-Win64\\bin', 'C:\\Program Files\\Git\\usr\\bin', 'C:\\Program Files\\OpenSSL\\bin'] : [];
  return { ...process.env, PATH: [process.env.PATH, ...extra].join(path.delimiter) };
};

function startServer() {
  if (proc) return;
  state = 'starting'; logs = []; push();
  try {
    proc = spawn(NODE, [path.join(ROOT, 'server', 'index.js')], { cwd: ROOT, env: { ...process.env, PORT: String(cfg.port) }, windowsHide: true });
  } catch (e) { state = 'error'; log('Could not start: ' + e.message); return; }
  proc.on('error', (e) => { state = 'error'; proc = null; log(/ENOENT/.test(e.message) ? 'Node.js was not found. Install Node.js 22 LTS from nodejs.org and reopen this app.' : 'Server error: ' + e.message); });
  const onData = (d) => {
    const t = String(d); log(t);
    let m = t.match(/listening on (https?):\/\//); if (m) { scheme = m[1]; state = 'running'; }
    m = t.match(/enrollment key:\s*(\w+)/i); if (m) enrollKey = m[1];
    push();
  };
  proc.stdout.on('data', onData); proc.stderr.on('data', onData);
  proc.on('exit', (code) => { proc = null; if (state !== 'error') state = 'stopped'; log(`Server stopped (code ${code}).`); });
}
function stopServer() {
  return new Promise((resolve) => {
    if (!proc) return resolve();
    const p = proc; p.once('exit', () => resolve());
    if (process.platform === 'win32') spawn('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' }); else p.kill('SIGTERM');
    setTimeout(resolve, 4000);
  });
}
function runNode(args, label) {
  return new Promise((resolve) => {
    let out = '';
    const c = spawn(NODE, args, { cwd: ROOT, env: envWithOpenssl(), windowsHide: true });
    c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d));
    c.on('error', (e) => resolve({ ok: false, text: e.message }));
    c.on('exit', (code) => { log(`${label}: ${out.trim() || 'done'}`); resolve({ ok: code === 0, text: out.trim() }); });
  });
}

function openConsole() {
  if (consoleWin && !consoleWin.isDestroyed()) { consoleWin.show(); return consoleWin.focus(); }
  // autoplay allowed so the new-order alarm can ring without a click
  consoleWin = new BrowserWindow({ icon: ICON, width: 1300, height: 820, title: 'Cafe Manager Console', webPreferences: { autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false } });
  consoleWin.setMenuBarVisibility(false);
  consoleWin.loadURL(`${scheme}://localhost:${cfg.port}`);
}
// the server's own certificate is self-signed: trust it only for this machine
app.on('certificate-error', (e, _wc, url, _err, _cert, cb) => {
  try { const h = new URL(url).hostname; if (h === 'localhost' || h === '127.0.0.1') { e.preventDefault(); return cb(true); } } catch (x) {}
  cb(false);
});

ipcMain.handle('status', () => status());
ipcMain.handle('start', () => { startServer(); return true; });
ipcMain.handle('stop', async () => { await stopServer(); push(); return true; });
ipcMain.handle('restart', async () => { await stopServer(); startServer(); return true; });
ipcMain.handle('open-console', () => { if (state !== 'running') return false; openConsole(); return true; });
ipcMain.handle('copy', (_e, t) => { clipboard.writeText(String(t)); return true; });
ipcMain.handle('make-cert', async () => {
  const names = ['localhost', os.hostname(), ...lanIps()];
  const r = await runNode([path.join(ROOT, 'scripts', 'make-cert.js'), ...names], 'Certificate');
  if (r.ok) log('HTTPS certificate created. Restart the server to use it. Copy certs\\server.crt to each PC as client\\ca.pem.');
  else log('Certificate failed. OpenSSL is needed: winget install ShiningLight.OpenSSL.Light');
  push(); return r;
});
ipcMain.handle('backup', async () => {
  const r = await runNode(['-e', "require('./server/backup').runBackup().then(f=>console.log('Backup saved: '+f))"], 'Backup');
  return r;
});
ipcMain.handle('open-folder', (_e, what) => { shell.openPath(what === 'backups' ? path.join(ROOT, 'backups') : what === 'certs' ? path.join(ROOT, 'certs') : ROOT); return true; });
ipcMain.handle('set', (_e, k, v) => {
  if (k === 'autoStartServer') cfg.autoStartServer = !!v;
  if (k === 'login') app.setLoginItemSettings({ openAtLogin: !!v });
  if (k === 'port') { const n = +v; if (n >= 1024 && n <= 65535) cfg.port = n; }
  saveCfg(); push(); return true;
});

if (!app.requestSingleInstanceLock()) app.quit();
app.whenReady().then(() => {
  win = new BrowserWindow({ icon: ICON, width: 880, height: 700, minWidth: 640, title: 'Cafe Server', backgroundColor: '#0e1116',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true } });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.on('did-finish-load', () => { push(); if (cfg.autoStartServer) startServer(); });
  win.on('close', async (e) => {
    if (quitting || state === 'stopped') return;
    e.preventDefault();
    const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Stop server and exit', 'Minimize', 'Cancel'], defaultId: 1, cancelId: 2,
      title: 'Cafe Server', message: 'The server is still running.', detail: 'If you stop it, customer PCs will lose their sessions after the grace period.' });
    if (r.response === 0) { quitting = true; await stopServer(); app.quit(); } else if (r.response === 1) win.minimize();
  });
});
app.on('before-quit', () => { quitting = true; if (proc) { try { proc.kill(); } catch (e) {} } });
app.on('window-all-closed', () => app.quit());
