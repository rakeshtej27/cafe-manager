// End-to-end check: server + simulated PC. Uses a throwaway DB and a fast tick.
process.env.CAFE_DB = require('path').join(require('os').tmpdir(), 'cafe-test-' + Date.now() + '.db');
process.env.CAFE_NO_BACKUP = '1'; process.env.PORT = 3999; process.env.TICK_MS = 200;
const assert = require('assert');
const { io } = require('socket.io-client');
const { server } = require('./index');
const base = 'http://localhost:3999';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let token;
const api = async (m, p, b) => {
  const r = await fetch(base + '/api' + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: b ? JSON.stringify(b) : undefined });
  const j = await r.json(); return Array.isArray(j) ? j : { status: r.status, ...j };
};
(async () => {
  let r = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin' }) });
  token = (await r.json()).token; assert(token, 'login');
  const stTok = (await (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'staff', password: 'staff' }) })).json()).token;
  r = await api('post', '/users/1/deposit', { amount: 5 }); assert.equal(r.status, 409, 'money needs a shift');
  await api('post', '/shift/open', { openCash: 100 });
  const u = await api('post', '/users', { username: 'alice', password: 'pw1', group_id: 2 }); assert(u.id);
  r = await api('post', `/users/${u.id}/deposit`, { amount: 5 }); assert.equal(r.balance, 5);
  const pc = io(base + '/client'); await new Promise((ok) => pc.on('connect', ok));
  const key = (await api('get', '/settings')).enroll_key; assert(key && key.length >= 8, 'enroll key exists');
  const probe = io(base + '/client'); await new Promise((ok) => probe.on('connect', ok));
  const noKey = await new Promise((ok) => probe.emit('hello', { name: 'PC-EVIL' }, ok)); assert(noKey.error, 'enrollment without key is refused');
  const hello = await new Promise((ok) => pc.emit('hello', { name: 'PC-01', enrollKey: key }, ok)); assert(hello.ok && hello.token, 'enrolls with key and receives a secret');
  assert.equal(hello.orderTheme, 'premium-dark', 'new cafe defaults to the premium dark ordering theme');
  const brandUpdate = new Promise((ok) => pc.once('shop:settings', ok));
  r = await api('put', '/settings', { cafe_name: 'Northstar Cafe', order_theme: 'fresh-bright' });
  assert.equal(r.cafe_name, 'Northstar Cafe', 'cafe name is saved');
  assert.equal(r.order_theme, 'fresh-bright', 'ordering theme is saved');
  const pushedBrand = await brandUpdate;
  assert.equal(pushedBrand.cafeName, 'Northstar Cafe', 'cafe name is pushed to connected PCs');
  assert.equal(pushedBrand.orderTheme, 'fresh-bright', 'theme is pushed to connected PCs live');
  r = await api('put', '/settings', { order_theme: 'unknown-theme' });
  assert.equal(r.status, 400, 'unknown ordering themes are rejected');
  r = await api('put', '/settings', { cafe_name: '   ' });
  assert.equal(r.status, 400, 'empty cafe names are rejected');
  const imp = io(base + '/client'); await new Promise((ok) => imp.on('connect', ok));
  const stolen = await new Promise((ok) => imp.emit('hello', { name: 'PC-01', enrollKey: key }, ok)); assert(stolen.error, 'enrolled PC name cannot be taken over with only the enroll key');
  const imp2 = io(base + '/client'); await new Promise((ok) => imp2.on('connect', ok));
  const okTok = await new Promise((ok) => imp2.emit('hello', { name: 'PC-01', token: hello.token }, ok)); assert(okTok.ok, 'the right secret reconnects');
  imp2.close(); probe.close(); imp.close();            // taking over the name kicked `pc`; reconnect it with its secret
  await sleep(200); pc.connect(); await new Promise((ok) => pc.once('connect', ok));
  const again = await new Promise((ok) => pc.emit('hello', { name: 'PC-01', token: hello.token }, ok)); assert(again.ok, 'reconnect with secret');
  let bad = await new Promise((ok) => pc.emit('login', { username: 'alice', password: 'nope', accepted: true }, ok)); assert(bad.error);
  const ok = await new Promise((o) => pc.emit('login', { username: 'alice', password: 'pw1', accepted: true }, o)); assert(ok.ok, JSON.stringify(ok));
  assert.equal(ok.session.rate, 1.8, 'student discount 10% of 2.00');
  await sleep(2200);
  r = await api('post', '/hosts/1/command', { type: 'logout' }); assert(r.ok);
  await sleep(300);
  const bal = (await api('get', '/users')).find((x) => x.username === 'alice').balance;
  assert(bal < 5 && bal > 4.99, 'billed a little: ' + bal);
  // time package + sale
  r = await api('post', `/users/${u.id}/package`, { packageId: 1, payWith: 'balance' }); assert.equal(r.seconds, 3600);
  r = await api('post', '/sales', { userId: u.id, items: [{ productId: 1, qty: 2 }], method: 'balance' }); assert.equal(r.total, 2.4);
  r = await api('post', '/sales', { items: [{ productId: 1, qty: 9999 }], method: 'cash' }); assert(r.error);
  // out-of-funds ends the session
  const v = await api('post', '/users', { username: 'bob', password: 'pw2' });
  await api('put', '/settings', { min_session_balance: '0.001' });
  await api('post', `/users/${v.id}/deposit`, { amount: 0.003 });
  const ended = new Promise((o) => pc.once('session:end', o));
  await new Promise((o) => pc.emit('login', { username: 'bob', password: 'pw2', accepted: true }, o));
  const e = await ended; console.log('bob ended:', e);
  r = await api('post', '/shift/close', { closeCash: 100 }); assert(r.ok); console.log('shift', r);
  const rep = await api('get', '/reports'); assert(rep.sessions >= 2); console.log('report ok, sessions', rep.sessions);
  // product pictures: valid PNG data URL is accepted and sent to PCs; other types / oversize are refused
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  r = await api('put', '/products/1', { image: png }); assert.equal(r.image, png, 'picture saved');
  r = await api('put', '/products/1', { image: 'data:text/html;base64,PHNjcmlwdD4=' }); assert(r.error, 'non-image refused');
  r = await api('put', '/products/1', { image: 'data:image/png;base64,' + 'A'.repeat(310000) }); assert(r.error, 'oversize picture refused');
  const hello2 = await new Promise((ok) => pc.emit('hello', { name: 'PC-01', token: hello.token }, ok)); assert.equal(hello2.products.find((p) => p.id === 1).image, png, 'picture reaches the PC');
  // orders: created during a session, visible in state, purged when the session ends
  await api('post', '/shift/open', { openCash: 0 });      // the earlier steps closed the shift
  const oc = await api('post', '/users', { username: 'carl', password: 'pw3' }); assert((await api('post', `/users/${oc.id}/deposit`, { amount: 5 })).balance === 5, 'carl funded');
  const cl = await new Promise((o) => pc.emit('login', { username: 'carl', password: 'pw3', accepted: true }, o)); assert(cl.ok, 'carl login: ' + JSON.stringify(cl));
  const ord = await new Promise((o) => pc.emit('order', { items: [{ productId: 1, qty: 2 }] }, o)); assert(ord.ok, 'order created');
  assert.equal((await api('get', '/state')).orders.length, 1, 'order is pending');
  await api('post', '/hosts/1/command', { type: 'logout' }); await sleep(300);
  assert.equal((await api('get', '/state')).orders.length, 0, 'pending order dropped when the customer logs out');
  // brute force: five wrong passwords lock that username for a while
  for (let i = 0; i < 5; i++) await new Promise((o) => pc.emit('login', { username: 'alice', password: 'x' + i, accepted: true }, o));
  const locked = await new Promise((o) => pc.emit('login', { username: 'alice', password: 'pw1', accepted: true }, o)); assert(/Too many/.test(locked.error), 'lockout after repeated failures');
  for (let i = 0; i < 5; i++) await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'bad' + i }) });
  const lr = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin' }) }); assert.equal(lr.status, 429, 'operator login rate limited');
  // apps: bulk add dedupes, URL apps validated, visibility rules filter by group
  r = await api('post', '/apps/bulk', { items: [{ name: 'VLC', exe: 'C:\\VLC\\vlc.exe' }, { name: 'vlc again', exe: 'c:\\vlc\\VLC.exe' }, { name: 'Bad', exe: 'x"y' }] }); assert.equal(r.added, 1, 'bulk add dedupes: ' + JSON.stringify(r));
  r = await api('post', '/apps', { name: 'Site', exe: 'javascript:alert(1)' }); assert(r.error, 'script URL refused');
  r = await api('post', '/apps', { name: 'Site', exe: 'https://example.com' }); assert(r.id, 'https app ok');
  const siteId = r.id; const sg = await api('put', '/apps/' + siteId, { user_group_id: 2 }); assert.equal(sg.user_group_id, 2);
  const carl2 = await api('get', '/users'); const carlId = carl2.find((x) => x.username === 'carl').id, aliceId = carl2.find((x) => x.username === 'alice').id;
  await api('put', '/users/' + carlId, { group_id: 1 }); await api('put', '/users/' + aliceId, { group_id: 2 });
  const eng = require('./engine');
  assert(!eng.appsFor(1, carlId).some((a) => a.id === siteId), 'hidden from the other group');
  assert(eng.appsFor(1, aliceId).some((a) => a.id === siteId), 'shown to its group');
  r = await api('post', '/apps/bulk-enable', { ids: [siteId], enabled: false }); assert(!eng.appsFor(1, aliceId).some((a) => a.id === siteId), 'disabled app hidden');
  r = await api('post', '/apps/bulk-delete', { ids: [siteId] }); assert(r.ok !== false && !r.error, 'bulk delete');
  // inventory scan: PC answers, manager reads it
  pc.once('cmd', (c) => { if (c.type === 'scan-apps') pc.emit('inventory', [{ name: 'Chrome', exe: 'C:\\c\\chrome.exe' }, { name: 'VLC', exe: 'C:\\VLC\\vlc.exe' }]); });
  r = await api('post', '/hosts/1/scan-apps'); assert(!r.error, 'scan asked'); await sleep(400);
  r = await api('get', '/hosts/1/inventory'); assert(r.ready && r.items.length === 2 && r.items.find((i) => i.name === 'VLC').added === true, 'inventory flagged: ' + JSON.stringify(r));
  // billing: session time + food ordered, CGST/SGST, extra charge, saved snapshot
  await api('post', '/shift/open', { openCash: 0 });
  await new Promise((o) => pc.emit('login', { username: 'carl', password: 'pw3', accepted: true }, o)); await sleep(500);
  r = await api('post', '/sales', { items: [{ productId: 3, qty: 2 }], hostId: 1, userId: carlId, method: 'cash' }); assert(!r.error, 'sale: ' + JSON.stringify(r));
  await api('put', '/settings', { tax_mode: 'exclusive', tax_food_cgst: '2.5', tax_food_sgst: '2.5', tax_time_cgst: '9', tax_time_sgst: '9', bill_name: 'Test Cafe', bill_gstin: '29ABCDE1234F1Z5', bill_extra_name: 'Service', bill_extra_pct: '10', bill_extra_applies: 'food' });
  let bp = await api('get', '/bill-preview?hostId=1'); assert(!bp.error, JSON.stringify(bp)); assert.equal(bp.cafe.name, 'Test Cafe'); assert(bp.lines.some((l) => l.kind === 'food' && l.qty === 2), 'food on the bill');
  const food = bp.groups.find((g) => g.key === 'food'); assert.equal(food.amount, 3.0); assert.equal(food.cgst, 0.08); assert.equal(bp.extra.amount, 0.3);
  assert(Math.abs(bp.total - (bp.taxable + bp.tax + bp.extra.amount)) < 0.011, 'total adds up');
  const sid = bp.session.id; const b1 = await api('post', '/bills', { sessionId: sid }); assert(/^INV-\d{5}$/.test(b1.number), 'bill number ' + b1.number);
  await api('put', '/settings', { tax_mode: 'none', bill_name: 'Changed' });
  const b2 = await api('get', '/bills/' + (await api('get', '/bills'))[0].id); assert.equal(b2.cafe.name, 'Test Cafe', 'saved bill is an immutable snapshot'); assert.equal(b2.total, b1.total);
  const bm = require('./billing').compute({ time: 118, food: 42 }, { tax_mode: 'inclusive', tax_time_cgst: '9', tax_time_sgst: '9', tax_food_cgst: '2.5', tax_food_sgst: '2.5', bill_extra_pct: '0', bill_round: '0' }); assert.equal(bm.total, 160);
  await api('post', '/hosts/1/command', { type: 'logout' }); await sleep(300);
  // terms and conditions must be accepted before every login
  r = await new Promise((o) => pc.emit('login', { username: 'carl', password: 'pw3' }, o)); assert(r.error && r.terms, 'login without accepting terms is refused');
  r = await new Promise((o) => pc.emit('login', { username: 'carl', password: 'pw3', accepted: true }, o)); assert(r.ok, 'login after accepting works: ' + JSON.stringify(r));
  assert((await api('get', '/terms-log')).some((x) => x.username === 'carl'), 'acceptance is recorded');
  await api('post', '/hosts/1/command', { type: 'logout' }); await sleep(300);
  await api('put', '/settings', { terms_enabled: '0' });
  r = await new Promise((o) => pc.emit('login', { username: 'carl', password: 'pw3' }, o)); assert(r.ok, 'terms can be switched off');
  await api('post', '/hosts/1/command', { type: 'logout' }); await sleep(300); await api('put', '/settings', { terms_enabled: '1' });
  // balance: cash and no-cash adjustments, limits, staff restrictions
  const apiAs = async (t, m, p, b) => { const x = await fetch(base + '/api' + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t }, body: b ? JSON.stringify(b) : undefined }); return { status: x.status, ...(await x.json()) }; };
  const before = (await api('get', '/users')).find((x) => x.id === aliceId).balance;
  r = await api('post', `/users/${aliceId}/adjust`, { amount: 2.5, cash: false, note: 'goodwill' }); assert(!r.error && Math.abs(r.balance - (before + 2.5)) < 0.006, 'credit without cash');
  r = await api('post', `/users/${aliceId}/adjust`, { amount: -1, minutes: 30, cash: false }); assert(r.error, 'a correction needs a reason');
  r = await api('post', `/users/${aliceId}/adjust`, { amount: -1000, cash: false, note: 'x' }); assert(r.error, 'cannot take more than the balance');
  r = await api('post', `/users/${aliceId}/adjust`, { minutes: 30, amount: -1, cash: false, note: 'swap money for time' }); assert(!r.error && r.seconds >= 1800, 'minutes added and money removed together');
  r = await apiAs(stTok, 'post', `/users/${aliceId}/adjust`, { amount: 1, cash: false, note: 'sneaky' }); assert.equal(r.status, 403, 'staff cannot adjust without cash');
  r = await api('post', `/users/${aliceId}/adjust`, { amount: -0.5, cash: true, note: 'refund' }); assert(!r.error, 'cash refund works with a shift open: ' + JSON.stringify(r));
  // wallpapers
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
  r = await api('post', '/wallpapers', { name: 'bad', data: 'javascript:alert(1)' }); assert(r.error, 'non-image wallpaper refused');
  const wp = await api('post', '/wallpapers', { name: 'Test', data: tinyPng }); assert(wp.id, 'wallpaper uploaded');
  r = await api('put', '/settings', { wallpaper: 'nope' }); assert(r.error, 'unknown wallpaper refused');
  const gotWp = new Promise((o) => pc.once('wallpaper', o));
  await api('put', '/settings', { wallpaper: 'custom:' + wp.id }); const wpEv = await gotWp; assert.equal(wpEv.key, 'custom'); assert(wpEv.data.startsWith('data:image/png'), 'PCs receive the new wallpaper');
  r = await new Promise((o) => pc.emit('hello', { name: 'PC-01', token: hello.token }, o)); assert.equal(r.wallpaper.key, 'custom', 'hello carries the wallpaper');
  await api('put', '/hosts/1', { wallpaper: 'forest' }); r = await new Promise((o) => pc.emit('hello', { name: 'PC-01', token: hello.token }, o)); assert.equal(r.wallpaper.key, 'forest', 'per-PC wallpaper wins');
  await api('put', '/hosts/1', { wallpaper: '' }); await api('delete', '/wallpapers/' + wp.id);
  assert.equal((await api('get', '/settings')).wallpaper, 'slate', 'deleting the active wallpaper falls back');
  // products pushed to PCs, pictures validated
  const prodEv = new Promise((o) => pc.once('products', o));
  await api('put', '/products/3', { image: tinyPng }); const prods = await prodEv; assert(prods.find((p) => p.id === 3).image, 'PCs get fresh product pictures');
  r = await api('put', '/products/3', { image: 'data:text/html;base64,PGI+' }); assert(r.error, 'non-image product picture refused');
  // watching and remote support
  pc.on('rpc', (m, ack) => { if (m.type === 'screenshot') ack({ image: tinyPng, width: 1, height: 1, stats: { cpu: 5, mem: 10, uptime: 1 }, session: null }); else if (m.type === 'diag') ack({ output: 'ok ' + m.id }); else ack({ ok: true }); });
  r = await apiAs(stTok, 'get', '/hosts/1/screen'); assert(r.image, 'staff can watch a PC');
  r = await apiAs(stTok, 'post', '/hosts/1/remote', { mode: 'control' }); assert(r.ok, 'staff can take control by default (no admin approval needed)');
  await api('put', '/permissions', { control: false, diag: false });
  r = await apiAs(stTok, 'post', '/hosts/1/remote', { mode: 'control' }); assert.equal(r.status, 403, 'control can be switched off for staff');
  r = await apiAs(stTok, 'post', '/hosts/1/diag', { id: 'sysinfo' }); assert.equal(r.status, 403, 'diagnostics can be switched off for staff');
  await api('put', '/permissions', { control: true, diag: true });
  r = await apiAs(stTok, 'post', '/hosts/1/diag', { id: 'sysinfo' }); assert.equal(r.output, 'ok sysinfo', 'staff run checks by default');
  r = await api('post', '/hosts/1/diag', { id: 'sysinfo' }); assert.equal(r.output, 'ok sysinfo', 'admin runs a check');
  r = await api('post', '/hosts/1/diag', { id: 'rm -rf' }); assert(r.error, 'only listed checks run');
  r = await api('post', '/hosts/1/diag', { id: 'kill-process', arg: 'a; b' }); assert(r.error, 'program name is validated');
  r = await api('post', '/hosts/1/input', { kind: 'click', x: 0.5, y: 2 }); assert(r.error, 'bad position refused');
  r = await api('post', '/hosts/1/input', { kind: 'key', key: 'ctrl+alt+del' }); assert(r.error, 'unsupported key refused');
  r = await api('post', '/hosts/1/input', { kind: 'click', x: 0.5, y: 0.5 }); assert(r.ok, 'valid input is passed on');
  assert((await api('get', '/audit?limit=50')).some((a) => a.action === 'remote.diag'), 'remote checks are audited');
  // wake-on-LAN packet: 6x FF + MAC x16
  const { magicPacket } = require('./api'); const pk = magicPacket('AA:BB:CC:DD:EE:FF'); assert.equal(pk.length, 102); assert.equal(pk.slice(0, 6).toString('hex'), 'ffffffffffff'); assert.equal(pk.slice(96).toString('hex'), 'aabbccddeeff'); assert.equal(magicPacket('nope'), null);
  // ---- v1.6: VLAN reporting, Wake-on-LAN relay, admin mode on the PC, replication ----
  const netx = require('./net');
  assert.equal(netx.subnetOf('10.0.20.37', '255.255.255.0'), '10.0.20.0/24'); assert.equal(netx.broadcastOfSubnet('192.168.4.0/22'), '192.168.7.255');
  assert.equal(netx.cleanNets([{ ip: '169.254.1.1', mask: '255.255.0.0' }, { ip: '10.0.20.5', mask: '255.255.255.0', mac: 'AA:BB:CC:00:11:22' }]).length, 1, 'link-local addresses ignored');
  const pcB = io(base + '/client'); await new Promise((o2) => pcB.on('connect', o2));
  const hB = await new Promise((o2) => pcB.emit('hello', { name: 'PC-02', enrollKey: key, nets: [{ ip: '10.0.20.5', mask: '255.255.255.0', mac: 'aa:bb:cc:00:11:22' }, { ip: '172.16.0.9', mask: '255.255.0.0', mac: 'aa:bb:cc:00:11:99' }] }, o2)); assert(hB.ok);
  const mgrSock = io(base + '/manager', { auth: { token } }); const state1 = await new Promise((o2) => mgrSock.once('state', o2));
  const p2 = state1.hosts.find((h2) => h2.name === 'PC-02'); assert.equal(p2.subnet, '10.0.20.0/24', 'subnet from the PC\'s own report'); assert.equal(p2.mac, 'aa:bb:cc:00:11:22');
  const pcC = io(base + '/client'); await new Promise((o2) => pcC.on('connect', o2));
  const hC = await new Promise((o2) => pcC.emit('hello', { name: 'PC-03', enrollKey: key, nets: [{ ip: '10.0.20.6', mask: '255.255.255.0', mac: 'aa:bb:cc:00:11:33' }] }, o2)); assert(hC.ok);
  let wolSeen = null; const fsLog = []; const bannerBy = [];
  pcB.on('rpc', (m, ack) => {
    if (m.by) bannerBy.push(m.by);
    if (m.type === 'wol') { wolSeen = m.mac; ack({ ok: true }); }
    else if (m.type === 'fs') {
      fsLog.push(m);
      if (m.op === 'list') ack({ path: m.path || '', parent: null, entries: [{ name: 'a.txt', dir: false, size: 5, mtime: 1 }] });
      else if (m.op === 'read') ack({ size: 5, data: Buffer.from('hello').toString('base64'), eof: true });
      else ack({ ok: true });
    } else ack({ ok: true });
  });
  pcC.disconnect(); await sleep(300);
  const hostC = (await api('get', '/hosts')).find((h2) => h2.name === 'PC-03');
  r = await api('post', `/hosts/${hostC.id}/wake`); assert(r.ok && /PC-02/.test(r.note), 'sleeping PC is woken by a PC in the same VLAN: ' + JSON.stringify(r)); assert.equal(wolSeen, 'aa:bb:cc:00:11:33');
  const nets = await api('get', '/networks'); assert(nets.networks.some((n2) => n2.subnet === '10.0.20.0/24' && n2.total === 2), 'networks listed');
  r = await api('put', '/networks/label', { subnet: '10.0.20.0/24', label: 'VLAN 20' }); assert(r.ok);
  // admin mode on the PC
  r = await api('put', '/staff-pc', { user: 'cafestaff', password: 'win-secret' }); assert(r.hasPass && !JSON.stringify(r).includes('win-secret'), 'staff PC password saved, never echoed');
  assert(!JSON.stringify(await api('get', '/settings')).includes('win-secret'), 'staff PC password hidden from settings');
  let a1 = await new Promise((o2) => pcB.emit('admin:enter', { username: 'staff', password: 'staff' }, o2)); assert(a1.ok && a1.pc && a1.pc.user === 'cafestaff' && a1.pc.pass === 'win-secret', 'staff can open staff mode by default and gets the PC account'); if (a1.ok) await new Promise((o2) => pcB.emit('admin:exit', {}, o2));
  r = await api('put', '/permissions', { pc_admin: false }); assert.equal(r.perms.pc_admin, false);
  a1 = await new Promise((o2) => pcB.emit('admin:enter', { username: 'staff', password: 'staff' }, o2)); assert(a1.error && /may not open staff mode/.test(a1.error), 'staff refused when the permission is off');
  r = await api('put', '/permissions', { pc_admin: true });
  a1 = await new Promise((o2) => pcB.emit('admin:enter', { username: 'admin', password: 'wrong' }, o2)); assert(a1.error, 'wrong password refused');
  a1 = await new Promise((o2) => pcB.emit('admin:enter', { username: 'admin', password: 'admin' }, o2)); assert(a1.ok && a1.adminToken, 'admin opens admin mode');
  const st2 = await new Promise((o2) => { mgrSock.once('state', o2); pcB.emit('admin:log', { kind: 'install', detail: 'VideoLAN.VLC' }); api('get', '/hosts'); });
  await sleep(200); const dash = await new Promise((o2) => { mgrSock.once('state', o2); api('put', '/hosts/' + p2.id, { maintenance: false }); });
  assert.equal(dash.hosts.find((h2) => h2.name === 'PC-02').status, 'admin', 'console shows admin mode');
  r = await api('post', `/hosts/${p2.id}/start`, { userId: 1 }); assert(r.error && /admin mode/.test(r.error), 'no customer session during admin mode');
  const clg = await new Promise((o2) => pcB.emit('login', { username: 'alice', password: 'pw1', accepted: true }, o2)); assert(clg.error, 'customers cannot log in during admin mode');
  assert((await api('get', '/audit?limit=50')).some((a2) => a2.action === 'client.admin.install'), 'admin actions are audited');
  pcB.disconnect(); await sleep(200); pcB.connect(); await new Promise((o2) => pcB.once('connect', o2));
  const back = await new Promise((o2) => pcB.emit('hello', { name: 'PC-02', token: hB.token, adminToken: a1.adminToken }, o2)); assert(back.ok);
  await sleep(100); const st3 = await new Promise((o2) => { mgrSock.once('state', o2); api('put', '/hosts/' + p2.id, { maintenance: false }); });
  assert.equal(st3.hosts.find((h2) => h2.name === 'PC-02').status, 'admin', 'admin mode survives a reconnect with its token');
  await new Promise((o2) => pcB.emit('admin:exit', {}, o2)); await sleep(100);
  const st4 = await new Promise((o2) => { mgrSock.once('state', o2); api('put', '/hosts/' + p2.id, { maintenance: false }); });
  assert.equal(st4.hosts.find((h2) => h2.name === 'PC-02').status, 'free', 'leaving admin mode frees the PC');
  // reserve a PC
  const gotRes = new Promise((o2) => pcB.once('reserved', o2));
  const stR = await new Promise((o2) => { mgrSock.once('state', o2); api('post', `/hosts/${p2.id}/reserve`, { reserved: true, note: 'Rahul 6pm' }); });
  assert.equal(stR.hosts.find((h2) => h2.name === 'PC-02').status, 'reserved', 'reserved PC shows as reserved');
  assert.equal((await gotRes).note, 'Rahul 6pm', 'PC is told it is reserved');
  await api('post', '/users', { username: 'dana', password: 'pw4' });
  const rl = await new Promise((o2) => pcB.emit('login', { username: 'dana', password: 'pw4', accepted: true }, o2)); assert(rl.error && /reserved/.test(rl.error), JSON.stringify(rl) + ' customers cannot log in on a reserved PC');
  r = await api('post', `/hosts/${p2.id}/start`, { userId: 1 }); assert(r.error && /reserved/.test(r.error), 'staff start-for-user refused while reserved');
  r = await api('post', `/hosts/${p2.id}/reserve`, { reserved: false }); assert(r.ok);
  const stF = await new Promise((o2) => { mgrSock.once('state', o2); api('put', '/hosts/' + p2.id, { maintenance: false }); });
  assert.equal(stF.hosts.find((h2) => h2.name === 'PC-02').status, 'free', 'cancelling the reservation frees the PC');
  // staff permissions, files, popups, VLAN tags, scan, allowlists
  r = await apiAs(stTok, 'post', `/hosts/${p2.id}/input`, { kind: 'move', x: 0.5, y: 0.5 }); assert(r.ok, 'staff may control by default: ' + JSON.stringify(r));
  assert(bannerBy.includes('staff'), 'the PC is told who is controlling it');
  r = await apiAs(stTok, 'get', `/hosts/${p2.id}/fs/list?path=C%3A%5C`); assert(r.entries && r.entries[0].name === 'a.txt', 'staff can list files by default');
  const dl = await fetch(base + `/api/hosts/${p2.id}/fs/download?path=C%3A%5Ca.txt`, { headers: { authorization: 'Bearer ' + stTok } }); assert.equal(await dl.text(), 'hello', 'download streams the file');
  r = await api('post', `/hosts/${p2.id}/fs/op`, { op: 'mkdir', path: 'C:\\x' }); assert(r.ok);
  const up = await fetch(base + `/api/hosts/${p2.id}/fs/upload?path=C%3A%5Cb.bin`, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/octet-stream' }, body: Buffer.from('abc') }); assert.equal((await up.json()).size, 3);
  assert(fsLog.some((m2) => m2.op === 'write' && m2.path === 'C:\\b.bin'), 'upload reaches the PC');
  assert((await api('get', '/audit?limit=100')).some((a2) => a2.action === 'files.upload'), 'file actions are audited');
  r = await api('put', '/permissions', { files: false, control: false });
  r = await apiAs(stTok, 'get', `/hosts/${p2.id}/fs/list?path=`); assert.equal(r.status, 403, 'file access can be switched off for staff');
  r = await apiAs(stTok, 'post', `/hosts/${p2.id}/input`, { kind: 'move', x: 0.5, y: 0.5 }); assert.equal(r.status, 403, 'control can be switched off for staff');
  assert.equal((await apiAs(stTok, 'get', '/permissions')).status, 403, 'only admins edit permissions');
  await api('put', '/permissions', { files: true, control: true });
  r = await api('put', '/networks/label', { subnet: '10.0.20.0/24', vlan: '20' }); assert(r.ok);
  r = await api('put', '/networks/label', { subnet: '10.0.20.0/24', vlan: '99999' }); assert(r.error, 'bad VLAN tag refused');
  const nets2 = await api('get', '/networks'); assert(nets2.networks.find((n2) => n2.subnet === '10.0.20.0/24').vlan === '20' && nets2.pcs.some((p3) => p3.name === 'PC-02' && p3.vlan === '20' && p3.own_ip === '10.0.20.5'), 'VLAN tag and PC addresses are listed');
  r = await api('post', '/networks/scan', { cidr: '8.8.8.0/24' }); assert(r.error && /private/i.test(r.error), 'only private ranges can be scanned');
  r = await api('post', '/networks/scan', { vlan: '77' }); assert(r.error && /No subnet/.test(r.error));
  r = await api('post', '/networks/scan', { vlan: '20' }); assert(r.results && r.results[0].cidr === '10.0.20.0/24' && Array.isArray(r.results[0].found), 'scan by VLAN tag');
  r = await api('put', '/networks/access', { pc: 'nonsense' }); assert(r.error, 'bad subnet refused');
  r = await api('put', '/networks/access', { pc: '10.0.20.0/24', staff: '10.0.10.0/24' }); assert.equal(r.allow_pc_nets, '10.0.20.0/24');
  assert(netx.ipAllowed('10.0.20.0/24', '10.0.20.9') && !netx.ipAllowed('10.0.20.0/24', '10.0.21.9') && netx.ipAllowed('10.0.20.0/24', '127.0.0.1'));
  r = await api('put', '/networks/access', { pc: '', staff: '' });
  // replication key protects the database copy
  const cl2 = await api('get', '/cluster'); assert(cl2.key && cl2.key.length >= 16, 'cluster key shown to admin');
  assert(!(await apiAs(stTok, 'get', '/settings')).repl_key, 'staff never see the replication key'); assert.equal((await apiAs(stTok, 'get', '/cluster')).status, 403);
  let rr = await fetch(base + '/api/replication/snapshot'); assert.equal(rr.status, 401, 'snapshot needs the key');
  rr = await fetch(base + '/api/replication/snapshot', { headers: { 'x-replication-key': cl2.key } }); const buf = Buffer.from(await rr.arrayBuffer());
  assert.equal(rr.status, 200); assert.equal(buf.slice(0, 15).toString(), 'SQLite format 3', 'snapshot is a SQLite file');
  // uploaded files for PCs
  {
    const tk = (await api('post', '/login', { username: 'admin', password: 'admin' })).token || null;
    const adminTok = typeof token !== 'undefined' ? token : tk;
    const payload = Buffer.from('PK-fake-zip-content-' + 'x'.repeat(5000));
    const up = await fetch(base + '/api/files?name=' + encodeURIComponent('My Game.zip'), { method: 'POST', headers: { 'content-type': 'application/octet-stream', authorization: 'Bearer ' + adminTok }, body: payload });
    const uj = await up.json(); assert(up.status === 200 && uj.size === payload.length, 'file uploaded ' + JSON.stringify(uj));
    assert((await api('get', '/files')).some((f2) => f2.id === uj.id && f2.name === 'My Game.zip'), 'file listed');
    r = await api('post', '/apps', { name: 'My Game', exe: 'file:' + uj.id, enabled: 1 }); assert(r.id, 'file app accepted');
    const hostRow = require('./db').db.prepare('SELECT name,token FROM hosts WHERE token IS NOT NULL LIMIT 1').get();
    let dl = await fetch(base + '/api/client-files/' + uj.id, { headers: { 'x-host-name': hostRow.name, 'x-host-token': 'wrong' } }); assert.equal(dl.status, 401, 'wrong PC token refused');
    dl = await fetch(base + '/api/client-files/' + uj.id, { headers: { 'x-host-name': hostRow.name, 'x-host-token': hostRow.token } });
    assert(dl.status === 200 && Buffer.from(await dl.arrayBuffer()).equals(payload) && dl.headers.get('x-file-sha256'), 'PC downloads the exact file');
    const bigName = await fetch(base + '/api/files?name=' + encodeURIComponent('..\\..\\evil.exe'), { method: 'POST', headers: { 'content-type': 'application/octet-stream', authorization: 'Bearer ' + adminTok }, body: Buffer.from('x') }); const bj = await bigName.json();
    assert(!/[\\/]/.test(bj.name), 'path characters stripped from file names: ' + bj.name);
    r = await api('delete', '/files/' + uj.id); assert(r.ok); assert(!(await api('get', '/apps')).some((a2) => a2.exe === 'file:' + uj.id), 'apps of a deleted file are removed');
    await api('delete', '/files/' + bj.id);
    // server library: browse / link in place, folders served as tar, nothing outside the roots
    const os2 = require('os'), pa = require('path'), fs2 = require('fs'), cp2 = require('child_process');
    const lib = fs2.mkdtempSync(pa.join(os2.tmpdir(), 'lib-')), outside = fs2.mkdtempSync(pa.join(os2.tmpdir(), 'out-'));
    fs2.mkdirSync(pa.join(lib, 'Game', 'data'), { recursive: true }); fs2.writeFileSync(pa.join(lib, 'Game', 'game.exe'), 'EXE'); fs2.writeFileSync(pa.join(lib, 'Game', 'data', 'big.bin'), Buffer.alloc(3 * 1024 * 1024, 5)); fs2.writeFileSync(pa.join(outside, 'secret.txt'), 'nope');
    r = await api('put', '/library', { dirs: ['relative/path'] }); assert(r.status === 400, 'library folders must be full paths');
    r = await api('put', '/library', { dirs: [lib] }); assert(r.roots && r.roots[0] === lib, 'library root saved');
    r = await api('get', '/library/browse?path=' + encodeURIComponent(outside)); assert.equal(r.status, 403, 'cannot browse outside the library roots');
    r = await api('get', '/library/browse?path=' + encodeURIComponent(pa.join(lib, '..'))); assert.equal(r.status, 403, 'cannot climb out of a root');
    r = await api('get', '/library/browse?path=' + encodeURIComponent(lib)); assert(r.entries.some((e2) => e2.name === 'Game' && e2.dir), 'library listing');
    r = await api('post', '/files/link', { path: outside }); assert.equal(r.status, 403, 'cannot link outside the roots');
    const gl = await api('post', '/files/link', { path: pa.join(lib, 'Game') }); assert(gl.id && gl.kind === 'dir' && gl.size === 3 * 1024 * 1024 + 3, 'game folder linked, size measured ' + JSON.stringify(gl));
    const hostRow2 = require('./db').db.prepare('SELECT name,token FROM hosts WHERE token IS NOT NULL LIMIT 1').get();
    const tdl = await fetch(base + '/api/client-files/' + gl.id, { headers: { 'x-host-name': hostRow2.name, 'x-host-token': hostRow2.token } });
    assert(tdl.status === 200 && tdl.headers.get('x-file-kind') === 'dir' && tdl.headers.get('x-file-ver'), 'folder offered to PC as tar');
    const tarFile = pa.join(os2.tmpdir(), 'dl-' + Date.now() + '.tar'); fs2.writeFileSync(tarFile, Buffer.from(await tdl.arrayBuffer()));
    const ex = fs2.mkdtempSync(pa.join(os2.tmpdir(), 'ex-')); assert.equal(cp2.spawnSync('tar', ['-xf', tarFile, '-C', ex]).status, 0, 'tar unpacks'); assert.equal(cp2.spawnSync('diff', ['-r', pa.join(lib, 'Game'), ex]).status, 0, 'unpacked folder is identical');
    r = await api('delete', '/files/' + gl.id); assert(r.ok && fs2.existsSync(pa.join(lib, 'Game', 'game.exe')), 'removing a linked folder never deletes it on the server');
    // import from a PC
    r = await api('post', `/hosts/${p2.id}/fs/import`, { path: 'C:\\a.txt' }); assert(r.job, 'import started ' + JSON.stringify(r));
    let jb; for (let i = 0; i < 40; i++) { jb = (await api('get', '/files/jobs')).find((j) => j.id === r.job); if (jb && jb.state !== 'running') break; await new Promise((o2) => setTimeout(o2, 100)); }
    assert(jb && jb.state === 'done' && jb.fileId, 'PC file copied to the server ' + JSON.stringify(jb)); await api('delete', '/files/' + jb.fileId);
    await api('put', '/library', { dirs: [] });
    // LanCache
    r = await api('put', '/lancache', { size_gb: 5, dir: '/srv/lancache', ip: '192.168.1.20', upstream: '8.8.8.8', enabled: true }); assert.equal(r.status, 400, 'tiny cache refused');
    r = await api('put', '/lancache', { size_gb: 500, dir: '/srv/lancache', ip: '8.8.4.4', upstream: '8.8.8.8' }); assert.equal(r.status, 400, 'public cache IP refused');
    r = await api('put', '/lancache', { size_gb: 99999999, dir: os2.tmpdir(), ip: '192.168.1.20', upstream: '8.8.8.8' }); assert.equal(r.status, 400, 'more than the free disk refused');
    r = await api('put', '/lancache', { size_gb: 500, dir: '/srv/x; rm -rf /', ip: '192.168.1.20', upstream: '8.8.8.8' }); assert.equal(r.status, 400, 'unsafe folder name refused');
    r = await api('put', '/lancache', { size_gb: 20, dir: os2.tmpdir(), ip: '192.168.1.20', upstream: '8.8.8.8, 1.1.1.1', enabled: true }); assert(r.ok, 'lancache saved ' + JSON.stringify(r));
    const lf = await api('get', '/lancache/files'); assert(/CACHE_DISK_SIZE=20g/.test(lf.env) && /LANCACHE_IP=192.168.1.20/.test(lf.env) && /UPSTREAM_DNS=8.8.8.8;1.1.1.1/.test(lf.env) && /lancachenet\/monolithic/.test(lf.compose) && /docker compose up -d/.test(lf.script), 'lancache files generated from the settings');
    const lcs = await api('get', '/lancache'); assert(lcs.size_gb === 20 && lcs.status && lcs.status.working === false, 'status probe reports a missing cache as not working');
  }
  // Public website content + reservation lifecycle (public booking -> manager list -> cancel).
  const webContent = { name:'Test Arena', tagline:'Test venue', address:'Test address', phone:'+919999999999', email:'test@example.com', hours:'10am–10pm', hourlyPrice:'₹100', dayPrice:'₹500', squadPrice:'₹300', offers:[{title:'Test offer',detail:'Test detail',meta:'Today'}], events:[{title:'Test event',detail:'Test detail',meta:'Tomorrow',type:'Community'}] };
  r = await api('put', '/settings', { website_content:webContent }); assert.equal(r.status, 200, 'website content settings save'); assert.equal(JSON.parse(r.website_content).name, 'Test Arena', 'website content is persisted');
  const publicSite = await (await fetch(base + '/api/public/website')).json();
  assert.equal(publicSite.content.name, 'Test Arena', 'public website receives saved venue name');
  assert.equal(publicSite.content.offers[0].title, 'Test offer', 'public website receives saved offers');
  const reservationHosts = await api('get', '/hosts'); assert(reservationHosts.length, 'at least one PC exists for reservation test');
  const bookingHost = reservationHosts.find(h => !h.maintenance && !h.reserved) || reservationHosts[0];
  const bookingStart = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const publicAvailability = await (await fetch(base + '/api/public/availability?startAt=' + encodeURIComponent(bookingStart) + '&durationMinutes=60')).json();
  assert(publicAvailability.hosts.some(h => h.id === bookingHost.id), 'public availability includes a bookable PC');
  let publicBookingResponse = await fetch(base + '/api/public/reservations', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({name:'Website Guest',phone:'+919876543210',email:'guest@example.com',hostId:bookingHost.id,startAt:bookingStart,durationMinutes:60,notes:'Public booking test'}) });
  let publicBooking = await publicBookingResponse.json();
  assert.equal(publicBookingResponse.status, 201, 'public booking is created');
  const overlapResponse = await fetch(base + '/api/public/reservations', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({name:'Duplicate Guest',phone:'+919876543211',hostId:bookingHost.id,startAt:bookingStart,durationMinutes:60}) });
  assert.equal(overlapResponse.status, 409, 'overlapping booking is rejected');
  const managerReservations = await api('get', '/reservations');
  assert(managerReservations.some(x => x.id === publicBooking.reservation.id && x.source === 'website'), 'website booking appears in manager reservation list');
  r = await api('delete', '/reservations/' + publicBooking.reservation.id); assert(r.ok, 'manager can cancel a website reservation');
  const cancelledRows = await api('get', '/reservations');
  assert.equal(cancelledRows.find(x => x.id === publicBooking.reservation.id).status, 'cancelled', 'cancel is recorded without deleting history');
  const offlineStart = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
  r = await api('post', '/reservations', {name:'Walk-in Guest',phone:'+919876543212',hostId:bookingHost.id,startAt:offlineStart,durationMinutes:90,notes:'Offline reservation test'});
  assert(r.id && r.source === 'offline', 'staff manager can create an offline reservation');
  await api('delete', '/reservations/' + r.id);
  mgrSock.close(); pcB.close();
  // backup file is a valid database
  process.env.CAFE_BACKUP_DIR = require('os').tmpdir(); const f = await require('./backup').runBackup(); assert(require('fs').statSync(f).size > 4096, 'backup written');
  // Pine Labs webhook signatures: raw body, timestamp and constant-time HMAC validation.
  {
    const crypto = require('crypto');
    const pine = require('./pinelabs');
    const secret = Buffer.from('pine-labs-test-secret').toString('base64');
    process.env.PINELABS_WEBHOOK_SECRET = secret;
    const raw = Buffer.from(JSON.stringify({ event: 'payment_link.processed', data: { status: 'PROCESSED' } }));
    const webhookId = 'msg_test_webhook_1', timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', Buffer.from(secret, 'base64')).update(webhookId + '.' + timestamp + '.' + raw.toString('utf8')).digest('base64');
    const headers = { 'webhook-id': webhookId, 'webhook-timestamp': timestamp, 'webhook-signature': 'v1,' + signature };
    assert(pine.verify(raw, headers), 'valid Pine Labs webhook signature accepted');
    assert(!pine.verify(raw, { ...headers, 'webhook-signature': 'v1,invalid' }), 'invalid Pine Labs webhook signature refused');
    assert(!pine.verify(Buffer.from(raw.toString('utf8') + ' '), headers), 'modified Pine Labs webhook body refused');
    delete process.env.PINELABS_WEBHOOK_SECRET;
  }
  console.log('ALL TESTS PASSED'); process.exit(0);
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
