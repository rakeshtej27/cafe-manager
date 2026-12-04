// What staff can do from the admin panel on the PC itself: open system tools, install software, run commands.
// Everything that changes the PC runs with the operating system's own elevation (UAC on Windows, polkit on Linux),
// so the OS asks for an administrator password. This module never stores or sees it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const WIN = process.platform === 'win32';
const OUT_MAX = 20000;
const safeQuery = (q) => /^[\w .+-]{1,60}$/.test(q || '');
const safePkg = (p) => /^[A-Za-z0-9][\w.+:-]{0,100}$/.test(p || '');

// ---- output parsers (pure, unit-tested) ----
function parseWingetSearch(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const h = lines.findIndex((l) => /^Name\s+Id\s+Version/.test(l));
  if (h < 0) return [];
  const iId = lines[h].indexOf('Id'), iVer = lines[h].indexOf('Version');
  const out = [];
  for (const l of lines.slice(h + 2)) {
    if (!l.trim() || l.length <= iId) continue;
    const name = l.slice(0, iId).trim(), id = l.slice(iId, iVer).trim(), version = l.slice(iVer).trim().split(/\s+/)[0] || '';
    if (name && safePkg(id)) out.push({ id, name, version });
    if (out.length >= 40) break;
  }
  return out;
}
function parseAptSearch(text) {
  const out = [];
  for (const l of String(text || '').split('\n')) {
    const m = /^([a-z0-9][a-z0-9.+-]+) - (.*)$/.exec(l.trim());
    if (m) out.push({ id: m[1], name: m[1], version: '', desc: m[2].slice(0, 120) });
    if (out.length >= 40) break;
  }
  return out;
}

