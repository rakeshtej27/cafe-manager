// Streams a folder as a tar archive without making a copy on disk, so a PC can unpack a game folder of any size.
// ustar headers, pax records for long / non-ASCII names, base-256 sizes for files over 8 GB (GNU tar and Windows tar.exe both read these).
const fs = require('fs'), path = require('path');
const { Readable } = require('stream');

const BLOCK = 512;
const oct = (n, len) => Buffer.from(n.toString(8).padStart(len - 1, '0') + '\0');
function header({ name, size, mtime, type, mode }) {
  const h = Buffer.alloc(BLOCK);
  let nm = Buffer.from(name), prefix = Buffer.alloc(0);
  if (nm.length > 100) {   // split at a slash into prefix + name when possible
    const cut = name.lastIndexOf('/', 100 + name.length - Buffer.byteLength(name) > 0 ? 155 : 155);
    const p = name.slice(0, cut), n = name.slice(cut + 1);
    if (cut > 0 && Buffer.byteLength(p) <= 155 && Buffer.byteLength(n) <= 100) { prefix = Buffer.from(p); nm = Buffer.from(n); } else nm = nm.subarray(0, 100);
  }
  nm.copy(h, 0); oct(mode, 8).copy(h, 100); oct(0, 8).copy(h, 108); oct(0, 8).copy(h, 116);
  if (size < 8 ** 11) oct(size, 12).copy(h, 124); else { h[124] = 0x80; let v = BigInt(size); for (let i = 135; i > 124; i--) { h[i] = Number(v & 0xffn); v >>= 8n; } }
  oct(Math.max(0, Math.floor(mtime)), 12).copy(h, 136);
  h.fill(0x20, 148, 156); h[156] = type.charCodeAt(0);
  h.write('ustar\0', 257, 'latin1'); h.write('00', 263, 'latin1'); prefix.copy(h, 345);
  let sum = 0; for (let i = 0; i < BLOCK; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
  return h;
}
function pax(name) {   // extended header carrying the full UTF-8 path
  const rec = (k, v) => { const body = ` ${k}=${v}\n`; let len = Buffer.byteLength(body) + 1; while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body); return Buffer.from(len + body); };
  const data = rec('path', name), pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
  return Buffer.concat([header({ name: 'PaxHeader/x', size: data.length, mtime: 0, type: 'x', mode: 0o644 }), data, Buffer.alloc(pad)]);
}
const needsPax = (n) => Buffer.byteLength(n) !== n.length || Buffer.byteLength(n) > 100;

// every regular file and directory below root (symlinks are skipped), in a stable order
async function* walk(root, rel = '') {
  const dir = path.join(root, rel);
  let ents; try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { return; }
  ents.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of ents) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) { yield { rel: r, dir: true }; yield* walk(root, r); }
    else if (e.isFile()) yield { rel: r, dir: false };
  }
}
async function* chunks(root) {
  for await (const f of walk(root)) {
    const full = path.join(root, f.rel); let st; try { st = await fs.promises.stat(full); } catch (e) { continue; }
    const name = f.dir ? f.rel + '/' : f.rel;
    if (needsPax(name)) yield pax(name);
    if (f.dir) { yield header({ name, size: 0, mtime: st.mtimeMs / 1000, type: '5', mode: 0o755 }); continue; }
    const size = st.size;
    yield header({ name, size, mtime: st.mtimeMs / 1000, type: '0', mode: 0o644 });
    let sent = 0;
    try {
      for await (const c of fs.createReadStream(full, { highWaterMark: 1 << 20 })) { if (sent + c.length > size) { yield c.subarray(0, size - sent); sent = size; break; } sent += c.length; yield c; }
    } catch (e) { /* file vanished: pad below so the archive stays valid */ }
    if (sent < size) yield Buffer.alloc(size - sent);   // file shrank or could not be read
    const pad = (BLOCK - (size % BLOCK)) % BLOCK; if (pad) yield Buffer.alloc(pad);
  }
  yield Buffer.alloc(BLOCK * 2);
}
const tarStream = (root) => Readable.from(chunks(root), { objectMode: false });

// size + a version string that changes when anything inside changes (used so PCs only fetch again after an edit)
async function summarize(root) {
  const crypto = require('crypto'), h = crypto.createHash('sha1'); let size = 0, count = 0;
  for await (const f of walk(root)) {
    if (f.dir) continue;
    try { const st = await fs.promises.stat(path.join(root, f.rel)); size += st.size; count++; h.update(f.rel + '|' + st.size + '|' + Math.floor(st.mtimeMs) + '\n'); } catch (e) {}
  }
  return { size, count, ver: h.digest('hex').slice(0, 20) };
}
module.exports = { tarStream, summarize };
