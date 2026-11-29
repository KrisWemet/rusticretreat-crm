// An inquiry at 9 PM in Alberta is that evening's, not "today" the next
// morning (the server runs on UTC, where it is already the next day).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-ab-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.JWT_SECRET = 'test-secret-alberta';
process.env.NODE_ENV = 'test';

const db = require('../db');
const { albertaWhen, albertaDayPlus, albertaToday } = require('../services/schedule');
const { recordWebsiteInquiry } = require('../services/websiteInquiry');
const { needsFollowUp } = require('../services/leadNurture');
test.after(() => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

// Saturday evening in Alberta; already Sunday in UTC.
const evening = new Date('2026-11-29T03:02:51Z');
const nextMorning = new Date('2026-11-29T14:14:00Z');
const localTime = evening.toLocaleTimeString('en-US', { timeZone: 'America/Edmonton', hour: 'numeric', minute: '2-digit' });

test('an evening inquiry reads "yesterday" the next morning, not "today"', () => {
  assert.equal(albertaToday(evening), '2026-11-28');
  assert.equal(albertaWhen('2026-11-29 03:02:51', nextMorning), `yesterday at ${localTime}`);
  assert.match(albertaWhen('2026-11-29 14:00:00', nextMorning), /^today at /);
  assert.match(albertaWhen('2026-11-25 18:00:00', nextMorning), /^4 days ago \(Wed, Nov 25\)$/);
  assert.equal(albertaDayPlus(1, evening), '2026-11-29');
});

test('the website inquiry note and follow-up task use the Alberta date', () => {
  const r = recordWebsiteInquiry({ partner1FirstName: 'Ada', partner2FirstName: 'Bo', email: 'ada@test.invalid' }, evening);
  assert.ok(r.ok);
  const c = db.prepare('SELECT notes FROM couples WHERE id = ?').get(r.coupleId);
  assert.match(c.notes, /Website contact form, 2026-11-28:/);
  const t = db.prepare('SELECT due_date FROM tasks WHERE couple_id = ?').get(r.coupleId);
  assert.equal(t.due_date, '2026-11-29');
});

test('the follow-up list carries the Alberta label', () => {
  const row = needsFollowUp().find(c => c.email === 'ada@test.invalid');
  assert.ok(row && typeof row.inquired === 'string' && /^today at |^yesterday at |days ago/.test(row.inquired));
});