// ---- helpers ----
const b64 = (s) => Buffer.from(s, 'utf16le').toString('base64');
const psq = (s) => "'" + String(s).replace(/'/g, "''") + "'";
// Windows: with the staff desktop open we hold the local administrator's credential in memory and launch as that account (no prompts).
// Without it (tools opened outside staff mode) Windows asks through UAC instead.
let CRED = null;
const setCred = (c) => { CRED = c || null; };
const credLine = '$c = New-Object System.Management.Automation.PSCredential($env:CAFE_U, (ConvertTo-SecureString $env:CAFE_PW -AsPlainText -Force))\n';
function runPS(script) {
  const env = CRED ? { ...process.env, CAFE_U: CRED.user, CAFE_PW: CRED.pass } : process.env;
  spawn('powershell.exe', ['-NoProfile', '-EncodedCommand', b64(script)], { detached: true, stdio: 'ignore', windowsHide: true, env }).unref();
}
function winElevated(script, { keepOpen = true } = {}) {
  const inner = script + (keepOpen ? "\nWrite-Host ''; Read-Host 'Finished. Press Enter to close this window'" : '');
  const args = `'-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${b64(inner)}'`;
  runPS(CRED ? credLine + `Start-Process -FilePath powershell.exe -Credential $c -LoadUserProfile -ArgumentList ${args}` : `Start-Process -FilePath powershell.exe -Verb RunAs -ArgumentList ${args}`);
}
function winStartElevated(file, args) {
  const a = args && args.length ? ` -ArgumentList ${args.map(psq).join(',')}` : '';
  runPS(CRED ? credLine + `Start-Process -FilePath ${psq(file)}${a} -Credential $c -LoadUserProfile` : `Start-Process -FilePath ${psq(file)}${a} -Verb RunAs`);
}
const which = (cmd) => { for (const d of (process.env.PATH || '').split(path.delimiter)) { const f = path.join(d, cmd); try { if (fs.statSync(f).isFile()) return f; } catch (e) {} } return null; };
const firstOf = (list) => list.find((c) => which(c)) || null;
const TERMS = ['x-terminal-emulator', 'xterm', 'lxterminal', 'xfce4-terminal', 'gnome-terminal', 'konsole', 'mate-terminal'];
const FILEMGRS = ['pcmanfm', 'thunar', 'nautilus', 'nemo', 'dolphin', 'caja'];
function termCmd(term, inner) { return /gnome-terminal|xfce4-terminal|mate-terminal/.test(term) ? [term, '--', ...inner] : [term, '-e', ...inner]; }
function nixElevated(argv) { spawn('pkexec', ['env', 'DISPLAY=' + (process.env.DISPLAY || ':0'), 'XAUTHORITY=' + (process.env.XAUTHORITY || path.join(os.homedir(), '.Xauthority')), ...argv], { detached: true, stdio: 'ignore' }).unref(); }
function nixPlain(argv) { spawn(argv[0], argv.slice(1), { detached: true, stdio: 'ignore' }).unref(); }

// ---- tool list shown in the panel ----
const WIN_TOOLS = [
  ['powershell', 'PowerShell', 'Administrator console'], ['cmd', 'Command Prompt', 'Administrator console'], ['explorer', 'File Explorer', 'Browse every drive'],
  ['taskmgr', 'Task Manager', 'Processes and performance'], ['services', 'Services', 'services.msc'], ['devmgmt', 'Device Manager', 'Drivers and hardware'],
  ['compmgmt', 'Computer Management', 'Users, disks, event log'], ['control', 'Control Panel', 'Classic settings'], ['netconn', 'Network connections', 'Adapters, IP address'],
  ['regedit', 'Registry Editor', 'Advanced'], ['appwiz', 'Programs and features', 'Uninstall software'], ['settings', 'Windows Settings', 'Updates, display, accounts']
];
const NIX_TOOLS = [
  ['term', 'Terminal', 'Normal user'], ['rootterm', 'Root terminal', 'Asks for an administrator password'], ['files', 'File manager', 'Normal user'], ['rootfiles', 'File manager (root)', 'Asks for an administrator password'],
  ['top', 'Process monitor', 'top in a terminal'], ['netedit', 'Network settings', 'NetworkManager editor, if installed']
];
const toolList = () => (WIN ? WIN_TOOLS : NIX_TOOLS).map(([id, label, hint]) => ({ id, label, hint }));

function launchTool(id) {
  if (WIN) {
    const m = {
      powershell: ['powershell.exe', ['-NoExit']], cmd: ['cmd.exe', []], explorer: ['explorer.exe', ['C:\\']], taskmgr: ['taskmgr.exe', []],
      services: ['mmc.exe', ['services.msc']], devmgmt: ['mmc.exe', ['devmgmt.msc']], compmgmt: ['mmc.exe', ['compmgmt.msc']], control: ['control.exe', []],
      netconn: ['control.exe', ['ncpa.cpl']], regedit: ['regedit.exe', []], appwiz: ['control.exe', ['appwiz.cpl']], settings: ['explorer.exe', ['ms-settings:']]
    }[id];
    if (!m) throw new Error('Unknown tool');
    winStartElevated(m[0], m[1]); return CRED ? 'Opened as the administrator account.' : 'Windows will ask for an administrator account. Enter its password to continue.';
  }
  const term = firstOf(TERMS), fm = firstOf(FILEMGRS);
  switch (id) {
    case 'term': if (!term) throw new Error('No terminal program is installed (try: apt install xterm)'); nixPlain([term]); break;
    case 'rootterm': if (!term) throw new Error('No terminal program is installed (try: apt install xterm)'); nixElevated([term]); break;
    case 'files': if (!fm) throw new Error('No file manager is installed (try: apt install pcmanfm)'); nixPlain([fm]); break;
    case 'rootfiles': if (!fm) throw new Error('No file manager is installed (try: apt install pcmanfm)'); nixElevated([fm]); break;
    case 'top': if (!term) throw new Error('No terminal program is installed'); nixPlain(termCmd(term, ['top'])); break;
    case 'netedit': if (!which('nm-connection-editor')) throw new Error('nm-connection-editor is not installed (apt install network-manager-gnome)'); nixPlain(['nm-connection-editor']); break;
    default: throw new Error('Unknown tool');
  }
  return 'Opened.';
}

function collect(cmd, args, ms = 60000) {
  return new Promise((resolve) => {
    let out = ''; let done = false;
    const p = spawn(cmd, args, { windowsHide: true });
    const add = (d) => { out += d; if (out.length > OUT_MAX) out = out.slice(-OUT_MAX); };
    p.stdout.on('data', add); p.stderr.on('data', add);
    const t = setTimeout(() => { if (!done) { try { p.kill(); } catch (e) {} out += '\n[stopped after ' + ms / 1000 + ' s]'; } }, ms);
    p.on('error', (e) => { done = true; clearTimeout(t); resolve({ code: -1, out: e.message }); });
    p.on('close', (code) => { done = true; clearTimeout(t); resolve({ code, out }); });
  });
}

async function search(q) {
  if (!safeQuery(q)) throw new Error('Search for letters and numbers only');
  if (WIN) {
    const r = await collect('winget', ['search', q, '--accept-source-agreements'], 45000);
    if (r.code === -1) throw new Error('winget is not available on this PC (Windows 10 1809+ with App Installer). Use "Download and install" instead.');
    return parseWingetSearch(r.out);
  }
  const r = await collect('apt-cache', ['search', '--names-only', q], 30000);
  return parseAptSearch(r.out);
}
async function install(id) {
  if (!safePkg(id)) throw new Error('Bad package name');
  if (WIN) {
    winElevated(`winget install --id ${psq(id)} -e --silent --accept-package-agreements --accept-source-agreements`);
    return { text: 'An administrator PowerShell window opened (Windows asks for the administrator password first). The install progress shows there.' };
  }
  const r = await collect('pkexec', ['env', 'DEBIAN_FRONTEND=noninteractive', 'apt-get', 'install', '-y', id], 600000);
  return { text: r.out || '(no output)', code: r.code };
}
async function refreshLists() {
  if (WIN) return { text: 'Not needed on Windows.' };
  const r = await collect('pkexec', ['apt-get', 'update'], 300000); return { text: r.out, code: r.code };
}
async function runCommand(cmdline) {
  cmdline = String(cmdline || '').slice(0, 2000);
  if (!cmdline.trim()) throw new Error('Type a command first');
  if (WIN) { winElevated(cmdline); return { text: 'Running in an administrator PowerShell window.' }; }
  const r = await collect('pkexec', ['bash', '-lc', cmdline], 120000);
  return { text: r.out || '(no output)', code: r.code };
}

// download an installer over HTTPS into a temp folder and report its SHA-256; running it is a second, explicit step
const downloads = new Map();     // token -> file
function download(url) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(url); } catch (e) { return reject(new Error('That is not a web address')); }
    if (u.protocol !== 'https:') return reject(new Error('Only https:// addresses are allowed'));
    const go = (target, hops) => {
      https.get(target, { headers: { 'User-Agent': 'CafeClient' } }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops < 5) { res.resume(); const n = new URL(res.headers.location, target); if (n.protocol !== 'https:') return reject(new Error('Redirected to a non-https address')); return go(n, hops + 1); }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error('Download failed: HTTP ' + res.statusCode)); }
        const base = (path.basename(decodeURIComponent(target.pathname)) || 'download').replace(/[^\w.+-]/g, '_').slice(0, 80);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-dl-')); const file = path.join(dir, base);
        const h = crypto.createHash('sha256'); let size = 0;
        const w = fs.createWriteStream(file);
        res.on('data', (d) => { h.update(d); size += d.length; if (size > 3e9) { res.destroy(new Error('File is larger than 3 GB')); } });
        res.pipe(w);
        w.on('finish', () => { const token = crypto.randomBytes(8).toString('hex'); downloads.set(token, file); resolve({ token, name: base, size, sha256: h.digest('hex') }); });
        res.on('error', reject); w.on('error', reject);
      }).on('error', reject);
    };
    go(u, 0);
  });
}
async function runDownloaded(token) {
  const f = downloads.get(token); if (!f || !fs.existsSync(f)) throw new Error('Download not found. Download it again.');
  const ext = path.extname(f).toLowerCase();
  if (WIN) {
    if (ext === '.msi') winStartElevated('msiexec.exe', ['/i', f]);
    else if (['.exe', '.msix', '.appx', '.bat', '.cmd', '.ps1'].includes(ext)) winStartElevated(ext === '.ps1' ? 'powershell.exe' : f, ext === '.ps1' ? ['-ExecutionPolicy', 'Bypass', '-File', f] : []);
    else throw new Error('Not an installer file type (' + ext + ')');
    return { text: 'Windows will ask for an administrator account, then the installer starts.' };
  }
  if (ext === '.deb') { const r = await collect('pkexec', ['env', 'DEBIAN_FRONTEND=noninteractive', 'apt-get', 'install', '-y', f], 600000); return { text: r.out, code: r.code }; }
  if (ext === '.appimage') { fs.chmodSync(f, 0o755); nixPlain([f]); return { text: 'Started.' }; }
  throw new Error('On Linux only .deb and .AppImage files can be run from here');
}

function power(kind) {
  if (WIN) spawn('shutdown', kind === 'restart' ? ['/r', '/t', '3'] : ['/s', '/t', '3'], { detached: true, stdio: 'ignore' }).unref();
  else spawn('systemctl', [kind === 'restart' ? 'reboot' : 'poweroff'], { detached: true, stdio: 'ignore' }).unref();
}

module.exports = { setCred, parseWingetSearch, parseAptSearch, toolList, launchTool, search, install, refreshLists, runCommand, download, runDownloaded, power, safeQuery, safePkg };
