// Fireworks: a $250 service charge, GST included, plus the couple's own
// budget with no GST added (the supplier's GST is inside it). Day-of
// Coordination: a starting price staff adjust per couple, never charged
// automatically from the Final Details Form.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-fw-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.JWT_SECRET = 'test-secret-fw';
process.env.NODE_ENV = 'test';

const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../db');
const fd = require('../services/finalDetails');
const extras = require('../services/extras');

const app = express();
app.use(express.json());
app.use('/api/addons', require('../routes/addons'));
app.use('/api/extras', require('../routes/extras'));
app.use('/api/final-details', require('../routes/finalDetails'));
app.use('/api/reports', require('../routes/reports'));
let server, base;
const adminId = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get().id;
const staff = 'Bearer ' + jwt.sign({ userId: adminId, email: 'jo@t', name: 'Jo', role: 'admin' }, process.env.JWT_SECRET);
test.before(() => new Promise(r => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); }); }));
test.after(() => { server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const call = async (method, url, body) => {
  const res = await fetch(base + url, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), authorization: staff } });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const addon = (like) => db.prepare('SELECT * FROM addons WHERE LOWER(name) LIKE ?').get(like);
let n = 0;
function couple(checkIn = '2027-07-02', checkOut = '2027-07-04') {
  const id = db.prepare("INSERT INTO couples (partner1_name, partner2_name, email, partner2_email, status) VALUES ('Lou', 'Max', ?, ?, 'booked')")
    .run(`fw${++n}a@t.test`, `fw${n}b@t.test`).lastInsertRowid;
  db.prepare("INSERT INTO bookings (couple_id, event_date, end_date, package_name) VALUES (?, ?, ?, '3-Day Weekend')").run(id, checkIn, checkOut);
  return id;
}

test('the fireworks and Day-of Coordination add-ons are set up once', () => {
  const fw = addon('%firework%');
  assert.equal(fw.price, 250);
  assert.equal(fw.plus_budget, 1);
  assert.equal(fw.price_includes_gst, 1);
  assert.equal(addon('%coordinat%').price_from, 1);
  for (const name of ['fireworks-service-plus-budget-v1', 'day-of-coordination-from-price-v1']) {
    assert.ok(db.prepare('SELECT 1 FROM app_migrations WHERE name = ?').get(name), name);
  }
});

test('a GST-included price splits so it adds back to exactly the price', () => {
  assert.deepEqual(extras.splitGstIncluded(250, 5), { net: 238.1, gst: 11.9 });
  for (const total of [1, 99.99, 250, 333.33, 1000, 1234.56]) {
    const { net, gst } = extras.splitGstIncluded(total, 5);
    assert.equal(Math.round((net + gst) * 100) / 100, total, String(total));
  }
});

