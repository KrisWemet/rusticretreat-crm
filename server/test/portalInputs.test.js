// What a couple can add and change from their portal: their total budget,
// phone numbers, vendor arrival times, and files they send the venue.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-pin-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.JWT_SECRET = 'test-secret-portal-inputs';
process.env.NODE_ENV = 'test';
process.env.ENABLE_COUPLE_PORTAL = '1';

const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../db');
const app = express();
app.use(express.json());
app.use('/api/portal', require('../routes/portal'));
app.use('/api/budget', require('../routes/budget'));
app.use('/api/vendors', require('../routes/vendors'));
app.use('/api/couple-files', require('../routes/coupleFiles'));
app.use('/api/couples', require('../routes/couples'));
let server, base;
test.before(() => new Promise(r => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); }); }));
test.after(() => { server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const id = db.prepare("INSERT INTO couples (partner1_name, partner2_name, email, partner2_email, phone, status, password_hash) VALUES ('Ivy', 'Noah', 'ivy@x.test', 'noah@x.test', '780-555-0100', 'booked', 'x')").run().lastInsertRowid;
const couple = 'Bearer ' + jwt.sign({ coupleId: id, email: 'ivy@x.test' }, process.env.JWT_SECRET);
const adminId = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get().id;
const staff = 'Bearer ' + jwt.sign({ userId: adminId, email: 's@t', name: 'Shannon', role: 'admin' }, process.env.JWT_SECRET);
const call = async (method, url, body, auth = couple) => {
  const res = await fetch(base + url, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(auth ? { authorization: auth } : {}) } });
  const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: res.status, body: j };
};

test('a couple sets their own total budget', async () => {
  assert.equal((await call('PUT', '/api/budget/portal/total', { budget_total: '18,500' })).body.budget_total, 18500);
  assert.equal((await call('GET', '/api/budget/portal')).body.budget_total, 18500);
  assert.equal((await call('PUT', '/api/budget/portal/total', { budget_total: 'lots' })).status, 400);
  assert.equal((await call('PUT', '/api/budget/portal/total', { budget_total: 5 }, null)).status, 401);
});

test('a couple keeps their phone numbers up to date, but not their emails', async () => {
  const r = await call('PUT', '/api/portal/contact', { phone: '780-555-0111', partner2_phone: '780-555-0122', email: 'evil@x.test' });
  assert.equal(r.status, 200);
  const c = db.prepare('SELECT * FROM couples WHERE id = ?').get(id);
  assert.equal(c.phone, '780-555-0111');
  assert.equal(c.partner2_phone, '780-555-0122');
  assert.equal(c.email, 'ivy@x.test', 'the sign-in email is not changed from the portal');
  assert.equal((await call('GET', '/api/portal/contact')).body.partner2_email, 'noah@x.test');
});

test('a vendor the couple adds keeps its arrival time', async () => {
  const r = await call('POST', '/api/vendors/portal', { vendor_type: 'Cake', business_name: 'Sweet Pine', arrival_time: '14:30' });
  assert.equal(r.status, 201);
  assert.equal(r.body.arrival_time, '14:30');
});

test('a couple uploads a file for the venue; it is on their record and they can download it', async () => {
  const form = new FormData();
  form.append('category', 'Insurance');
  form.append('file', new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }), 'insurance.pdf');
  const up = await fetch(`${base}/api/couple-files/portal`, { method: 'POST', body: form, headers: { authorization: couple } });
  assert.equal(up.status, 201);
  const row = await up.json();
  assert.equal(row.category, 'Insurance');
  assert.equal(row.uploaded_by, 'couple');
  // Listed for the couple, marked as theirs, and downloadable.
  const mine = (await call('GET', '/api/portal/files')).body;
  assert.equal(mine[0].filename, 'insurance.pdf');
  assert.equal(mine[0].by_couple, 1);
  assert.equal((await fetch(`${base}/api/portal/files/${row.id}`, { headers: { authorization: couple } })).status, 200);
  // And on the couple's record for staff.
  assert.ok((await call('GET', `/api/couple-files/couple/${id}`, null, staff)).body.some(f => f.id === row.id));
  // Unsupported types and anonymous uploads are refused.
  const bad = new FormData(); bad.append('file', new Blob(['x'], { type: 'application/x-msdownload' }), 'virus.exe');
  assert.equal((await fetch(`${base}/api/couple-files/portal`, { method: 'POST', body: bad, headers: { authorization: couple } })).status, 400);
  assert.equal((await fetch(`${base}/api/couple-files/portal`, { method: 'POST', body: form })).status, 401);
});

test('staff view a couple’s budget and checklist but cannot change them', async () => {
  const item = (await call('POST', '/api/budget/portal', { category: 'Flowers', description: 'Arch', estimated_cost: 500 })).body;
  assert.equal((await call('GET', `/api/budget/couple/${id}`, null, staff)).body.items.some(i => i.id === item.id), true, 'staff can see it');
  assert.equal((await call('PUT', `/api/budget/${item.id}`, { actual_cost: 1 }, staff)).status, 403);
  assert.equal((await call('DELETE', `/api/budget/${item.id}`, null, staff)).status, 403);
  assert.equal((await call('POST', `/api/budget/couple/${id}`, { category: 'X', description: 'Y' }, staff)).status, 403);
  // The total budget is the couple's too: the staff Edit form leaves it alone.
  const before = db.prepare('SELECT budget_total FROM couples WHERE id = ?').get(id).budget_total;
  assert.equal((await call('PUT', `/api/couples/${id}`, { notes: 'Called them', budget_total: 1 }, staff)).status, 200);
  assert.equal(db.prepare('SELECT budget_total FROM couples WHERE id = ?').get(id).budget_total, before);
  // The couple still edits their own.
  assert.equal((await call('PUT', `/api/budget/${item.id}`, { actual_cost: 450 })).body.actual_cost, 450);
});
