// File access for staff, called only through the server's authenticated "fs" request on this PC's own connection.
// Runs with the rights of the account the client runs as. Everything is size-limited.
const fs = require('fs');
const path = require('path');
const os = require('os');

const bad = (m) => { throw new Error(m); };
const norm = (p) => { p = String(p || ''); if (p.includes('\0') || p.length > 1024) bad('Bad path'); return p; };

function drives() {
  if (process.platform !== 'win32') return [{ name: '/', dir: true, size: 0, mtime: 0 }];
  const out = []; for (const L of 'CDEFGHIJKLMNOPQRSTUVWXYZ') { try { if (fs.existsSync(L + ':\\')) out.push({ name: L + ':\\', dir: true, size: 0, mtime: 0 }); } catch (e) {} }
  return out;
}
function list(p) {
  p = norm(p);
  if (!p) return { path: '', parent: null, entries: drives(), home: os.homedir() };
  const full = path.resolve(p);
  let names; try { names = fs.readdirSync(full, { withFileTypes: true }); } catch (e) { bad(e.code === 'EACCES' || e.code === 'EPERM' ? 'No permission to open this folder' : 'Cannot open: ' + e.message); }
  const entries = [];
  for (const d of names.slice(0, 4000)) {
    let st = null; try { st = fs.statSync(path.join(full, d.name)); } catch (e) {}
    entries.push({ name: d.name, dir: d.isDirectory() || (st ? st.isDirectory() : false), size: st && !st.isDirectory() ? st.size : 0, mtime: st ? Math.floor(st.mtimeMs / 1000) : 0 });
  }
  entries.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const parent = path.dirname(full); return { path: full, parent: parent === full ? '' : parent, entries, truncated: names.length > 4000 };
}
function read(p, offset, length) {
  p = norm(p); const st = fs.statSync(p); if (!st.isFile()) bad('Not a file');
  length = Math.min(Math.max(+length || 0, 1), 1024 * 1024); offset = Math.max(+offset || 0, 0);
  const fd = fs.openSync(p, 'r');
  try { const buf = Buffer.alloc(length); const n = fs.readSync(fd, buf, 0, length, offset); return { size: st.size, data: buf.subarray(0, n).toString('base64'), eof: offset + n >= st.size }; }
  finally { fs.closeSync(fd); }
}
function write(p, offset, data) {
  p = norm(p); offset = Math.max(+offset || 0, 0);
  const buf = Buffer.from(String(data || ''), 'base64'); if (buf.length > 1024 * 1024) bad('Chunk too large');
  const fd = fs.openSync(p, offset === 0 ? 'w' : 'r+');
  try { fs.writeSync(fd, buf, 0, buf.length, offset); } finally { fs.closeSync(fd); }
  return { ok: true };
}
function handle(m) {
  switch (m.op) {
    case 'list': return list(m.path);
    case 'read': return read(m.path, m.offset, m.length);
    case 'write': return write(m.path, m.offset, m.data);
    case 'mkdir': fs.mkdirSync(norm(m.path), { recursive: true }); return { ok: true };
    case 'delete': { const p = norm(m.path); if (!p || path.dirname(path.resolve(p)) === path.resolve(p)) bad('Refusing to delete a drive root'); fs.rmSync(p, { recursive: true, force: true }); return { ok: true }; }
    case 'rename': fs.renameSync(norm(m.path), norm(m.to)); return { ok: true };
    default: bad('Unknown file action');
  }
}
module.exports = { handle, list, read, write };
