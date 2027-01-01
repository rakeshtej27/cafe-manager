const Database = require('better-sqlite3');
const crypto = require('crypto');
const path = require('path');

const file = process.env.CAFE_DB || path.join(__dirname, '..', 'cafe.db');
const db = new Database(file);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS operators (
  id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, pass TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'staff', disabled INTEGER DEFAULT 0, created INTEGER);
CREATE TABLE IF NOT EXISTS user_groups (
  id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, discount_pct REAL DEFAULT 0, allow_negative INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, pass TEXT NOT NULL, name TEXT, phone TEXT, email TEXT,
  group_id INTEGER REFERENCES user_groups(id), balance REAL DEFAULT 0, seconds INTEGER DEFAULT 0,
  disabled INTEGER DEFAULT 0, note TEXT, created INTEGER, last_login INTEGER);
CREATE TABLE IF NOT EXISTS host_groups (
  id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, rate_per_hour REAL DEFAULT 0, min_charge_seconds INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS hosts (
  id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, host_group_id INTEGER REFERENCES host_groups(id),
  maintenance INTEGER DEFAULT 0, mac TEXT, ip TEXT, last_seen INTEGER, note TEXT);
CREATE TABLE IF NOT EXISTS packages (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, minutes INTEGER NOT NULL, price REAL NOT NULL, enabled INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), host_id INTEGER REFERENCES hosts(id),
  started INTEGER, ended INTEGER, last_tick INTEGER, seconds_used INTEGER DEFAULT 0,
  time_bank_used INTEGER DEFAULT 0, cost REAL DEFAULT 0, rate REAL DEFAULT 0, end_reason TEXT);
CREATE TABLE IF NOT EXISTS product_groups (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, group_id INTEGER REFERENCES product_groups(id),
  price REAL NOT NULL, cost REAL DEFAULT 0, stock INTEGER DEFAULT 0, track_stock INTEGER DEFAULT 1,
  barcode TEXT, enabled INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY, operator_id INTEGER REFERENCES operators(id), opened INTEGER, closed INTEGER,
  open_cash REAL DEFAULT 0, close_cash REAL, expected_cash REAL, note TEXT);
CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY, user_id INTEGER, host_id INTEGER, operator_id INTEGER, shift_id INTEGER,
  total REAL, method TEXT, status TEXT DEFAULT 'paid', created INTEGER);
CREATE TABLE IF NOT EXISTS invoice_lines (
  id INTEGER PRIMARY KEY, invoice_id INTEGER REFERENCES invoices(id), product_id INTEGER, name TEXT, qty INTEGER, price REAL, cost REAL);
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY, ts INTEGER, user_id INTEGER, type TEXT, amount REAL DEFAULT 0, seconds INTEGER DEFAULT 0,
  method TEXT, note TEXT, operator_id INTEGER, shift_id INTEGER, ref_id INTEGER);
CREATE TABLE IF NOT EXISTS cash_moves (
  id INTEGER PRIMARY KEY, shift_id INTEGER, ts INTEGER, amount REAL, note TEXT);
