// Sets this server's cluster role.
//   npm run cluster -- show
//   npm run cluster -- replica https://10.0.20.5:3000 <replication-key> [autoPromoteSeconds]
//   npm run cluster -- primary
// Restart the server afterwards. The replication key is on the primary under Setup > Cluster.
// In a Proxmox container the service settings live in /etc/cafe-manager.env; read them so this tool edits the same files.
try { for (const l of require('fs').readFileSync(process.env.CAFE_ENV_FILE || '/etc/cafe-manager.env', 'utf8').split('\n')) { const m = /^([A-Z_]+)=(.*)$/.exec(l.trim()); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2]; } } catch (e) {}
const cluster = require('../server/cluster');
const [cmd, a, b, c] = process.argv.slice(2);
const cur = cluster.load();
if (cmd === 'replica') {
  if (!/^https?:\/\//.test(a || '') || !b) { console.error('Usage: npm run cluster -- replica https://PRIMARY:3000 KEY [autoPromoteSeconds]'); process.exit(1); }
  cluster.save({ role: 'replica', primary: a.replace(/\/$/, ''), key: b, autoPromoteSeconds: +c || 0, pullSeconds: cur.pullSeconds || 20 });
  console.log('This server will start as a standby replica of ' + a + '. Restart it.');
} else if (cmd === 'primary') {
  cluster.save({ ...cur, role: 'primary' }); console.log('This server will start as the primary. Restart it.');
} else { console.log(JSON.stringify({ ...cur, key: cur.key ? '(set)' : undefined }, null, 2)); }
