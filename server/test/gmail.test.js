// The venue Gmail: connect, match mail to couples, and what a reply settles.
// Google is replaced by a local stub that speaks the same API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-gmail-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.JWT_SECRET = 'test-secret-gmail';
process.env.NODE_ENV = 'test';
process.env.GOOGLE_CLIENT_ID = 'cid';
process.env.GOOGLE_CLIENT_SECRET = 'csecret';
process.env.BASE_URL = 'https://sign.test'; // the live CRM's BASE_URL is the signing address
process.env.SMTP_FROM = 'Rustic Retreat <noreply@rusticretreatalberta.ca>';
// No pacing and short waits, so the slow-down test runs quickly.
process.env.GMAIL_MIN_GAP_MS = '0';
process.env.GMAIL_RETRY_WAITS_MS = '10,10,10';

const b64 = (s) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
const VENUE = 'rusticretreatalberta@gmail.com';
const hours = (h) => String(Date.now() - h * 3600000);
// The mailbox the stub serves.
let mailbox = [];
const msg = (id, { from, to = VENUE, replyTo, subject, text, html, sent = false, ageHours = 1 }) => ({
  id, threadId: `t-${id}`, internalDate: hours(ageHours), labelIds: sent ? ['SENT'] : ['INBOX'], snippet: (text || '').slice(0, 50),
  payload: {
    mimeType: 'multipart/alternative',
    headers: [{ name: 'From', value: from }, { name: 'To', value: to }, { name: 'Subject', value: subject },
      ...(replyTo ? [{ name: 'Reply-To', value: replyTo }] : [])],
    parts: [
      ...(text ? [{ mimeType: 'text/plain', body: { data: b64(text) } }] : []),
      ...(html ? [{ mimeType: 'text/html', body: { data: b64(html) } }] : []),
    ],
  },
});
const seen = { token: [], revoke: 0, lists: [] };
// Answer this many Gmail requests with Google's per-minute quota refusal.
let throttle = 0;
const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/token') { const f = Object.fromEntries(new URLSearchParams(body)); seen.token.push(f);
      return send(200, { access_token: 'at', expires_in: 3600, ...(f.grant_type === 'authorization_code' ? { refresh_token: 'rt' } : {}) }); }
    if (u.pathname === '/revoke') { seen.revoke++; return send(200, {}); }
    if (req.headers.authorization !== 'Bearer at') return send(401, { error: 'no' });
    if (throttle > 0 && u.pathname.startsWith('/gmail/')) { throttle--;
      return send(403, { error: { code: 403, message: "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user' of service 'gmail.googleapis.com'" } }); }
    if (u.pathname === '/gmail/v1/users/me/profile') return send(200, { emailAddress: VENUE });
    if (u.pathname === '/gmail/v1/users/me/messages') { seen.lists.push(u.searchParams.get('q')); return send(200, { messages: mailbox.map(m => ({ id: m.id })) }); }
    const m = /^\/gmail\/v1\/users\/me\/messages\/(.+)$/.exec(u.pathname);
    const found = m && mailbox.find(x => x.id === m[1]);
    if (!found) return send(404, {});
    if (u.searchParams.get('format') === 'metadata') return send(200, { ...found, payload: { headers: found.payload.headers } });
    return send(200, found);
  });
});