test('staff bill fireworks: $250 all in, plus the budget with no GST on it', async () => {
  const id = couple();
  const fw = addon('%firework%');
  const missing = await call('POST', `/api/extras/couple/${id}`, { description: 'Fireworks', due_date: '2027-06-25', items: [{ addon_id: fw.id, quantity: 1 }] });
  assert.equal(missing.status, 400);
  assert.match(missing.body.error, /budget for the fireworks/);

  const r = await call('POST', `/api/extras/couple/${id}`, { description: 'Fireworks', due_date: '2027-06-25', items: [
    { addon_id: fw.id, quantity: 1, budget: 500 },
    { label: 'Extra trash run', quantity: 1, unit_price: 40 },
  ] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const inv = db.prepare('SELECT * FROM invoices WHERE couple_id = ?').get(id);
  const items = db.prepare('SELECT label, amount, kind, gst_free FROM invoice_items WHERE invoice_id = ? ORDER BY order_index').all(inv.id);
  assert.match(items[0].label, /Fireworks Display service charge \(\$250\.00 including GST\)/);
  assert.equal(items[0].amount, 238.1);
  assert.match(items[1].label, /budget for the fireworks \(the supplier's GST is included\)/);
  assert.equal(items[1].amount, 500);
  assert.equal(items[1].gst_free, 1);
  const gst = items.find(i => i.kind === 'gst');
  assert.equal(gst.amount, 13.9, '$11.90 inside the service charge + 5% of the $40 trash run');
  assert.equal(inv.amount, 792, '$250 + $500 + $40 + $2 GST');

  // The GST report counts only the real GST, not 5/105 of the fireworks budget.
  db.prepare("UPDATE invoices SET paid = 1, paid_at = '2027-06-20' WHERE id = ?").run(inv.id);
  const rep = await call('GET', '/api/reports/payments?from=2027-06-01&to=2027-06-30');
  const row = rep.body.rows.find(x => x.amount === 792);
  assert.equal(row.gst, 13.9);
  assert.equal(rep.body.gst, 13.9);
});

test('Final Details: couples choose fireworks with their budget; the invoice matches', async () => {
  const id = couple('2027-08-06', '2027-08-08');
  const fw = addon('%firework%');
  const offered = fd.offeredExtras('2027-08-06');
  const mine = offered.find(a => a.id === fw.id);
  assert.ok(mine && mine.plus_budget && mine.price_includes_gst, 'fireworks offered, with both flags');
  assert.ok(!offered.some(a => /coordinat/i.test(a.name)), 'Day-of Coordination is not on the form');

  const counts = { guests: 70, campers: 40, tents: 10, rvs: 2 };
  const noBudget = await call('POST', `/api/final-details/couple/${id}/submit`, { ...counts, confirmed_by: 'Lou by phone', extras: [{ addon_id: fw.id, quantity: 1 }] });
  assert.equal(noBudget.status, 400);
  assert.match(noBudget.body.error, /budget for the fireworks/);

  const q = await call('POST', `/api/final-details/couple/${id}/quote`, { ...counts, extras: [{ addon_id: fw.id, quantity: 3, budget: 600 }] });
  assert.equal(q.status, 200);
  assert.deepEqual(q.body.lines.map(l => l.amount), [238.1, 600], 'one display, whatever the quantity');
  assert.equal(q.body.gst, 11.9);
  assert.equal(q.body.total, 850);

  const s = await call('POST', `/api/final-details/couple/${id}/submit`, { ...counts, confirmed_by: 'Lou by phone', extras: [{ addon_id: fw.id, quantity: 1, budget: 600 }] });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const a = await call('POST', `/api/final-details/couple/${id}/approve`);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const inv = db.prepare('SELECT * FROM invoices WHERE couple_id = ?').get(id);
  assert.equal(inv.amount, 850, '$250 service charge (GST included) + $600 budget');
  const items = db.prepare('SELECT amount, kind, gst_free FROM invoice_items WHERE invoice_id = ? ORDER BY order_index').all(inv.id);
  assert.deepEqual(items.map(i => [i.amount, i.kind, i.gst_free]), [[238.1, 'item', 0], [600, 'item', 1], [11.9, 'gst', 0]]);
});

test('Day-of Coordination: a starting price staff adjust; the Packages flags can be changed', async () => {
  const id = couple('2027-09-03', '2027-09-05');
  const doc = addon('%coordinat%');
  const r = await call('POST', `/api/extras/couple/${id}`, { description: 'Coordination', due_date: '2027-08-20', items: [{ addon_id: doc.id, quantity: 1, unit_price: 900 }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const inv = db.prepare('SELECT * FROM invoices WHERE couple_id = ?').get(id);
  assert.equal(inv.amount, 945, '$900 agreed + 5% GST');
  const list = (await call('GET', '/api/addons')).body;
  assert.equal(list.find(a => a.id === doc.id).price_from, true);
  const off = await call('PUT', `/api/addons/${doc.id}`, { price_from: false });
  assert.equal(off.body.price_from, false);
  assert.ok(fd.offeredExtras('2027-09-03').some(a => a.id === doc.id), 'back on the form once it is a fixed price');
  await call('PUT', `/api/addons/${doc.id}`, { price_from: true });
  const created = await call('POST', '/api/addons', { name: 'Sparklers', price: 50, unit: 'flat', plus_budget: true, price_includes_gst: true });
  assert.equal(created.status, 201);
  assert.equal(created.body.plus_budget, true);
  assert.equal(created.body.price_includes_gst, true);
});

test("the couple's own Final Details link carries the fireworks settings", async () => {
  const id = couple('2027-10-01', '2027-10-03');
  const link = (await call('POST', `/api/final-details/couple/${id}/link`, {})).body.link;
  const token = link.split('/').pop();
  const res = await fetch(`${base}/api/final-details/public/${token}`);
  const body = await res.json();
  const fw = body.offered.find(a => /firework/i.test(a.name));
  assert.equal(fw.plus_budget, true, 'without it the couple sees a plain quantity box');
  assert.equal(fw.price_includes_gst, true);
  assert.ok(!body.offered.some(a => /coordinat/i.test(a.name)));
  // A saved draft keeps the budget when the couple opens their link again.
  await call('PUT', `/api/final-details/couple/${id}`, { guests: 60, extras: [{ addon_id: fw.id, quantity: 1, budget: 450 }] });
  const again = await (await fetch(`${base}/api/final-details/public/${token}`)).json();
  assert.deepEqual(again.values.extras.map(e => [e.budget, e.plus_budget]), [[450, true]]);
});
