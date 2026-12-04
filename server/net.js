// Network helpers: subnet maths, picking a PC's real interface, and Wake-on-LAN packets.
// Used so the server understands PCs on other VLANs / subnets than its own.
const dgram = require('dgram');

const isIp4 = (s) => /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(s || '') && String(s).split('.').every((p) => +p <= 255);
const toInt = (ip) => ip.split('.').reduce((a, p) => ((a << 8) | +p) >>> 0, 0) >>> 0;
const toIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
function prefixOf(mask) {            // 255.255.255.0 -> 24 ; null for a non-contiguous or invalid mask
  if (!isIp4(mask)) return null;
  const n = toInt(mask); let p = 0, seen0 = false;
  for (let i = 31; i >= 0; i--) { const b = (n >>> i) & 1; if (b) { if (seen0) return null; p++; } else seen0 = true; }
  return p;
}
function subnetOf(ip, mask) {
  const p = prefixOf(mask); if (!isIp4(ip) || p === null || p < 8 || p > 30) return null;
  const m = p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0;
  return toIp((toInt(ip) & m) >>> 0) + '/' + p;
}
function broadcastOfSubnet(cidr) {   // "10.0.20.0/24" -> 10.0.20.255
  const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/.exec(cidr || ''); if (!m || !isIp4(m[1])) return null;
  const p = +m[2]; const host = p >= 32 ? 0 : (0xffffffff >>> p);
  return toIp(((toInt(m[1]) | host) >>> 0));
}
const macOk = (m) => /^([0-9a-f]{2}[:-]?){5}[0-9a-f]{2}$/i.test(String(m || ''));
function cleanNets(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 12).map((n) => ({ ip: String(n && n.ip || ''), mask: String(n && n.mask || ''), mac: macOk(n && n.mac) ? String(n.mac).toLowerCase() : null }))
    .filter((n) => isIp4(n.ip) && isIp4(n.mask) && prefixOf(n.mask) !== null && !n.ip.startsWith('127.') && !n.ip.startsWith('169.254.'));
}
// The interface the server actually talks to: same address as the server sees; otherwise the first one.
function pickNet(nets, seenIp) {
  nets = cleanNets(nets);
  return nets.find((n) => n.ip === seenIp) || nets[0] || null;
}
function magicPacket(mac) {
  const hex = String(mac || '').replace(/[^0-9a-f]/gi, '');
  if (hex.length !== 12) return null;
  const m = Buffer.from(hex, 'hex');
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(m)]);
}
function sendMagic(mac, targets) {
  return new Promise((resolve) => {
    const pkt = magicPacket(mac); if (!pkt) return resolve(false);
    const sock = dgram.createSocket('udp4');
    sock.once('error', () => { try { sock.close(); } catch (e) {} resolve(false); });
    sock.bind(() => {
      try { sock.setBroadcast(true); } catch (e) {}
      const jobs = []; for (const t of targets) for (const port of [9, 7]) jobs.push([t, port]);
      let left = jobs.length, okAny = false;
      for (const [t, port] of jobs) sock.send(pkt, port, t, (err) => { if (!err) okAny = true; if (--left === 0) { try { sock.close(); } catch (e) {} resolve(okAny); } });
    });
  });
}
// ---- allowlists: "10.0.30.0/24, 10.0.31.0/24" ----
function parseCidr(c) {
  const m = /^(\d+\.\d+\.\d+\.\d+)(?:\/(\d+))?$/.exec(String(c || '').trim());
  if (!m || !isIp4(m[1])) return null;
  const p = m[2] === undefined ? 32 : +m[2]; if (p < 0 || p > 32) return null;
  const mask = p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0;
  return { net: (toInt(m[1]) & mask) >>> 0, mask, text: toIp((toInt(m[1]) & mask) >>> 0) + '/' + p };
}
function parseCidrList(str) {
  const out = [], bad = [];
  for (const part of String(str || '').split(/[\s,;]+/).filter(Boolean)) { const c = parseCidr(part); if (c) out.push(c); else bad.push(part); }
  return { list: out, bad };
}
function ipAllowed(listStr, ip) {
  const { list } = parseCidrList(listStr);
  if (!list.length) return true;                      // empty list = no restriction
  ip = String(ip || '').replace('::ffff:', '');
  if (ip === '::1' || ip.startsWith('127.')) return true;
  if (!isIp4(ip)) return false;
  const n = toInt(ip); return list.some((c) => ((n & c.mask) >>> 0) === c.net);
}
const isPrivate = (ip) => isIp4(ip) && (/^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip));
module.exports = { parseCidr, parseCidrList, ipAllowed, isPrivate, toInt, toIp, isIp4, prefixOf, subnetOf, broadcastOfSubnet, cleanNets, pickNet, magicPacket, sendMagic, macOk };
