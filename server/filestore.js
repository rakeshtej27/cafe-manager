// Files the cafe shares with its PCs. Three kinds of entry:
//   uploaded   copied into the server's data folder through the console (any size)
//   linked     a file or folder that already sits on the server's disk, used in place (no copy); only folders under the "library" roots can be linked
//   imported   pulled from a PC through the console's file browser; stored like an upload
// A folder is sent to a PC as a streamed tar, so it never needs space for a copy and has no size limit.
const fs = require('fs'), path = require('path');
const { db } = require('./db');
const { getSetting } = require('./db');
const tarlib = require('./tar');

const dir = path.join(require('./cluster').dataDir, 'uploads');
const clean = (n) => String(n || '').replace(/[\\/:*?"<>|\r\n\0]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file';
const free = (d) => { try { fs.mkdirSync(d, { recursive: true }); const s = fs.statfsSync(d); return Number(s.bavail) * Number(s.bsize); } catch (e) { return Infinity; } };

const roots = () => { try { return JSON.parse(getSetting('library_dirs') || '[]').filter((x) => typeof x === 'string' && x); } catch (e) { return []; } };
// the real path of p when it lies inside a library root (symlinks resolved), else null
function inRoot(p) {
  let real; try { real = fs.realpathSync(path.resolve(String(p || ''))); } catch (e) { return null; }
  for (const r of roots()) {
    let rr; try { rr = fs.realpathSync(r); } catch (e) { continue; }
    const rel = path.relative(rr, real);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return real;
  }
  return null;
}
const sums = new Map();   // folder summaries are cached briefly: walking a big game folder takes a moment
async function describe(row) {
  if (!row) return null;
  if (!row.src) return { kind: 'file', name: row.name, size: row.size, ver: row.sha256, sha: row.sha256, file: path.join(dir, row.stored) };
  const real = inRoot(row.src);
  if (!real) return { error: 'The folder is no longer inside a library folder (or is missing) on the server' };
  const st = fs.statSync(real);
  if (st.isDirectory()) {
    let c = sums.get(real); if (!c || Date.now() - c.t > 30000) { c = { t: Date.now(), v: await tarlib.summarize(real) }; sums.set(real, c); }
    return { kind: 'dir', name: row.name, size: c.v.size, ver: 'd' + c.v.ver, sha: '', real };
  }
  return { kind: 'file', name: row.name, size: st.size, ver: `f${st.size}-${Math.floor(st.mtimeMs)}`, sha: '', file: real };
}
module.exports = { dir, clean, free, roots, inRoot, describe };
