// Finds machines on a subnet by trying a few TCP ports. Used by Setup > Network > "Scan a VLAN".
// Limits: private address ranges only, at most a /22 (1024 addresses), one scan at a time.
const net = require('net');
const dns = require('dns').promises;
const nets = require('./net');

const PORTS = [3389, 445, 135, 22, 5985, 80];       // RDP, SMB, RPC, SSH, WinRM, HTTP: whatever a PC normally answers on
let running = false;

function probe(ip, port, ms) {
  return new Promise((resolve) => {
    const s = new net.Socket(); let done = false;
    const end = (r) => { if (!done) { done = true; s.destroy(); resolve(r); } };
    s.setTimeout(ms); s.once('connect', () => end('open')); s.once('timeout', () => end(null));
    s.once('error', (e) => end(e && e.code === 'ECONNREFUSED' ? 'refused' : null));   // a refusal still proves a machine is there
    s.connect(port, ip);
  });
}
function hostsOf(cidr) {
  const c = nets.parseCidr(cidr); if (!c) throw new Error('Enter a subnet such as 10.0.30.0/24');
  const prefix = +c.text.split('/')[1];
  if (!nets.isPrivate(nets.toIp(c.net))) throw new Error('Only private address ranges (10.x, 172.16-31.x, 192.168.x) can be scanned');
  if (prefix < 22) throw new Error('That range is too large. Scan a /22 or smaller.');
  if (prefix > 30) throw new Error('That range is too small');
  const size = 2 ** (32 - prefix), out = [];
  for (let i = 1; i < size - 1; i++) out.push(nets.toIp(c.net + i));
  return { cidr: c.text, ips: out };
}
async function scan(cidr, { concurrency = 200, timeout = 700 } = {}) {
  if (running) throw new Error('A scan is already running');
  const { cidr: norm, ips } = hostsOf(cidr);
  running = true;
  try {
    const found = []; let i = 0;
    const worker = async () => {
      while (i < ips.length) {
        const ip = ips[i++]; const open = [];
        const rs = await Promise.all(PORTS.map((p) => probe(ip, p, timeout).then((r) => ({ p, r }))));
        let alive = false; for (const x of rs) { if (x.r) alive = true; if (x.r === 'open') open.push(x.p); }
        if (alive) found.push({ ip, ports: open });
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, ips.length) }, worker));
    await Promise.all(found.map(async (f) => { try { f.name = (await Promise.race([dns.reverse(f.ip), new Promise((_, r) => setTimeout(r, 800))]))[0] || ''; } catch (e) { f.name = ''; } }));
    found.sort((a, b) => nets.toInt(a.ip) - nets.toInt(b.ip));
    return { cidr: norm, scanned: ips.length, found };
  } finally { running = false; }
}
module.exports = { scan, hostsOf, PORTS };
