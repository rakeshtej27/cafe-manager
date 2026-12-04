// Windows only: a small PowerShell loop that closes anything a customer opens to get around the cafe client.
//  lock mode    (nobody signed in): every visible app window except the cafe client and Windows' own shell is closed,
//                                  so Win key > WhatsApp / Store apps / File Explorer / Xbox Game Bar all vanish at once.
//  session mode (customer signed in): only Xbox Game Bar and the Xbox app are closed, because they can start any game
//                                  without going through the cafe app list.
//  off          (staff mode, dev):  does nothing.
// The client writes the current mode to a small file; the loop reads it every second and quits when the client is gone.
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const modeFile = path.join(os.tmpdir(), 'cafe-guard.mode');
let proc = null, last = '';

const SCRIPT = String.raw`$ErrorActionPreference='SilentlyContinue'; $ProgressPreference='SilentlyContinue'
$parent=[int]$env:CAFE_PPID; $f=$env:CAFE_MODE_FILE
$keep=@('system','idle','csrss','dwm','winlogon','wininit','services','lsass','svchost','fontdrvhost','sihost','ctfmon','explorer','searchhost','searchapp','searchui','startmenuexperiencehost','shellexperiencehost','textinputhost','lockapp','taskhostw','runtimebroker','conhost','powershell','pwsh','wscript','cscript','cafeclient','electron','securityhealthsystray','ctfmon','smartscreen','audiodg','backgroundtaskhost','widgets','widgetservice','msedgewebview2')
$xbox=@('gamebar','gamebarftserver','gamebarpresencewriter','xboxgamebarwidgets','xboxgamebarspotify','xboxpcapp','xboxapp','xboxpcappft','gamebarwidget')
while ($true) {
  if (-not (Get-Process -Id $parent)) { break }
  $mode = 'lock'; try { $mode = (Get-Content -Raw $f).Trim() } catch {}
  if ($mode -ne 'off') {
    foreach ($p in (Get-Process)) {
      $n = $p.ProcessName.ToLower()
      if ($xbox -contains $n -or $n -like 'xboxgamebar*') { $p | Stop-Process -Force; continue }
      if ($mode -ne 'lock') { continue }
      if ($n -like 'autohotkey*') { continue }
      if ($keep -contains $n) { continue }
      if ($p.MainWindowHandle -ne 0 -or $n -eq 'applicationframehost') {
        if ($n -eq 'applicationframehost' -and $p.MainWindowHandle -eq 0) { continue }
        $p | Stop-Process -Force
      }
    }
    if ($mode -eq 'lock') { try { $sh = New-Object -ComObject Shell.Application; foreach ($w in @($sh.Windows())) { $w.Quit() } } catch {} }
  }
  Start-Sleep -Milliseconds 800
}`;

function setMode(m) {
  if (m === last) return; last = m;
  try { fs.writeFileSync(modeFile, m); } catch (e) {}
}
function start() {
  if (process.platform !== 'win32' || proc) return;
  setMode('lock');
  proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
    { windowsHide: true, stdio: 'ignore', env: { ...process.env, CAFE_PPID: String(process.pid), CAFE_MODE_FILE: modeFile } });
  proc.on('exit', () => { proc = null; setTimeout(start, 3000); });   // come back if somebody kills it
}
function stop() { const p = proc; proc = null; try { if (p) p.removeAllListeners('exit'), p.kill(); } catch (e) {} }
module.exports = { start, stop, setMode };
