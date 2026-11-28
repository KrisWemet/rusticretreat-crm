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
app.use('/api/contracts', require('../routes/contracts'));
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
  assert.equal(field('Client 1: Full legal name').value, 'Nora');
  assert.equal(field('Client 1: Email address').value, 'nora@test.invalid');
  assert.equal(field('Wedding / event date').value, '2031-07-12');
  assert.equal(field('Wedding / event date').field_type, 'date');
  assert.equal(field('Estimated ceremony & reception guest count').value, '60');
  assert.equal(field('Which package are you interested in?').field_type, 'select');
  assert.ok(JSON.parse(field('Which package are you interested in?').options).includes(pkg3()), 'the venue packages are the choices');
  assert.equal(field('Booking form year'), undefined, 'website-only questions are not shown to couples');
  assert.equal(field('DJ or band?'), undefined);
  // The venue's own questionnaire: its intro, sections and help lines.
  assert.match(page.body.form.description, /^Thank you so much for touring Rustic Retreat/);
  assert.match(page.body.form.closing, /we will prepare your contract/);
  assert.equal(field('Client 1: Full legal name').section_title, '1. Your Details');
  assert.match(field('Estimated ceremony & reception guest count').section_intro, /hard cap is 100 guests/);
  assert.match(field('Check-in date').help_text, /8:00 AM/);
  assert.deepEqual(JSON.parse(field('Are you interested in Full Wedding Planning Services?').options),
    ['Full Wedding Planning', 'Day-Of Coordination', 'Not sure yet', 'Not interested at this time']);
  assert.deepEqual(page.body.fields.filter(f => f.section_title).map(f => f.section_title), ['1. Your Details', '2. Your Event',
    '3. Package & Access', '4. Guest Counts', '5. On-Site Contacts', '6. Activities & Special Requests', '7. Fireworks Interest',
    '8. Planning Support', '9. A Bit About You', '10. Anything Else?']);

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
  assert.match(missing.body.error, /Which package/);

  Object.assign(answers, {
    [byLabel['Which package are you interested in?']]: pkg3(), [byLabel['Wedding / event date']]: '2031-08-16',
    [byLabel['Check-in date']]: '2031-08-15', [byLabel['Check-out date']]: '2031-08-17',
    [byLabel['Estimated ceremony & reception guest count']]: '72', [byLabel['Client 2: Email address']]: 'Theo@Test.invalid', [byLabel['Tell us a little about your vision for your day']]: 'Lanterns in the trees',
  });
  const ok = await call('POST', `/api/forms/public/${token}`, { answers }, null);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));

  const c = db.prepare('SELECT * FROM couples WHERE id = ?').get(id);
  assert.equal(c.wedding_date, '2031-08-16', 'before booking, the couple’s new date replaces the old one');
  assert.equal(c.venue_package, pkg3());
  assert.equal(c.guest_count, 72);
  assert.equal(c.checkin_date, '2031-08-15');
  assert.equal(c.checkout_date, '2031-08-17');
  assert.equal(c.partner2_email, 'theo@test.invalid', 'partner 2’s email is saved');
  assert.match(c.notes, /Booking questionnaire \(sent from the CRM\)[\s\S]*Their vision: Lanterns in the trees/);
  const tasks = db.prepare("SELECT * FROM tasks WHERE couple_id = ? AND title = 'Review booking questionnaire and send the contract'").all(id);
  assert.equal(tasks.length, 1);
  assert.match(tasks[0].description, /check-in 2031-08-15, 72 guests/);

  // Changing an answer later does not add a second task, and the year stays.
  answers[byLabel['Estimated ceremony & reception guest count']] = '80';
  assert.equal((await call('POST', `/api/forms/public/${token}`, { answers }, null)).status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM tasks WHERE couple_id = ? AND title = 'Review booking questionnaire and send the contract'").get(id).n, 1);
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
  Object.assign(answers, { [byLabel['Which package are you interested in?']]: pkg3(), [byLabel['Wedding / event date']]: '2031-10-11', [byLabel['Estimated ceremony & reception guest count']]: '50' });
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

test('an older questionnaire on file is rewritten to the venue’s wording, answers kept', () => {
  const forms = require('../services/forms');
  const fid = db.prepare("SELECT id FROM forms WHERE system_key = 'booking-request'").get().id;
  const pkgField = db.prepare("SELECT id FROM form_fields WHERE form_id = ? AND field_key = 'package'").get(fid).id;
  const answers = db.prepare('SELECT COUNT(*) n FROM form_responses WHERE field_id = ?').get(pkgField).n;
  db.prepare("UPDATE forms SET system_version = 1, title = 'Website booking request' WHERE id = ?").run(fid);
  db.prepare("UPDATE form_fields SET label = 'Package', order_index = 99, section_title = NULL WHERE id = ?").run(pkgField);
  forms.ensureSystemForm('booking-request');
  const f = db.prepare('SELECT * FROM form_fields WHERE id = ?').get(pkgField);
  assert.equal(f.label, 'Which package are you interested in?');
  assert.equal(f.section_title, '3. Package & Access');
  assert.equal(db.prepare('SELECT title FROM forms WHERE id = ?').get(fid).title, 'Booking questionnaire');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM form_responses WHERE field_id = ?').get(pkgField).n, answers, 'answers are kept');
});

test('a contract made straight after the questionnaire fills in from it (no proposal needed)', async () => {
  const id = db.prepare(`INSERT INTO couples (partner1_name, partner2_name, email, phone, status)
    VALUES ('Ivy', 'Jude', 'ivy@test.invalid', '780-555-0300', 'inquiry')`).run().lastInsertRowid;
  const { body } = await call('POST', '/api/forms/booking-questionnaire/send', { couple_id: id, send: false });
  const token = body.path.slice(6);
  const page = (await call('GET', `/api/forms/public/${token}`, null, null)).body;
  const f = Object.fromEntries(page.fields.map(x => [x.field_key, x.id]));
  const answers = Object.fromEntries(page.fields.filter(x => x.value).map(x => [x.id, x.value]));
  Object.assign(answers, {
    [f.package]: pkg3(), [f.eventDate]: '2027-08-14', [f.checkinDate]: '2027-08-13', [f.checkoutDate]: '2027-08-15',
    [f.client2Phone]: '780-555-0301', [f.client2Email]: 'jude@test.invalid', [f.address]: '1 Spruce Rd', [f.city]: 'Gunn',
    [f.province]: 'AB', [f.postal]: 'T0E 1A0', [f.contactPref]: 'Text message', [f.eventType]: 'Wedding Weekend',
    [f.contact1Name]: 'Sam Lee', [f.contact1Role]: 'Maid of honour', [f.contact1Phone]: '780-555-0302',
    [f.contact2Name]: 'Ray Ito', [f.contact2Role]: 'Best man', [f.contact2Phone]: '780-555-0303',
    [f.fireworks]: 'Maybe, let’s discuss later!', [f.planningSupport]: 'Day-Of Coordination', [f.guestCount]: '64',
  });
  assert.equal((await call('POST', `/api/forms/public/${token}`, { answers }, null)).status, 200);

  const made = await call('POST', '/api/contracts', { couple_id: id, title: 'Venue agreement', template_packet: 'rental-2027' });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const v = require('../services/contractTemplate').getValues(made.body.id).values;
  assert.equal(v.event_date, '2027-08-14');
  assert.equal(v.setup_date, '2027-08-13', 'check-in from the questionnaire, with no booking yet');
  assert.equal(v.teardown_date, '2027-08-15');
  assert.equal(v.setup_time, '08:00', 'standard check-in time');
  assert.equal(v.teardown_time, '20:00', 'standard check-out time');
  const { missingRequired, getPacket } = require('../services/contractTemplate');
  assert.deepEqual(missingRequired(getPacket('rental-2027'), v, 'venue').map(f => f.key), [], 'nothing left for the venue to fill in');
  assert.ok(v.package && v.total_package_fee, 'package and its fee');
  assert.equal(v.client2_phone, '780-555-0301');
  assert.equal(v.client2_email, 'jude@test.invalid');
  assert.equal(v.mailing_address, '1 Spruce Rd');
  assert.equal(v.city, 'Gunn');
  assert.equal(v.postal_code, 'T0E 1A0');
  assert.equal(v.event_type, 'Wedding');
  assert.equal(v.onsite1_name, 'Sam Lee');
  assert.equal(v.onsite2_relationship, 'Best man');
  assert.equal(v.fireworks_interest, 'undecided');
  assert.equal(v.planning_support, 'day_of');
  assert.equal(v.preferred_contact_method, 'text');
  assert.equal(v.preferred_contact_details, '780-555-0300');
  assert.equal(db.prepare('SELECT guest_count FROM contracts WHERE id = ?').get(made.body.id).guest_count, 64);
  const task = db.prepare("SELECT * FROM tasks WHERE couple_id = ? AND title = 'Review booking questionnaire and send the contract'").get(id);
  assert.match(task.description, /Contracts → New Contract/);
});

test('the contract payment schedule gives real due dates from check-in', () => {
  const t = require('../services/contractTemplate');
  const p = t.getPacket('rental-2028');
  const rows = t.paymentSchedule(p, { total_package_fee: '7875', damage_deposit: '1000', setup_date: '2028-08-11', agreement_date: '2026-11-28' });
  assert.deepEqual(rows.map(r => r.due), [
    'Due upon signing to secure dates',
    'February 13, 2028 (180 days before check-in)',
    'May 13, 2028 (90 days before check-in)',
    'August 4, 2028 (7 days before check-in)',
    'Due at check-in, August 11, 2028',
  ]);
  // Same dates the invoices are made with.
  const inv = require('../services/paymentSchedule').buildPaymentSchedule({ total: 7875, checkIn: '2028-08-11', depositDue: '2026-11-28' });
  assert.deepEqual(inv.slice(1).map(i => i.due_date), ['2028-02-13', '2028-05-13']);
  // A late booking: a deadline already past is due upon signing.
  const late = t.paymentSchedule(p, { total_package_fee: '7875', setup_date: '2027-03-05', agreement_date: '2026-11-28' });
  assert.equal(late[1].due, 'Due upon signing (180 days before check-in has passed)');
  // No check-in yet: the agreement's own wording.
  assert.equal(t.paymentSchedule(p, { total_package_fee: '7875' })[1].due, '180 days before check-in');
});
