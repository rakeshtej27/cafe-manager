'use strict';
const crypto = require('crypto');
const { db, now, audit } = require('./db');
const engine = require('./engine');
const sandbox = 'https://pluraluat.v2.pinepg.in';
const production = 'https://api.pluralpay.in';
let cached = { token: '', expires: 0 };
const configured = () => !!(process.env.PINELABS_CLIENT_ID && process.env.PINELABS_CLIENT_SECRET && process.env.PINELABS_WEBHOOK_SECRET);
const base = () => process.env.PINELABS_BASE_URL || (process.env.PINELABS_ENV === 'production' ? production : sandbox);
const headers = () => ({ 'Content-Type': 'application/json', 'Request-ID': crypto.randomUUID(), 'Request-Timestamp': new Date().toISOString() });
async function token() {
  if (cached.token && cached.expires > Date.now() + 60000) return cached.token;
  const r = await fetch(base() + '/api/auth/v1/token', { method: 'POST', headers: headers(), body: JSON.stringify({ client_id: process.env.PINELABS_CLIENT_ID, client_secret: process.env.PINELABS_CLIENT_SECRET, grant_type: 'client_credentials' }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('Pine Labs authentication failed');
  cached = { token: j.access_token, expires: j.expires_at ? Date.parse(j.expires_at) : Date.now() + 3000000 };
  return cached.token;
}
async function call(path, payload) {
  const r = await fetch(base() + path, { method: 'POST', headers: { ...headers(), Authorization: 'Bearer ' + await token() }, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Pine Labs request failed: ' + (j.message || j.error || r.status));
  return j.data || j;
}
function snapshot(hostId, kind, input) {
  const host = engine.hostRow(hostId), live = engine.live.get(hostId);
  if (!host || !live || !live.online) throw new Error('Customer computer is not connected');
  if (kind === 'topup') {
    const amount = Math.round(Number(input.amount) * 100) / 100;
    if (!Number.isFinite(amount) || amount < 1 || amount > 50000) throw new Error('Enter an amount from ₹1 to ₹50,000');
    const session = live.sessionId && engine.sessionRow(live.sessionId);
    if (!session || !session.user_id) throw new Error('Sign in to a customer account before adding money');
    const user = engine.userRow(session.user_id);
    if (!user || user.disabled) throw new Error('Customer account is unavailable');
    return { hostId, kind, userId: user.id, amount, payload: {} };
  }
  if (kind !== 'food') throw new Error('Unknown payment type');
  const lines = [];
  for (const item of Array.isArray(input.items) ? input.items : []) {
    const p = db.prepare('SELECT * FROM products WHERE id=? AND enabled=1').get(+item.productId);
    const qty = Math.round(+item.qty);
    if (!p || !(qty > 0 && qty <= 20)) throw new Error('A selected product is unavailable');
    if (p.track_stock && p.stock < qty) throw new Error('Not enough stock for ' + p.name);
    lines.push({ productId: p.id, name: p.name, qty, price: p.price, cost: p.cost, trackStock: !!p.track_stock });
  }
  if (!lines.length) throw new Error('Your basket is empty');
  const session = live.sessionId && engine.sessionRow(live.sessionId);
  const amount = Math.round(lines.reduce((s, l) => s + l.price * l.qty, 0) * 100) / 100;
  if (amount < 1) throw new Error('Payment must be at least ₹1');
  return { hostId, kind, userId: session ? session.user_id : null, amount, payload: { lines } };
}
async function createCheckout(hostId, kind, input) {
  if (!configured()) throw new Error('Pine Labs is not configured on the server. Ask the cafe administrator.');
  const s = snapshot(hostId, kind, input || {});
  const reference = 'cafe-' + crypto.randomUUID();
  const body = { merchant_payment_link_reference: reference, amount: { value: Math.round(s.amount * 100), currency: 'INR' }, description: kind === 'topup' ? 'Cafe wallet top-up' : 'Cafe food order', allowed_payment_methods: ['UPI'], pre_auth: 'false', is_mcc_transaction: 'false' };
  if (process.env.CAFE_PUBLIC_URL) body.callback_url = process.env.CAFE_PUBLIC_URL.replace(/\/$/, '') + '/payment-return';
  const result = await call('/api/pay/v1/paymentlink', body);
  const url = result.payment_link_url || result.payment_link || result.short_url;
  const linkId = result.payment_link_id;
  if (!url || !linkId) throw new Error('Pine Labs did not return a checkout URL and payment link ID');
  db.prepare('INSERT INTO cafe_payments(merchant_reference,provider_order_id,provider_link_id,host_id,user_id,kind,amount,payload,status,created) VALUES(?,NULL,?,?,?,?,?,?,?,?)')
    .run(reference, linkId, s.hostId, s.userId, s.kind, s.amount, JSON.stringify(s.payload), 'pending', now());
  return { ok: true, paymentUrl: url, amount: s.amount, reference };
}
function verify(raw, h) {
  const secret = process.env.PINELABS_WEBHOOK_SECRET, id = h['webhook-id'], ts = h['webhook-timestamp'], sig = h['webhook-signature'];
  if (!secret || !id || !ts || !sig || !/^\d+$/.test(String(ts)) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const key = Buffer.from(secret, 'base64');
  const expected = crypto.createHmac('sha256', key).update(id + '.' + ts + '.' + raw.toString('utf8')).digest('base64');
  return String(sig).split(' ').some(part => {
    const supplied = part.replace(/^v1,/, ''), a = Buffer.from(expected), b = Buffer.from(supplied);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}
function fulfill(data, webhookId) {
  if (!data || data.status !== 'PROCESSED' || !data.order_id || !data.merchant_payment_link_reference) return { ignored: true };
  const reference = data.merchant_payment_link_reference;
  const p = reference && db.prepare('SELECT * FROM cafe_payments WHERE merchant_reference=?').get(String(reference));
  if (!p || p.status === 'processed') return { ignored: true };
  const amount = Number(data.amount && data.amount.value);
  if (!data.amount || data.amount.currency !== 'INR' || amount !== Math.round(p.amount * 100)) {
    audit('system', 'pinelabs.amount-mismatch', { orderId: data.order_id, webhookId });
    throw new Error('Pine Labs amount/currency mismatch');
  }
  const payload = JSON.parse(p.payload || '{}');
  db.transaction(() => {
    if (p.kind === 'topup') {
      const user = engine.userRow(p.user_id);
      if (!user || user.disabled) throw new Error('Wallet customer is unavailable');
      engine.adjust(p.user_id, { amount: p.amount, type: 'deposit', method: 'pinelabs', note: 'Pine Labs payment ' + p.provider_order_id });
      engine.emitHost(p.host_id, 'toast', { text: 'Payment received. ₹' + p.amount.toFixed(2) + ' added to your wallet.' });
      audit('system', 'pinelabs.wallet-credit', { paymentId: p.id, userId: p.user_id, amount: p.amount });
    } else {
      const lines = payload.lines || [];
      const total = Math.round(lines.reduce((s, l) => s + l.price * l.qty, 0) * 100) / 100;
      if (Math.abs(total - p.amount) > 0.001) throw new Error('Stored order total mismatch');
      const invoiceId = db.prepare('INSERT INTO invoices(user_id,host_id,operator_id,shift_id,total,method,created) VALUES(?,?,NULL,NULL,?,?,?)').run(p.user_id || null, p.host_id, total, 'upi', now()).lastInsertRowid;
      for (const l of lines) {
        db.prepare('INSERT INTO invoice_lines(invoice_id,product_id,name,qty,price,cost) VALUES(?,?,?,?,?,?)').run(invoiceId, l.productId, l.name, l.qty, l.price, l.cost || 0);
        if (l.trackStock) db.prepare('UPDATE products SET stock=MAX(0,stock-?) WHERE id=?').run(l.qty, l.productId);
      }
      const orderId = engine.orderSeq++;
      const host = engine.hostRow(p.host_id);
      engine.orders.set(orderId, { id: orderId, kind: 'food', hostId: p.host_id, userId: p.user_id, userName: null, paymentMethod: 'pinelabs', lines: lines.map(l => ({ productId: l.productId, name: l.name, qty: l.qty, price: l.price })), total, ts: now(), paid: true, invoiceId });
      engine.emit('order', engine.orders.get(orderId));
      engine.emitHost(p.host_id, 'toast', { text: 'Payment received. Your paid food order has been sent to the counter.' });
      audit('system', 'pinelabs.food-order', { paymentId: p.id, invoiceId, orderId, amount: total });
      engine.refreshProducts();
    }
    db.prepare("UPDATE cafe_payments SET status='processed',processed=?,provider_order_id=? WHERE id=? AND status='pending'").run(now(), String(data.order_id), p.id);
    db.prepare('INSERT INTO pinelabs_webhook_events(webhook_id,received) VALUES(?,?)').run(webhookId, now());
  })();
  engine.changed();
  return { processed: true };
}
function handleWebhook(req, res) {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  if (!verify(raw, req.headers)) return res.status(401).json({ error: 'Invalid Pine Labs webhook signature' });
  let event;
  try { event = JSON.parse(raw.toString('utf8')); } catch (_) { return res.status(400).json({ error: 'Invalid JSON' }); }
  const id = String(req.headers['webhook-id']);
  if (db.prepare('SELECT 1 FROM pinelabs_webhook_events WHERE webhook_id=?').get(id)) return res.json({ received: true, duplicate: true });
  try {
    const result = event.event === 'payment_link.processed' ? fulfill(event.data, id) : { ignored: true };
    if (result.ignored) db.prepare('INSERT OR IGNORE INTO pinelabs_webhook_events(webhook_id,received) VALUES(?,?)').run(id, now());
    return res.json({ received: true, ...result });
  } catch (e) {
    console.error('Pine Labs webhook failed:', e.message);
    return res.status(500).json({ error: 'Payment notification could not be processed; retry is safe' });
  }
}
module.exports = { configured, createCheckout, handleWebhook, verify };