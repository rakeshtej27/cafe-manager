// Builds a customer bill for one session: computer usage + food/drinks ordered during it,
// with CGST/SGST (or any two tax parts), an optional extra charge, and optional round-off.
const { db, now, allSettings } = require('./db');

const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) && n >= 0 ? n : 0; };

function cafeDetails(s) {
  return { name: s.bill_name || s.cafe_name || 'Internet Cafe', address: s.bill_address || '', phone: s.bill_phone || '', gstin: s.bill_gstin || '', footer: s.bill_footer || '' };
}

// amounts: { time, food } -> tax groups, extra charge, round-off, total (pure function, easy to test)
function compute(amounts, s) {
  const mode = ['exclusive', 'inclusive'].includes(s.tax_mode) ? s.tax_mode : 'none';
  const groups = [];
  const defs = [
    { key: 'time', label: 'Computer usage', cgst: num(s.tax_time_cgst), sgst: num(s.tax_time_sgst) },
    { key: 'food', label: 'Food & drinks', cgst: num(s.tax_food_cgst), sgst: num(s.tax_food_sgst) }
  ];
  let taxable = 0, tax = 0;
  const baseOf = {};
  for (const d of defs) {
    const amount = r2(amounts[d.key] || 0);
    if (amount <= 0) { baseOf[d.key] = 0; continue; }
    const rate = mode === 'none' ? 0 : d.cgst + d.sgst;
    let base = amount, cgst = 0, sgst = 0;
    if (rate > 0) {
      if (mode === 'inclusive') {
        base = r2(amount / (1 + rate / 100));
        const totalTax = r2(amount - base);
        cgst = r2(totalTax * (d.cgst / rate)); sgst = r2(totalTax - cgst);
      } else {
        cgst = r2(base * d.cgst / 100); sgst = r2(base * d.sgst / 100);
      }
    }
    baseOf[d.key] = base;
    taxable += base; tax += cgst + sgst;
    groups.push({ key: d.key, label: d.label, amount, base, cgstPct: mode === 'none' ? 0 : d.cgst, cgst, sgstPct: mode === 'none' ? 0 : d.sgst, sgst });
  }
  // extra charge (e.g. service charge) is always added on top of the taxable value of the chosen group(s)
  let extra = null;
  const ep = num(s.bill_extra_pct);
  if (s.bill_extra_name && ep > 0) {
    const on = s.bill_extra_applies === 'time' ? baseOf.time : s.bill_extra_applies === 'food' ? baseOf.food : baseOf.time + baseOf.food;
    extra = { name: s.bill_extra_name, pct: ep, amount: r2(on * ep / 100) };
  }
  const gross = r2((mode === 'inclusive' ? groups.reduce((a, g) => a + g.amount, 0) : taxable + tax) + (extra ? extra.amount : 0));
  const roundOff = s.bill_round === '1' ? r2(Math.round(gross) - gross) : 0;
  return { mode, groups, extra, taxable: r2(taxable), tax: r2(tax), subtotal: r2(amounts.time + amounts.food), roundOff, total: r2(gross + roundOff) };
}

function fmtDuration(sec) {
  sec = Math.max(0, Math.floor(sec)); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : m ? `${m}m ${String(x).padStart(2, '0')}s` : `${x}s`;
}

function buildBill(sessionId) {
  const s = db.prepare('SELECT * FROM sessions WHERE id=?').get(sessionId);
  if (!s) return null;
  const set = allSettings();
  const host = db.prepare('SELECT name FROM hosts WHERE id=?').get(s.host_id);
  const user = s.user_id ? db.prepare('SELECT username,name FROM users WHERE id=?').get(s.user_id) : null;
  const end = s.ended || now();
  const lines = [];
  const timeAmount = r2(s.cost);
  const seconds = s.ended ? (s.ended - s.started) : s.seconds_used;
  if (s.user_id || timeAmount > 0) {
    lines.push({ kind: 'time', desc: `Computer usage · ${host ? host.name : ''}`, detail: `${fmtDuration(s.seconds_used)} at ${s.rate}/hour`, qty: 1, rate: s.rate, amount: timeAmount });
    if (s.time_bank_used > 0) lines.push({ kind: 'info', desc: 'Prepaid package time used', detail: fmtDuration(s.time_bank_used), qty: 1, rate: 0, amount: 0 });
  }
  // food: paid invoices tied to this PC, or to this customer, during the session
  const inv = db.prepare(`SELECT id FROM invoices WHERE status='paid' AND created BETWEEN ? AND ? AND (host_id=? OR (user_id IS NOT NULL AND user_id=?)) ORDER BY id`)
    .all(s.started, end + 1, s.host_id, s.user_id || -1);
  let food = 0;
  for (const i of inv) for (const l of db.prepare('SELECT name,qty,price FROM invoice_lines WHERE invoice_id=?').all(i.id)) {
    const amount = r2(l.qty * l.price); food += amount;
    lines.push({ kind: 'food', desc: l.name, detail: '', qty: l.qty, rate: l.price, amount });
  }
  const c = compute({ time: timeAmount, food: r2(food) }, set);
  return {
    number: null, issued: now(), currency: set.currency, paper: set.bill_paper === 'a4' ? 'a4' : '80mm',
    cafe: cafeDetails(set),
    session: { id: s.id, host: host ? host.name : '', customer: user ? (user.name || user.username) : 'Staff', username: user ? user.username : '', started: s.started, ended: s.ended || null, active: !s.ended, duration: fmtDuration(seconds) },
    lines, ...c
  };
}

function createBill(sessionId, operatorId) {
  const b = buildBill(sessionId);
  if (!b) return null;
  const set = allSettings();
  const id = db.prepare('INSERT INTO bills(ts,operator_id,session_id,total,json) VALUES(?,?,?,?,?)').run(now(), operatorId || null, sessionId, b.total, '{}').lastInsertRowid;
  b.id = id;
  b.number = `${set.bill_prefix || 'INV-'}${String(id).padStart(5, '0')}`;
  db.prepare('UPDATE bills SET number=?, json=? WHERE id=?').run(b.number, JSON.stringify(b), id);
  return b;
}

module.exports = { compute, buildBill, createBill, r2 };
