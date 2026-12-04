// Headless fake PC: connects like the Electron client does. Handy for demos and tests.
//   node server/simclient.js PC-01 [user] [pass] [url]
const { io } = require('socket.io-client');
const name = process.argv[2] || 'PC-SIM';
const [user, pass] = [process.argv[3], process.argv[4]];
const url = process.argv[5] || 'http://localhost:3000';
const fs = require('fs'), os = require('os'), path = require('path');
const tf = path.join(os.tmpdir(), `sim-token-${name}.txt`);
const token = fs.existsSync(tf) ? fs.readFileSync(tf, 'utf8') : '';
const s = io(url + '/client');
s.on('connect', () => {
  s.emit('hello', { name, token, enrollKey: process.env.CAFE_ENROLL_KEY || '' }, (r) => {
    if (r && r.token) fs.writeFileSync(tf, r.token);
    console.log(`[${name}] registered`, r.error || r.host);
    if (user) s.emit('login', { username: user, password: pass, accepted: true }, (x) => console.log(`[${name}] login`, x.error || 'ok'));
  });
});
s.on('session:start', (p) => console.log(`[${name}] session start`, p.name));
s.on('session:tick', (p) => process.stdout.write(`\r[${name}] ${p.elapsed}s  cost ${p.cost}  balance ${p.balance}  `));
s.on('session:end', (p) => console.log(`\n[${name}] session end`, p));
s.on('cmd', (c) => {
  console.log(`\n[${name}] command`, c);
  if (c.type === 'scan-apps') s.emit('inventory', [{ name: 'Google Chrome', exe: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', args: '' }, { name: 'VLC media player', exe: 'C:\\Program Files\\VideoLAN\\VLC\\vlc.exe', args: '' }, { name: 'Notepad', exe: 'C:\\Windows\\notepad.exe', args: '' }]);
});
s.on('rpc', (m, ack) => {
  if (m.type === 'screenshot') return ack({ image: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', width: 1, height: 1, stats: { cpu: 12, mem: 40, uptime: 100 }, session: null });
  if (m.type === 'diag') return ack({ output: 'sim ' + m.id + (m.arg ? ' ' + m.arg : '') });
  ack({ ok: true });
});
s.on('toast', (t) => console.log(`\n[${name}] toast`, t.text));
