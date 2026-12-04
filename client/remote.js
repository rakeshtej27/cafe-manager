// Remote support helpers: capture the screen, and (admin only, while the customer sees a banner) send mouse and keyboard input.
// Input goes through a small helper process so no native module is needed: PowerShell on Windows, xdotool on Linux.
const { spawn } = require('child_process');
const { desktopCapturer, screen } = require('electron');
const os = require('os');

async function screenshot(width) {
  const d = screen.getPrimaryDisplay(), sf = d.scaleFactor || 1;
  const w = Math.min(Math.max(Math.round(width) || 960, 320), 1600), h = Math.round(w * d.bounds.height / d.bounds.width);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: w, height: h } });
  const src = sources.find((s) => String(s.display_id) === String(d.id)) || sources[0];
  if (!src || src.thumbnail.isEmpty()) throw new Error('Could not capture the screen (on Linux Wayland, log in with an X11 session)');
  const sz = src.thumbnail.getSize();
  return { image: 'data:image/jpeg;base64,' + src.thumbnail.toJPEG(60).toString('base64'), width: sz.width, height: sz.height, screen: { w: Math.round(d.bounds.width * sf), h: Math.round(d.bounds.height * sf) } };
}

let cpuPrev = null;
function stats() {
  const cpus = os.cpus(); let idle = 0, total = 0;
  for (const c of cpus) { for (const k in c.times) total += c.times[k]; idle += c.times.idle; }
  let cpu = null; if (cpuPrev) { const dt = total - cpuPrev.total, di = idle - cpuPrev.idle; if (dt > 0) cpu = Math.round(100 * (1 - di / dt)); }
  cpuPrev = { idle, total };
  return { cpu, mem: Math.round(100 * (1 - os.freemem() / os.totalmem())), uptime: Math.round(os.uptime()) };
}

/* ---- input ---- */
const PS = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices;
public class U { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern void mouse_event(int f,int x,int y,int d,int e);
 [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }
"@
[U]::SetProcessDPIAware() | Out-Null
function Click($b,$n){ for($i=0;$i -lt $n;$i++){ if($b -eq 'r'){[U]::mouse_event(8,0,0,0,0);[U]::mouse_event(16,0,0,0,0)}else{[U]::mouse_event(2,0,0,0,0);[U]::mouse_event(4,0,0,0,0)} } }
$keys=@{enter='{ENTER}';escape='{ESC}';tab='{TAB}';backspace='{BS}';delete='{DEL}';up='{UP}';down='{DOWN}';left='{LEFT}';right='{RIGHT}';home='{HOME}';end='{END}';pageup='{PGUP}';pagedown='{PGDN}';space=' '}
while(($l=[Console]::In.ReadLine()) -ne $null){
  try{ $p=$l.Split(' ')
    switch($p[0]){
      'M'{[U]::SetCursorPos([int]$p[1],[int]$p[2])|Out-Null}
      'C'{[U]::SetCursorPos([int]$p[1],[int]$p[2])|Out-Null; if($p[3] -eq 'd'){Click 'l' 2}elseif($p[3] -eq 'r'){Click 'r' 1}else{Click 'l' 1}}
      'S'{[U]::mouse_event(2048,0,0,[int]$p[1]*-120,0)}
      'T'{$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[1])); $o=''; foreach($c in $t.ToCharArray()){ if('{}+^%~()[]'.Contains($c)){$o+='{'+$c+'}'}else{$o+=$c} }; [System.Windows.Forms.SendKeys]::SendWait($o)}
      'K'{ $k=$p[1]; if($keys.ContainsKey($k)){[System.Windows.Forms.SendKeys]::SendWait($keys[$k])}elseif($k -match '^f(\\d+)$'){[System.Windows.Forms.SendKeys]::SendWait('{F'+$Matches[1]+'}')} }
    }
  }catch{}
}`;
let helper = null;
function startHelper() {
  if (helper && !helper.killed) return helper;
  if (process.platform === 'win32') {
    const f = require('path').join(os.tmpdir(), 'cafe-remote-input.ps1');
    require('fs').writeFileSync(f, '\ufeff' + PS);
    helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', f], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  }
  if (helper) { helper.on('exit', () => { helper = null; }); helper.stdin.on('error', () => {}); }
  return helper;
}
function stopHelper() { if (helper) { try { helper.kill(); } catch (e) {} helper = null; } }

const XKEY = { enter: 'Return', escape: 'Escape', tab: 'Tab', backspace: 'BackSpace', delete: 'Delete', up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pageup: 'Prior', pagedown: 'Next', space: 'space' };
function xdo(args) { return new Promise((res, rej) => { const c = spawn('xdotool', args, { stdio: 'ignore' }); c.on('error', () => rej(new Error('xdotool is not installed on that Linux PC (sudo apt install xdotool)'))); c.on('exit', () => res()); }); }

async function input(m) {
  const d = screen.getPrimaryDisplay(), sf = d.scaleFactor || 1;
  const px = Math.round(m.x * d.bounds.width * sf), py = Math.round(m.y * d.bounds.height * sf);
  if (process.platform === 'win32') {
    const h = startHelper(); if (!h || !h.stdin.writable) throw new Error('Could not start the input helper');
    const w = (s) => h.stdin.write(s + '\n');
    if (m.kind === 'move') w(`M ${px} ${py}`);
    else if (m.kind === 'click') w(`C ${px} ${py} l`);
    else if (m.kind === 'dblclick') w(`C ${px} ${py} d`);
    else if (m.kind === 'rclick') w(`C ${px} ${py} r`);
    else if (m.kind === 'scroll') w(`S ${m.dy | 0}`);
    else if (m.kind === 'text') w('T ' + Buffer.from(String(m.text), 'utf8').toString('base64'));
    else if (m.kind === 'key') w('K ' + m.key);
    return { ok: true };
  }
  if (process.platform === 'linux') {
    if (m.kind === 'move') await xdo(['mousemove', String(px), String(py)]);
    else if (m.kind === 'click' || m.kind === 'dblclick' || m.kind === 'rclick') await xdo(['mousemove', String(px), String(py), 'click', ...(m.kind === 'dblclick' ? ['--repeat', '2'] : []), m.kind === 'rclick' ? '3' : '1']);
    else if (m.kind === 'scroll') await xdo(['click', ...(m.dy > 0 ? ['5'] : ['4'])]);
    else if (m.kind === 'text') await xdo(['type', '--delay', '12', '--', String(m.text)]);
    else if (m.kind === 'key') await xdo(['key', XKEY[m.key] || (m.key.toUpperCase())]);
    return { ok: true };
  }
  throw new Error('Remote control is not supported on this operating system');
}
module.exports = { screenshot, stats, input, stopHelper };
