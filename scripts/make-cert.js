// Creates a self-signed certificate for the server and a CA file the PCs can trust.
//   npm run cert -- 192.168.1.10 cafe-server      (names/IPs the PCs will use to reach the server)
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const dir = process.env.CAFE_CERT_DIR || path.join(__dirname, '..', 'certs');
fs.mkdirSync(dir, { recursive: true });
const names = process.argv.slice(2);
if (!names.length) { console.error('Usage: npm run cert -- <server-ip-or-name> [more names...]'); process.exit(1); }
const san = ['DNS:localhost', 'IP:127.0.0.1', ...names.map((n) => (/^[\d.]+$/.test(n) ? 'IP:' : 'DNS:') + n)].join(',');
const key = path.join(dir, 'server.key'), crt = path.join(dir, 'server.crt');
let done = false;
try {   // preferred: OpenSSL, if it is installed
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', crt, '-days', '1825',
    '-subj', '/CN=Cafe Manager', '-addext', 'subjectAltName=' + san], { stdio: 'ignore' });
  done = fs.existsSync(key) && fs.existsSync(crt);
} catch (e) {}
if (!done) {   // no OpenSSL needed: built-in pure JavaScript generator
  const selfsigned = require('selfsigned');
  const altNames = [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' },
    ...names.map((n) => (/^[\d.]+$/.test(n) ? { type: 7, ip: n } : { type: 2, value: n }))];
  const pems = selfsigned.generate([{ name: 'commonName', value: 'Cafe Manager' }], {
    keySize: 2048, days: 1825, algorithm: 'sha256', extensions: [{ name: 'subjectAltName', altNames }, { name: 'basicConstraints', cA: true }] });
  fs.writeFileSync(key, pems.private); fs.writeFileSync(crt, pems.cert);
}
try { fs.chmodSync(key, 0o600); } catch (e) {}
console.log(`\nCreated:\n  ${key}\n  ${crt}\nCopy server.crt to each PC (client/ca.pem) so the client trusts this server. Restart the server.`);
