// The booking questionnaire, sent from the CRM: one click emails the couple a
// private link with what the CRM knows filled in, and their answers fill their
// record and ask staff to send a proposal.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-bq-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.JWT_SECRET = 'test-secret-bq';
process.env.NODE_ENV = 'test';

const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../db');

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/api/forms', require('../routes/forms'));
app.use('/api/inquire', require('../routes/inquire'));
let server, base;
const staff = 'Bearer ' + jwt.sign({ userId: 1, email: 'a@test', name: 'Shannon', role: 'admin' }, process.env.JWT_SECRET);
test.before(() => new Promise(r => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); }); }));
test.after(() => { server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function call(method, url, body, auth = staff) {
  const res = await fetch(base + url, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(auth ? { authorization: auth } : {}) } });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const pkg3 = () => db.prepare("SELECT name FROM packages WHERE name LIKE '3-Day%' AND is_active = 1").get().name;

test('staff send the questionnaire; it starts with what the CRM knows', async () => {
  const id = db.prepare(`INSERT INTO couples (partner1_name, partner2_name, email, phone, status, wedding_date, guest_count)
    VALUES ('Nora', 'Theo', 'nora@test.invalid', '780-555-0100', 'inquiry', '2031-07-12', 60)`).run().lastInsertRowid;
  assert.equal((await call('POST', '/api/forms/booking-questionnaire/send', { couple_id: id }, null)).status, 401, 'staff only');
  const r = await call('POST', '/api/forms/booking-questionnaire/send', { couple_id: id, send: false });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.path, /^\/form\/[a-f0-9]{48}$/);

  const page = await call('GET', `/api/forms/public/${r.body.path.slice(6)}`, null, null);
  assert.equal(page.status, 200);
  assert.equal(page.body.form.title, 'Booking questionnaire');
  const field = (label) => page.body.fields.find(f => f.label === label);
  assert.equal(field('Client 1 full name').value, 'Nora');
  assert.equal(field('Email').value, 'nora@test.invalid');
  assert.equal(field('Wedding / event date').value, '2031-07-12');
  assert.equal(field('Wedding / event date').field_type, 'date');
  assert.equal(field('Ceremony & reception guests').value, '60');
  assert.equal(field('Package').field_type, 'select');
  assert.ok(JSON.parse(field('Package').options).includes(pkg3()), 'the venue packages are the choices');
  assert.equal(field('Booking form year'), undefined, 'the form year is not shown to couples');

  // Sending again re-sends the same questionnaire with a new link.
  const again = await call('POST', '/api/forms/booking-questionnaire/send', { couple_id: id, send: false });
  assert.equal(again.body.assignment_id, r.body.assignment_id);
  assert.equal((await call('GET', `/api/forms/public/${r.body.path.slice(6)}`, null, null)).status, 404, 'the old link stops working');
  assert.equal((await call('POST', '/api/forms/booking-questionnaire/send', { couple_id: 99999 })).status, 404);
});