CREATE TABLE IF NOT EXISTS apps (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, exe TEXT NOT NULL, args TEXT, category TEXT, enabled INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, stored TEXT NOT NULL, size INTEGER, sha256 TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY, ts INTEGER, actor TEXT, action TEXT, detail TEXT);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_tx_ts ON transactions(ts);
`);

function hash(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(String(pw), salt, 32).toString('hex');
}
function verify(pw, stored) {
  const [salt, h] = String(stored).split(':');
  if (!salt || !h) return false;
  const a = Buffer.from(crypto.scryptSync(String(pw), salt, 32).toString('hex'));
  const b = Buffer.from(h);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const now = () => Math.floor(Date.now() / 1000);

const DEFAULT_TERMS = `1. Use this computer lawfully. Illegal downloads, hacking and harassment are not allowed.
2. You are responsible for everything done under your account. Keep your password private.
3. Do not damage, open or change the computer, its settings or its software. You may be charged for damage.
4. Your session is billed by time at the posted rate. When your balance or time runs out the session ends, so save your work.
5. The cafe is not responsible for lost files or data. Do not save personal files on this computer; they are removed on logout.
6. For security and support, staff may view this computer's screen during your session.
7. Staff may end a session or refuse service if these rules are broken. Fees paid are not refunded in that case.`;

const DEFAULT_SETTINGS = {
  currency: '₹', upi_id: '', cafe_name: 'My Internet Cafe', order_theme: 'premium-dark', grace_seconds: '60', require_shift: '1',
  allow_guest_login: '0', min_session_balance: '0.10', idle_logout_minutes: '0',
  host_autoregister: '1', enroll_key: '', wallpaper: 'aurora',
  bill_name: '', bill_address: '', bill_phone: '', bill_gstin: '', bill_footer: 'Thank you! Visit again.', bill_prefix: 'INV-', bill_paper: '80mm',
  tax_mode: 'none', tax_time_cgst: '9', tax_time_sgst: '9', tax_food_cgst: '2.5', tax_food_sgst: '2.5',
  bill_extra_name: '', bill_extra_pct: '0', bill_extra_applies: 'both', bill_round: '0', backup_keep_days: '14', network_labels: '{}', network_vlans: '{}', staff_perms: '{}', allow_pc_nets: process.env.CAFE_PC_NETS || '', allow_staff_nets: process.env.CAFE_STAFF_NETS || '', repl_key: '', staff_pc_user: 'cafestaff', library_dirs: '[]', lancache_enabled: '0', lancache_size_gb: '500', lancache_dir: '/srv/lancache', lancache_ip: '', lancache_upstream_dns: '8.8.8.8', staff_pc_pass: '', terms_enabled: '1', terms_title: 'Terms and Conditions', terms_text: DEFAULT_TERMS, client_message: 'Welcome! Ask staff to create an account.',
  website_content: '{"name":"NEXUS ARENA","tagline":"A gaming lounge built for big plays, late-night sessions and the people you want on your team.","address":"","phone":"","email":"","hours":"","hourlyPrice":"","dayPrice":"","squadPrice":"","offers":[],"events":[]}'
};
const getSetting = (k) => { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? r.value : DEFAULT_SETTINGS[k]; };
const allSettings = () => { const o = { ...DEFAULT_SETTINGS }; for (const r of db.prepare('SELECT * FROM settings').all()) o[r.key] = r.value; return o; };
const setSetting = (k, v) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));

function seed() {
  if (db.prepare('SELECT COUNT(*) c FROM operators').get().c) return;
  const t = now();
  db.prepare('INSERT INTO operators(username,pass,role,created) VALUES(?,?,?,?)').run('admin', hash('admin'), 'admin', t);
  db.prepare('INSERT INTO operators(username,pass,role,created) VALUES(?,?,?,?)').run('staff', hash('staff'), 'staff', t);
  db.prepare('INSERT INTO user_groups(name,discount_pct) VALUES(?,?)').run('Member', 0);
  db.prepare('INSERT INTO user_groups(name,discount_pct) VALUES(?,?)').run('Student', 10);
  db.prepare('INSERT INTO host_groups(name,rate_per_hour) VALUES(?,?)').run('Standard', 2);
  db.prepare('INSERT INTO host_groups(name,rate_per_hour) VALUES(?,?)').run('VIP', 4);
  for (const [n, m, p] of [['1 hour', 60, 1.5], ['3 hours', 180, 4], ['5 hours', 300, 6], ['Night (8h)', 480, 7]])
    db.prepare('INSERT INTO packages(name,minutes,price) VALUES(?,?,?)').run(n, m, p);
  const pg = (n) => db.prepare('INSERT INTO product_groups(name) VALUES(?)').run(n).lastInsertRowid;
  const drinks = pg('Drinks'), snacks = pg('Snacks'), food = pg('Food');
  for (const [n, g, p, c, s] of [['Cola 330ml', drinks, 1.2, .6, 48], ['Water 500ml', drinks, .8, .3, 60], ['Coffee', drinks, 1.5, .5, 100],
    ['Potato chips', snacks, 1.0, .5, 30], ['Chocolate bar', snacks, 1.1, .6, 24], ['Instant noodles', food, 2.0, 1.0, 20]])
    db.prepare('INSERT INTO products(name,group_id,price,cost,stock) VALUES(?,?,?,?,?)').run(n, g, p, c, s);
  for (const [n, e, c] of [['Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'Internet'],
    ['Notepad', 'notepad.exe', 'Tools'], ['Calculator', 'calc.exe', 'Tools']])
    db.prepare('INSERT INTO apps(name,exe,category) VALUES(?,?,?)').run(n, e, c);
}
// migrations
try { db.exec('ALTER TABLE hosts ADD COLUMN token TEXT'); } catch (e) {}
try { db.exec('ALTER TABLE products ADD COLUMN image TEXT'); } catch (e) {}
try { db.exec('ALTER TABLE apps ADD COLUMN user_group_id INTEGER'); } catch (e) {}   // NULL = every user group
try { db.exec('ALTER TABLE apps ADD COLUMN host_group_id INTEGER'); } catch (e) {}   // NULL = every computer group
try { db.exec('ALTER TABLE hosts ADD COLUMN subnet TEXT'); } catch (e) {}          // e.g. 10.0.20.0/24, reported by the PC
try { db.exec('ALTER TABLE hosts ADD COLUMN local_ip TEXT'); } catch (e) {}       // the PC's own address (differs from ip behind NAT)
try { db.exec("ALTER TABLE files ADD COLUMN src TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE files ADD COLUMN kind TEXT DEFAULT 'file'"); } catch (e) {}
try { db.exec('ALTER TABLE hosts ADD COLUMN reserved INTEGER DEFAULT 0'); } catch (e) {}
try { db.exec('ALTER TABLE hosts ADD COLUMN reserved_note TEXT'); } catch (e) {}
try { db.exec('ALTER TABLE hosts ADD COLUMN wallpaper TEXT'); } catch (e) {}      // NULL = use the cafe-wide wallpaper
db.exec(`CREATE TABLE IF NOT EXISTS wallpapers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, data TEXT NOT NULL, created INTEGER)`);
db.exec(`CREATE TABLE IF NOT EXISTS cafe_payments (id INTEGER PRIMARY KEY, merchant_reference TEXT UNIQUE NOT NULL, provider_order_id TEXT UNIQUE, provider_link_id TEXT, host_id INTEGER, user_id INTEGER, kind TEXT NOT NULL, amount REAL NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, processed INTEGER)`);
db.exec(`CREATE TABLE IF NOT EXISTS pinelabs_webhook_events (webhook_id TEXT PRIMARY KEY, received INTEGER NOT NULL)`);
db.exec(`CREATE TABLE IF NOT EXISTS terms_log (id INTEGER PRIMARY KEY, ts INTEGER, user_id INTEGER, host_id INTEGER, version TEXT)`);
db.exec(`CREATE TABLE IF NOT EXISTS reservations (
  id INTEGER PRIMARY KEY, customer_name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT,
  host_id INTEGER NOT NULL REFERENCES hosts(id), start_at TEXT NOT NULL, end_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed', source TEXT NOT NULL DEFAULT 'offline',
  notes TEXT, created_by TEXT, created_at INTEGER NOT NULL, cancelled_at INTEGER, cancelled_by TEXT
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_reservations_host_time ON reservations(host_id,status,start_at,end_at)');
db.exec(`CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY, number TEXT, ts INTEGER, operator_id INTEGER, session_id INTEGER, total REAL, json TEXT)`);
seed();
// a random enrollment key is created once; new PCs must present it to register
if (!db.prepare("SELECT 1 FROM settings WHERE key='enroll_key'").get()) setSetting('enroll_key', crypto.randomBytes(5).toString('hex'));

if (!db.prepare("SELECT 1 FROM settings WHERE key='repl_key'").get()) setSetting('repl_key', crypto.randomBytes(16).toString('hex'));

function audit(actor, action, detail) {
  db.prepare('INSERT INTO audit(ts,actor,action,detail) VALUES(?,?,?,?)').run(now(), actor || 'system', action, typeof detail === 'string' ? detail : JSON.stringify(detail || {}));
}

module.exports = { db, hash, verify, now, getSetting, allSettings, setSetting, audit };
