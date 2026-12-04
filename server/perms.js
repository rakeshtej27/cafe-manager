// What staff accounts may do without asking an admin. Admins can always do everything.
// Stored as the JSON setting "staff_perms"; edited by an admin under Setup > Permissions.
const { getSetting } = require('./db');
const LABELS = {
  control: 'take control of a PC (mouse and keyboard)',
  diag: 'run diagnostics on a PC',
  files: 'browse and change files on a PC',
  pc_admin: 'open staff mode (full desktop) on a PC',
  noncash: 'change a balance without cash'
};
const DEFAULTS = { control: true, diag: true, files: true, pc_admin: true, noncash: false };
function staffPerms() {
  let s = {}; try { s = JSON.parse(getSetting('staff_perms') || '{}'); } catch (e) {}
  const out = {}; for (const k of Object.keys(DEFAULTS)) out[k] = k in s ? !!s[k] : DEFAULTS[k];
  return out;
}
function permsOf(op) {
  if (op && op.role === 'admin') return Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, true]));
  return staffPerms();
}
const can = (op, p) => !!(op && permsOf(op)[p]);
module.exports = { LABELS, DEFAULTS, staffPerms, permsOf, can };
