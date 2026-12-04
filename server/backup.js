// Consistent SQLite backups (safe while the server is running) with simple retention.
const fs = require('fs');
const path = require('path');
const { db, getSetting } = require('./db');

const dir = process.env.CAFE_BACKUP_DIR || path.join(__dirname, '..', 'backups');

async function runBackup() {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const file = path.join(dir, `cafe-${stamp}.db`);
  await db.backup(file);
  prune();
  return file;
}
function prune() {
  const keep = Math.max(1, +getSetting('backup_keep_days') || 14) * 86400 * 1000;
  for (const f of fs.readdirSync(dir)) {
    if (!/^cafe-.*\.db$/.test(f)) continue;
    const full = path.join(dir, f);
    if (Date.now() - fs.statSync(full).mtimeMs > keep) fs.unlinkSync(full);
  }
}
function schedule() {
  const t = setInterval(() => runBackup().catch((e) => console.error('backup failed', e.message)), 24 * 3600 * 1000);
  t.unref && t.unref();
  setTimeout(() => runBackup().catch(() => {}), 30 * 1000).unref();
}
module.exports = { runBackup, schedule };