let db, gmail, app, server, base;
const jwt = require('jsonwebtoken');
const staff = 'Bearer ' + jwt.sign({ userId: 1, email: 'a@test', name: 'Kris', role: 'admin' }, process.env.JWT_SECRET);
test.before(async () => {
  await new Promise(r => stub.listen(0, r));
  const stubUrl = `http://127.0.0.1:${stub.address().port}`;
  process.env.GOOGLE_OAUTH_BASE = stubUrl;
  process.env.GMAIL_API_BASE = stubUrl;
  process.env.GOOGLE_AUTH_URL = `${stubUrl}/auth`;
  db = require('../db');
  gmail = require('../services/gmail');
  const express = require('express');
  app = express(); app.use(express.json());
  app.use('/api/gmail', require('../routes/gmail'));
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); stub.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const call = (method, p, body) => fetch(`${base}${p}`, { method, redirect: 'manual', headers: { Authorization: staff, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  .then(async r => ({ status: r.status, location: r.headers.get('location'), body: r.headers.get('content-type')?.includes('json') ? await r.json() : null }));

const couple = (p1, email, extra = {}) => db.prepare(`INSERT INTO couples (partner1_name, partner2_name, email, partner2_email, status, created_at)
  VALUES (?, 'Partner', ?, ?, 'inquiry', datetime('now', '-3 days'))`).run(p1, email, extra.partner2 || null).lastInsertRowid;

test('connecting: Settings gets a Google link, the callback stores lasting access', async () => {
  let r = await call('GET', '/api/gmail/status');
  assert.equal(r.body.configured, true);
  assert.equal(r.body.connected, false);
  r = await call('POST', '/api/gmail/connect');
  const url = new URL(r.body.url);
  assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.readonly');
  // The return address is the CRM address staff are on, not BASE_URL (on the
  // live CRM that is the signing address, which Google refused).
  assert.equal(url.searchParams.get('redirect_uri'), `${base}/api/gmail/callback`);
  assert.equal(url.searchParams.get('access_type'), 'offline');
  const state = url.searchParams.get('state');

  // A forged or reused state is refused.
  r = await call('GET', `/api/gmail/callback?code=c&state=nope`);
  assert.match(r.location, /gmail=error/);

  r = await call('GET', `/api/gmail/callback?code=the-code&state=${state}`);
  assert.equal(r.status, 302);
  assert.ok(r.location.startsWith(`${base}/settings?gmail=connected`), r.location);
  assert.equal(seen.token[0].code, 'the-code');
  // The code is exchanged with the same return address the sign-in used.
  assert.equal(seen.token[0].redirect_uri, `${base}/api/gmail/callback`);
  r = await call('GET', '/api/gmail/status');
  assert.equal(r.body.connected, true);
  assert.equal(r.body.email, VENUE);
  // The same state cannot be used twice.
  r = await call('GET', `/api/gmail/callback?code=again&state=${state}`);
  assert.match(r.location, /gmail=error/);
});

test('only couples\' mail is kept; a venue reply marks contacted and ticks the follow-up task', async () => {
  const ivy = couple('Ivy', 'ivy@test.invalid');
  const oak = couple('Oak', 'oak@test.invalid', { partner2: 'pine@test.invalid' });
  const taskId = db.prepare(`INSERT INTO tasks (title, couple_id, due_date, created_at) VALUES ('Follow up on website inquiry and book their tour', ?, date('now'), datetime('now', '-3 days'))`).run(ivy).lastInsertRowid;
  const otherTask = db.prepare(`INSERT INTO tasks (title, couple_id, due_date) VALUES ('Send the contract', ?, date('now'))`).run(ivy).lastInsertRowid;
  mailbox = [
    msg('m1', { from: 'Ivy Moss <ivy@test.invalid>', subject: 'Tour dates?', text: 'Can we come Oct 4?', ageHours: 30 }),
    msg('m2', { from: VENUE, to: 'ivy@test.invalid', subject: 'Re: Tour dates?', html: '<p>Yes, Oct 4 at <b>10</b> works!</p>', sent: true, ageHours: 2 }),
    msg('m3', { from: 'Pine <pine@test.invalid>', subject: 'Question about dogs', text: 'Can our dog come?', ageHours: 26 }),
    msg('m4', { from: 'someone@else.invalid', subject: 'Newsletter', text: 'not a couple' }),
    // The CRM's own notification, Reply-To the couple: not mail from them.
    msg('m5', { from: 'Rustic Retreat <noreply@rusticretreatalberta.ca>', replyTo: 'oak@test.invalid', subject: 'New website inquiry: Oak', text: 'notice' }),
    // Mail to the venue's domain, forwarded by the CRM: it is from the couple.
    msg('m6', { from: 'Oak Hill via Rustic Retreat <noreply@rusticretreatalberta.ca>', replyTo: 'Oak Hill <oak@test.invalid>', subject: 'Sent to hello@', text: 'hi', ageHours: 25 }),
  ];
  const r = await call('POST', '/api/gmail/sync');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.saved, 4);
  assert.equal(r.body.contacted, 1);
  assert.equal(r.body.tasks_done, 1);
  assert.match(seen.lists[0], /^after:\d+ -in:chats$/);

  const ivyMail = (await call('GET', `/api/gmail/couple/${ivy}`)).body.emails;
  assert.deepEqual(ivyMail.map(e => [e.direction, e.subject]), [['out', 'Re: Tour dates?'], ['in', 'Tour dates?']]);
  assert.equal(ivyMail[0].body, 'Yes, Oct 4 at 10 works!');
  assert.equal(ivyMail[1].body, 'Can we come Oct 4?');
  const oakMail = (await call('GET', `/api/gmail/couple/${oak}`)).body.emails;
  assert.deepEqual(oakMail.map(e => e.gmail_id || e.subject).sort(), ['Question about dogs', 'Sent to hello@']);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM couple_emails WHERE subject IN ('Newsletter', 'New website inquiry: Oak')").get().n, 0);

  assert.ok(db.prepare('SELECT contacted_at FROM couples WHERE id = ?').get(ivy).contacted_at);
  assert.equal(db.prepare('SELECT contacted_at FROM couples WHERE id = ?').get(oak).contacted_at, null);
  const t = db.prepare('SELECT completed, description FROM tasks WHERE id = ?').get(taskId);
  assert.equal(t.completed, 1);
  assert.match(t.description, /Done automatically: the venue emailed them .*Re: Tour dates\?/);
  assert.equal(db.prepare('SELECT completed FROM tasks WHERE id = ?').get(otherTask).completed, 0);
  assert.ok(db.prepare("SELECT 1 FROM activity_log WHERE action = 'gmail.replied' AND couple_id = ?").get(ivy));

  // Oak wrote over a day ago and nobody answered; Ivy was answered.
  let waiting = (await call('GET', '/api/gmail/awaiting-reply')).body;
  assert.deepEqual(waiting.map(w => w.id), [oak]);
  assert.equal(waiting[0].subject, 'Sent to hello@', 'the latest of their emails');
  const today = require('../services/today').todaySummary(require('../services/schedule').albertaToday());
  assert.deepEqual(today.emails_waiting.map(w => w.id), [oak]);
  const ivyFollowUp = today.follow_ups.find(f => f.id === ivy);
  assert.equal(ivyFollowUp, undefined, 'a replied-to inquiry no longer needs a follow-up');

  // "No reply needed" clears it…
  assert.equal((await call('POST', `/api/gmail/couple/${oak}/handled`)).status, 200);
  assert.deepEqual((await call('GET', '/api/gmail/awaiting-reply')).body, []);

  // …until they write again (and a second check never duplicates mail).
  mailbox.push(msg('m7', { from: 'oak@test.invalid', subject: 'One more thing', text: 'parking?', ageHours: -0.01 }));
  db.prepare("UPDATE couple_emails SET sent_at = datetime('now', '-2 days')").run();
  const again = await call('POST', '/api/gmail/sync');
  assert.equal(again.body.saved, 1);
  db.prepare("UPDATE couple_emails SET sent_at = datetime('now', '-25 hours') WHERE gmail_id = 'm7'").run();
  db.prepare("UPDATE couples SET email_handled_at = datetime('now', '-26 hours') WHERE id = ?").run(oak);
  waiting = (await call('GET', '/api/gmail/awaiting-reply')).body;
  assert.deepEqual(waiting.map(w => [w.id, w.subject]), [[oak, 'One more thing']]);
  // The second check starts from the first one's time (less an hour), not 60 days back.
  const [first, second] = seen.lists.map(q => Number(/after:(\d+)/.exec(q)[1]));
  assert.ok(second > first + 50 * 86400);
});

test('when Google says slow down, the check waits and carries on', async () => {
  const fern = couple('Fern', 'fern@test.invalid');
  mailbox = [msg('q1', { from: 'fern@test.invalid', subject: 'Hello', text: 'hi' })];
  db.prepare('UPDATE gmail_account SET synced_through = NULL').run();
  throttle = 2;
  const r = await call('POST', '/api/gmail/sync');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(throttle, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM couple_emails WHERE couple_id = ?').get(fern).n, 1);
  // Past the retries it fails with Google's reason, and the next check retries.
  throttle = 99;
  const failed = await call('POST', '/api/gmail/sync');
  assert.equal(failed.status, 502);
  assert.match(failed.body.error, /Quota exceeded/);
  throttle = 0;
});

test('an email stamped later than now is dated when the CRM saw it', async () => {
  const ash = couple('Ash', 'ash@test.invalid');
  // Sent at 8:15, but stamped an hour ahead by a device on the old clock rules.
  mailbox = [msg('f1', { from: VENUE, to: 'ash@test.invalid', subject: 'Future', text: 'hi', sent: true, ageHours: -1 })];
  db.prepare('UPDATE gmail_account SET synced_through = NULL').run();
  const before = Date.now();
  await call('POST', '/api/gmail/sync');
  const row = db.prepare('SELECT sent_at FROM couple_emails WHERE couple_id = ?').get(ash);
  const t = Date.parse(row.sent_at.replace(' ', 'T') + 'Z');
  assert.ok(t <= Date.now() && t >= before - 1000, row.sent_at);
});

test('mail from before the inquiry does not mark them contacted', async () => {
  const late = db.prepare(`INSERT INTO couples (partner1_name, partner2_name, email, status, created_at)
    VALUES ('Late', 'P', 'late@test.invalid', 'inquiry', datetime('now'))`).run().lastInsertRowid;
  mailbox = [msg('m8', { from: VENUE, to: 'late@test.invalid', subject: 'Old chat', text: 'from last year', sent: true, ageHours: 500 })];
  db.prepare('UPDATE gmail_account SET synced_through = NULL').run();
  await call('POST', '/api/gmail/sync');
  assert.equal(db.prepare('SELECT contacted_at FROM couples WHERE id = ?').get(late).contacted_at, null);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM couple_emails WHERE couple_id = ?').get(late).n, 1);
});

test('disconnecting withdraws access and keeps the mail already saved', async () => {
  const before = db.prepare('SELECT COUNT(*) n FROM couple_emails').get().n;
  assert.equal((await call('POST', '/api/gmail/disconnect')).status, 200);
  assert.equal(seen.revoke, 1);
  assert.equal((await call('GET', '/api/gmail/status')).body.connected, false);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM couple_emails').get().n, before);
  assert.deepEqual((await call('POST', '/api/gmail/sync')).body, { connected: false });
});

test("Gmail's escaped preview text reads normally", () => {
  assert.equal(gmail.decodeEntities('Weddings &amp; Events &lt;3 &#39;hi&#39; &#x2014; &quot;ok&quot;'), 'Weddings & Events <3 \'hi\' \u2014 "ok"');
  assert.equal(gmail.decodeEntities('&amp;lt;'), '&lt;', 'decoded once, not twice');
  assert.equal(gmail.bodyText({ mimeType: 'text/html', body: { data: Buffer.from('<p>Tom &amp; Jerry</p>').toString('base64') } }), 'Tom & Jerry');
});

test('addresses are read from the usual header shapes', () => {
  assert.deepEqual(gmail.parseAddresses('"Moss, Ivy" <Ivy@Test.invalid>, bob@x.invalid'),
    [{ name: 'Moss, Ivy', address: 'ivy@test.invalid' }, { name: '', address: 'bob@x.invalid' }]);
});