test("the couple's answers fill their record and ask staff for a proposal", async () => {
  const id = db.prepare("SELECT id FROM couples WHERE email = 'nora@test.invalid'").get().id;
  const { body } = await call('POST', '/api/forms/booking-questionnaire/send', { couple_id: id, send: false });
  const token = body.path.slice(6);
  const page = (await call('GET', `/api/forms/public/${token}`, null, null)).body;
  const byLabel = Object.fromEntries(page.fields.map(f => [f.label, f.id]));
  const answers = Object.fromEntries(page.fields.filter(f => f.value).map(f => [f.id, f.value]));

  const missing = await call('POST', `/api/forms/public/${token}`, { answers }, null);
  assert.equal(missing.status, 400, 'the package is required');
  assert.match(missing.body.error, /Package/);

  Object.assign(answers, {
    [byLabel['Package']]: pkg3(), [byLabel['Wedding / event date']]: '2031-08-16',
    [byLabel['Check-in date']]: '2031-08-15', [byLabel['Check-out date']]: '2031-08-17',
    [byLabel['Ceremony & reception guests']]: '72', [byLabel['DJ or band?']]: 'Yes', [byLabel['Their vision']]: 'Lanterns in the trees',
  });
  const ok = await call('POST', `/api/forms/public/${token}`, { answers }, null);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));

  const c = db.prepare('SELECT * FROM couples WHERE id = ?').get(id);
  assert.equal(c.wedding_date, '2031-08-16', 'before booking, the couple’s new date replaces the old one');
  assert.equal(c.venue_package, pkg3());
  assert.equal(c.guest_count, 72);
  assert.equal(c.checkin_date, '2031-08-15');
  assert.equal(c.checkout_date, '2031-08-17');
  assert.match(c.notes, /Booking questionnaire \(sent from the CRM\)[\s\S]*Their vision: Lanterns in the trees/);
  const tasks = db.prepare("SELECT * FROM tasks WHERE couple_id = ? AND title = 'Review booking questionnaire and send proposal'").all(id);
  assert.equal(tasks.length, 1);
  assert.match(tasks[0].description, /check-in 2031-08-15, 72 guests/);

  // Changing an answer later does not add a second task, and the year stays.
  answers[byLabel['Ceremony & reception guests']] = '80';
  assert.equal((await call('POST', `/api/forms/public/${token}`, { answers }, null)).status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM tasks WHERE couple_id = ? AND title = 'Review booking questionnaire and send proposal'").get(id).n, 1);
  assert.equal(db.prepare('SELECT guest_count FROM couples WHERE id = ?').get(id).guest_count, 80);
});

test('once booked, answers only fill gaps', async () => {
  const id = db.prepare(`INSERT INTO couples (partner1_name, partner2_name, email, status, wedding_date)
    VALUES ('Bo', 'Cy', 'bo@test.invalid', 'booked', '2031-09-13')`).run().lastInsertRowid;
  const { body } = await call('POST', '/api/forms/booking-questionnaire/send', { couple_id: id, send: false });
  const token = body.path.slice(6);
  const page = (await call('GET', `/api/forms/public/${token}`, null, null)).body;
  const byLabel = Object.fromEntries(page.fields.map(f => [f.label, f.id]));
  const answers = Object.fromEntries(page.fields.filter(f => f.value).map(f => [f.id, f.value]));
  Object.assign(answers, { [byLabel['Package']]: pkg3(), [byLabel['Wedding / event date']]: '2031-10-11', [byLabel['Ceremony & reception guests']]: '50' });
  assert.equal((await call('POST', `/api/forms/public/${token}`, { answers }, null)).status, 200);
  const c = db.prepare('SELECT * FROM couples WHERE id = ?').get(id);
  assert.equal(c.wedding_date, '2031-09-13', 'a booked date is not moved');
  assert.equal(c.guest_count, 50, 'an empty field is filled');
  assert.equal(c.status, 'booked');
});

test('the website questionnaire and the CRM one share one form', async () => {
  await fetch(`${base}/api/inquire/booking-request`, { method: 'POST', body: new URLSearchParams({
    bookingForm: '2031', client1Name: 'Web', client2Name: 'Site', email: 'web@test.invalid', package: '5-Day Weekend', eventDate: '13/09/2031' }) });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM forms WHERE system_key = 'booking-request'").get().n, 1);
  const fid = db.prepare("SELECT id FROM forms WHERE system_key = 'booking-request'").get().id;
  const dupes = db.prepare('SELECT field_key, COUNT(*) n FROM form_fields WHERE form_id = ? GROUP BY field_key HAVING n > 1').all(fid);
  assert.deepEqual(dupes, [], 'no question is added twice');
  const filed = db.prepare(`SELECT r.value FROM form_responses r JOIN form_fields ff ON ff.id = r.field_id
    JOIN form_assignments fa ON fa.id = r.assignment_id JOIN couples c ON c.id = fa.couple_id
    WHERE c.email = 'web@test.invalid' AND ff.field_key = 'eventDate'`).get();
  assert.equal(filed.value, '2031-09-13', 'website dates are filed so the date box shows them');
});
