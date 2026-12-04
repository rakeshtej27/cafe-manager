// Fixed list of support checks an admin can run on a PC. Nothing here runs free text; each check is a known command.
const { execFile } = require('child_process');
const os = require('os');
const { app } = require('electron');

const run = (cmd, args, ms = 15000) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: ms, windowsHide: true, maxBuffer: 2e6 }, (err, out, errout) => {
    resolve(((out || '') + (errout || '') || (err ? String(err.message) : '')).trim());
  });
});
const win = process.platform === 'win32';
const cut = (t, n = 20000) => (t.length > n ? t.slice(0, n) + '\n… (cut)' : t);
const gb = (n) => (n / 1073741824).toFixed(1) + ' GB';

async function run1(id, arg, serverUrl) {
  if (id === 'sysinfo') {
    const c = os.cpus();
    return [`Computer:   ${os.hostname()}`, `System:     ${os.type()} ${os.release()} (${os.arch()})`, `User:       ${os.userInfo().username}`,
      `Processor:  ${c[0] ? c[0].model.trim() : '?'} x${c.length}`, `Memory:     ${gb(os.totalmem() - os.freemem())} used of ${gb(os.totalmem())}`,
      `Uptime:     ${Math.floor(os.uptime() / 3600)} h ${Math.floor(os.uptime() % 3600 / 60)} min`, `Client:     Cafe client ${app.getVersion()}`].join('\n');
  }
  if (id === 'network') {
    const out = [];
    for (const [n, list] of Object.entries(os.networkInterfaces())) for (const a of list || []) if (!a.internal) out.push(`${n.padEnd(22)} ${a.family.padEnd(5)} ${a.address}  mac ${a.mac}`);
    return out.join('\n') || 'No network adapters found';
  }
  if (id === 'ping') {
    let host = ''; try { host = new URL(serverUrl).hostname; } catch (e) {}
    if (!/^[\w.:-]{1,100}$/.test(host)) throw new Error('Cannot work out the server address');
    return win ? run('ping', ['-n', '4', host], 20000) : run('ping', ['-c', '4', '-W', '2', host], 20000);
  }
  if (id === 'processes') {
    if (win) {
      const t = await run('tasklist', ['/FO', 'CSV', '/NH']);
      const rows = t.split(/\r?\n/).map((l) => l.replace(/^"|"$/g, '').split('","')).filter((r) => r.length >= 5)
        .map((r) => ({ n: r[0], pid: r[1], kb: parseInt(String(r[4]).replace(/\D/g, ''), 10) || 0 })).sort((a, b) => b.kb - a.kb).slice(0, 40);
      return 'Program'.padEnd(34) + 'PID'.padEnd(8) + 'Memory\n' + rows.map((r) => r.n.padEnd(34) + String(r.pid).padEnd(8) + (r.kb / 1024).toFixed(0) + ' MB').join('\n');
    }
    return (await run('ps', ['-eo', 'pid,comm,%cpu,%mem', '--sort=-%mem'])).split('\n').slice(0, 41).join('\n');
  }
  if (id === 'disk') {
    if (win) return run('powershell.exe', ['-NoProfile', '-Command', "Get-CimInstance Win32_LogicalDisk | ForEach-Object { '{0}  {1} GB free of {2} GB' -f $_.DeviceID,[math]::Round($_.FreeSpace/1GB,1),[math]::Round($_.Size/1GB,1) }"]);
    return run('df', ['-h', '-x', 'tmpfs', '-x', 'devtmpfs', '-x', 'squashfs']);
  }
  if (id === 'kill-process') {
    if (!/^[\w][\w .-]{0,59}$/.test(String(arg))) throw new Error('Enter a program name such as notepad.exe');
    const out = win ? await run('taskkill', ['/F', '/IM', String(arg)]) : await run('pkill', ['-x', String(arg).slice(0, 15)]);
    return out || 'Done.';
  }
  if (id === 'restart-client') { setTimeout(() => { app.relaunch(); app.exit(0); }, 600); return 'The cafe client is restarting. The PC will show offline for a few seconds.'; }
  throw new Error('Unknown check');
}
module.exports = async (id, arg, serverUrl) => ({ output: cut(String(await run1(id, arg, serverUrl))) });
