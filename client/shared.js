// Small helpers used by every customer screen.
const $ = (id) => document.getElementById(id);
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (cur, n) => (cur || '') + (+n || 0).toFixed(2);
const dur = (x) => { x = Math.max(0, Math.floor(x)); const h = Math.floor(x / 3600), m = Math.floor(x % 3600 / 60), s = x % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0'); };
const hue = (n) => { let h = 0; for (const c of String(n)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
function applyWall(w) {
  const el = $('wall'); if (!el) return;
  w = w && typeof w === 'object' ? w : { key: w || 'slate' };
  if (w.key === 'custom' && w.data) { el.className = 'wall w-custom'; el.style.backgroundImage = 'url("' + w.data + '")'; }
  else { el.className = 'wall w-' + (w.key || 'slate'); el.style.backgroundImage = ''; }
  document.documentElement.classList.toggle('light-wall', w.key === 'paper');
}
