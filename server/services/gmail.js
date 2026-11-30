// The venue's Gmail (rusticretreatalberta@gmail.com), read by the CRM.
//
// Owner, Nov 2026: "track the venue Gmail so the CRM can see that email
// correspondence has happened". Staff connect it once from Settings (Google
// sign-in, read-only access). Every few minutes the CRM looks at new mail and
// keeps the messages to or from a couple it knows, matched by email address,
// on that couple's page. Mail with anyone else is looked at by its headers
// only and never stored.
//
// When the venue emails a couple, the CRM also:
//   - marks the inquiry contacted (it leaves "Needs a follow-up"),
//   - ticks off their open "Follow up on …" tasks, saying which email did it.
// When a couple emails the venue and nobody has replied a day later, the
// couple shows under "Emails waiting for a reply" (dashboard and morning
// email) until someone replies or clicks "No reply needed".
//
// Nothing here sends mail; the scope is gmail.readonly.

const crypto = require('crypto');
const db = require('../db');

const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const AUTH_URL = process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth';
const OAUTH = process.env.GOOGLE_OAUTH_BASE || 'https://oauth2.googleapis.com';
const GMAIL = `${process.env.GMAIL_API_BASE || 'https://gmail.googleapis.com'}/gmail/v1/users/me`;
// The first check looks this far back, so recent conversations show at once.
const BACKFILL_DAYS = 60;
// Each check re-reads the last hour as well, in case mail landed late.
const OVERLAP_SEC = 3600;
const MAX_PER_RUN = 1500;
const BODY_MAX = 100000;
// A couple's email counts as waiting for a reply after this long.
const REPLY_WITHIN_HOURS = 24;

db.exec(`
  CREATE TABLE IF NOT EXISTS gmail_account (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    email TEXT,
    refresh_token TEXT NOT NULL,
    connected_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    connected_by INTEGER,
    synced_through INTEGER,
    last_sync_at DATETIME,
    last_result TEXT,
    last_error TEXT
  );
  CREATE TABLE IF NOT EXISTS gmail_oauth_state (
    state TEXT PRIMARY KEY,
    user_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS couple_emails (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    gmail_id TEXT NOT NULL,
    thread_id TEXT,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
    from_addr TEXT,
    from_name TEXT,
    to_addrs TEXT,
    subject TEXT,
    snippet TEXT,
    body TEXT,
    sent_at DATETIME NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (gmail_id, couple_id)
  );
  CREATE INDEX IF NOT EXISTS couple_emails_couple ON couple_emails (couple_id, sent_at);
`);
try { db.exec('ALTER TABLE couples ADD COLUMN email_handled_at DATETIME'); } catch (e) { /* already there */ }
try { db.exec('ALTER TABLE gmail_oauth_state ADD COLUMN base TEXT'); } catch (e) { /* already there */ }
// An email cannot have been sent after the CRM first saw it. The owner's first
// test (sent 8:15 AM Alberta, saved 8:16) came back from Gmail stamped 9:15:
// Alberta stopped changing its clocks in 2026, and a device or app still on
// the old rules stamps mail an hour out. Clamp any such time to when it was
// saved (this also corrects rows saved before the clamp existed).
db.prepare('UPDATE couple_emails SET sent_at = created_at WHERE sent_at > created_at').run();

const configured = () => Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
// Google sends the browser back to the CRM address staff clicked Connect on
// (crm.…), not BASE_URL: on the live CRM, BASE_URL is the signing address
// (sign.…), and Google refuses any return address not registered with it
// (redirect_uri_mismatch, Nov 2026). GMAIL_REDIRECT_BASE overrides both.
const cleanBase = (b) => String(b || '').replace(/\/$/, '');
const redirectBase = (requestBase) => cleanBase(process.env.GMAIL_REDIRECT_BASE || requestBase || process.env.BASE_URL || 'http://localhost:3001');
const redirectUri = (base) => `${cleanBase(base)}/api/gmail/callback`;
const account = () => db.prepare('SELECT * FROM gmail_account WHERE id = 1').get();
const sqlTime = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

function status() {
  const a = account();
  let result = null;
  try { result = a?.last_result ? JSON.parse(a.last_result) : null; } catch (e) { /* ignore */ }
  return {
    configured: configured(),
    connected: Boolean(a),
    email: a?.email || null,
    connected_at: a?.connected_at || null,
    last_sync_at: a?.last_sync_at || null,
    last_result: result,
    last_error: a?.last_error || null,
  };
}

// ── Google sign-in ──────────────────────────────────────────────────────────
function authUrl(userId, requestBase) {
  if (!configured()) throw new Error('Gmail is not set up yet: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are missing in Railway.');
  db.prepare("DELETE FROM gmail_oauth_state WHERE created_at < datetime('now', '-30 minutes')").run();
  const state = crypto.randomBytes(24).toString('hex');
  const base = redirectBase(requestBase);
  db.prepare('INSERT INTO gmail_oauth_state (state, user_id, base) VALUES (?, ?, ?)').run(state, userId || null, base);
  const q = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(base), response_type: 'code',
    scope: SCOPE, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state,
  });
  return `${AUTH_URL}?${q}`;
}

async function postForm(url, fields) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
  const raw = await res.text();
  let body; try { body = JSON.parse(raw); } catch (e) { body = { raw }; }
  if (!res.ok) throw new Error(`Google answered HTTP ${res.status}: ${body.error_description || body.error || raw.slice(0, 200)}`);
  return body;
}

let cachedToken = null; // { token, expires }

// The browser comes back from Google with ?code&state.
async function finishConnect({ code, state }) {
  const row = state && db.prepare("SELECT * FROM gmail_oauth_state WHERE state = ? AND created_at >= datetime('now', '-30 minutes')").get(state);
  if (!row) throw new Error('That sign-in link has expired. Click Connect Gmail again.');
  db.prepare('DELETE FROM gmail_oauth_state WHERE state = ?').run(state);
  const tok = await postForm(`${OAUTH}/token`, {
    code, client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET,
    // Must be the same return address the sign-in started with.
    redirect_uri: redirectUri(row.base || redirectBase()), grant_type: 'authorization_code',
  });
  if (!tok.refresh_token) throw new Error('Google did not give the CRM lasting access. Remove the CRM under your Google Account → Security → Third-party access, then connect again.');
  cachedToken = { token: tok.access_token, expires: Date.now() + (tok.expires_in || 3600) * 1000 - 60000 };
  const profile = await gmailGet('/profile');
  db.prepare(`INSERT INTO gmail_account (id, email, refresh_token, connected_by) VALUES (1, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET email = excluded.email, refresh_token = excluded.refresh_token,
                connected_by = excluded.connected_by, connected_at = CURRENT_TIMESTAMP, last_error = NULL`)
    .run(String(profile.emailAddress || '').toLowerCase(), tok.refresh_token, row.user_id);
  return { email: profile.emailAddress };
}

async function accessToken() {
  if (cachedToken && cachedToken.expires > Date.now()) return cachedToken.token;
  const a = account();
  if (!a) throw new Error('Gmail is not connected');
  const tok = await postForm(`${OAUTH}/token`, {
    refresh_token: a.refresh_token, client_id: process.env.GOOGLE_CLIENT_ID,
    client_secret: process.env.GOOGLE_CLIENT_SECRET, grant_type: 'refresh_token',
  });
  cachedToken = { token: tok.access_token, expires: Date.now() + (tok.expires_in || 3600) * 1000 - 60000 };
  return cachedToken.token;
}

// Gmail allows each mailbox 250 "quota units" a second; reading one message
// costs 5. The first check on the live CRM read 60 days of mail flat out and
// was refused ("Quota exceeded … Units per minute per user", Nov 2026). So
// requests are spaced out, and a "slow down" answer (429, or 403 naming a
// rate or quota limit) waits and tries again instead of failing the check.
const MIN_GAP_MS = Number(process.env.GMAIL_MIN_GAP_MS ?? 60); // ≈ 16 requests/s, ≈ 80 units/s
const RETRY_WAITS_MS = (process.env.GMAIL_RETRY_WAITS_MS || '5000,20000,60000').split(',').map(Number);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let nextAt = 0;
const isRateLimit = (status, raw) => status === 429 || (status === 403 && /rateLimitExceeded|userRateLimitExceeded|Quota exceeded|quotaExceeded/i.test(raw));

async function gmailGet(path) {
  for (let attempt = 0; ; attempt++) {
    const wait = nextAt - Date.now();
    if (wait > 0) await sleep(wait);
    nextAt = Date.now() + MIN_GAP_MS;
    const res = await fetch(`${GMAIL}${path}`, { headers: { Authorization: `Bearer ${await accessToken()}` } });
    const raw = await res.text();
    if (res.ok) return JSON.parse(raw);
    if (res.status === 401) cachedToken = null;
    if (isRateLimit(res.status, raw) && attempt < RETRY_WAITS_MS.length) {
      console.warn(`[gmail] Google asked the CRM to slow down; waiting ${RETRY_WAITS_MS[attempt] / 1000}s`);
      await sleep(RETRY_WAITS_MS[attempt]);
      continue;
    }
    throw new Error(`Gmail answered HTTP ${res.status}: ${raw.slice(0, 200)}`);
  }
}

async function disconnect() {
  const a = account();
  if (a) {
    // Best effort: also withdraw the access at Google's end.
    try { await postForm(`${OAUTH}/revoke`, { token: a.refresh_token }); } catch (e) { console.warn('[gmail] revoke:', e.message); }
  }
  db.prepare('DELETE FROM gmail_account').run();
  cachedToken = null;
}

// ── Reading messages ────────────────────────────────────────────────────────
// "Jane Doe <jane@x.com>, bob@y.com" → [{ name, address }]
function parseAddresses(v) {
  if (!v) return [];
  // Split on commas outside quotes and angle brackets ("Moss, Ivy" <ivy@…>).
  const items = [];
  let cur = '', quote = false, angle = false;
  for (const ch of String(v)) {
    if (ch === '"') quote = !quote;
    else if (ch === '<' && !quote) angle = true;
    else if (ch === '>' && !quote) angle = false;
    if (ch === ',' && !quote && !angle) { items.push(cur); cur = ''; } else cur += ch;
  }
  items.push(cur);
  const out = [];
  for (const item of items) {
    const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(item);
    const address = (m ? m[2] : item).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+$/.test(address)) continue;
    out.push({ name: m ? m[1].replace(/^"|"$/g, '').trim() : '', address });
  }
  return out;
}

const header = (msg, name) => (msg.payload?.headers || []).find(h => h.name.toLowerCase() === name.toLowerCase())?.value || '';
const b64 = (s) => Buffer.from(String(s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

// Gmail's preview line (snippet) comes HTML-escaped: "Weddings &amp; Events".
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function htmlToText(html) {
  return decodeEntities(String(html)
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n').trim());
}

// The readable text of a message: its plain-text part, else its HTML as text.
function bodyText(payload) {
  const parts = [];
  (function walk(p) {
    if (!p) return;
    if (p.mimeType && p.body?.data && !p.filename) parts.push(p);
    (p.parts || []).forEach(walk);
  })(payload);
  const plain = parts.find(p => p.mimeType === 'text/plain');
  if (plain) return b64(plain.body.data).trim();
  const html = parts.find(p => p.mimeType === 'text/html');
  return html ? htmlToText(b64(html.body.data)) : '';
}

// The CRM's own notifications reach the venue Gmail from its sending address
// with Reply-To set to the couple. They are not mail from the couple, except
// the forwards of mail sent to the venue's domain, named "X via Rustic Retreat".
function crmSender() {
  const a = parseAddresses(process.env.SMTP_FROM || 'noreply@rusticretreatalberta.ca')[0];
  return a ? a.address : null;
}

// address → couple id (most recent couple wins if two share an address).
function addressBook() {
  const map = new Map();
  for (const c of db.prepare('SELECT id, email, partner2_email FROM couples ORDER BY id').all()) {
    for (const e of [c.email, c.partner2_email]) if (e) map.set(String(e).trim().toLowerCase(), c.id);
  }
  return map;
}

// Which couples a message belongs to, and in which direction. Null if none.
function classify(msg, book, venueEmail) {
  const from = parseAddresses(header(msg, 'From'))[0] || { address: '', name: '' };
  const to = [...parseAddresses(header(msg, 'To')), ...parseAddresses(header(msg, 'Cc'))];
  const sent = (msg.labelIds || []).includes('SENT') || from.address === venueEmail;
  const ids = new Set();
  if (sent) {
    to.forEach(a => book.has(a.address) && ids.add(book.get(a.address)));
  } else {
    const sender = crmSender();
    if (from.address === sender) {
      if (!/ via Rustic Retreat$/i.test(from.name)) return null; // a CRM notification
      parseAddresses(header(msg, 'Reply-To')).forEach(a => book.has(a.address) && ids.add(book.get(a.address)));
    } else if (book.has(from.address)) {
      ids.add(book.get(from.address));
    }
  }
  if (!ids.size) return null;
  return { direction: sent ? 'out' : 'in', coupleIds: [...ids], from, to };
}

// What a newly seen email from the venue to a couple settles.
function applyOutgoing(coupleId, sentAt, subject) {
  const couple = db.prepare('SELECT id, created_at, contacted_at FROM couples WHERE id = ?').get(coupleId);
  if (!couple || sentAt < couple.created_at) return { contacted: false, tasks: 0 };
  let contacted = false;
  if (!couple.contacted_at) {
    db.prepare('UPDATE couples SET contacted_at = ? WHERE id = ?').run(sentAt, coupleId);
    contacted = true;
  }
  const note = `Done automatically: the venue emailed them ${sentAt.slice(0, 10)}${subject ? ` ("${subject.slice(0, 120)}")` : ''}.`;
  const tasks = db.prepare(`UPDATE tasks SET completed = 1, completed_at = ?,
      description = CASE WHEN description IS NULL OR description = '' THEN ? ELSE description || char(10) || char(10) || ? END
    WHERE couple_id = ? AND completed = 0 AND title LIKE 'Follow up on%' AND created_at <= ?`)
    .run(sentAt, note, note, coupleId, sentAt).changes;
  if (contacted || tasks) {
    const did = [contacted && 'marked contacted', tasks && `ticked off ${tasks} follow-up task${tasks === 1 ? '' : 's'}`].filter(Boolean).join(' and ');
    require('./activity').logActivity(null, { action: 'gmail.replied', entity: 'couple', entityId: coupleId, coupleId,
      summary: `Gmail: ${did}, because the venue emailed them${subject ? ` ("${subject.slice(0, 120)}")` : ''}` });
  }
  return { contacted, tasks };
}

let running = null;

// One check of the mailbox. Safe to call while another is running (it waits
// for that one instead of starting a second).
function sync(opts = {}) {
  if (running) return running;
  running = doSync(opts).finally(() => { running = null; });
  return running;
}

async function doSync({ now = Date.now() } = {}) {
  const a = account();
  if (!a) return { connected: false };
  const startedAt = Math.floor(now / 1000);
  const since = a.synced_through ? a.synced_through - OVERLAP_SEC : startedAt - BACKFILL_DAYS * 86400;
  const result = { looked_at: 0, saved: 0, contacted: 0, tasks_done: 0 };
  try {
    const book = addressBook();
    const venue = (a.email || '').toLowerCase();
    const known = db.prepare('SELECT 1 FROM couple_emails WHERE gmail_id = ? LIMIT 1');
    const insert = db.prepare(`INSERT OR IGNORE INTO couple_emails
      (gmail_id, thread_id, couple_id, direction, from_addr, from_name, to_addrs, subject, snippet, body, sent_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    let pageToken = '';
    do {
      const q = new URLSearchParams({ q: `after:${since} -in:chats`, maxResults: '100' });
      if (pageToken) q.set('pageToken', pageToken);
      const list = await gmailGet(`/messages?${q}`);
      for (const { id } of list.messages || []) {
        if (result.looked_at >= MAX_PER_RUN) break;
        result.looked_at++;
        if (known.get(id)) continue;
        // Headers first: only mail with a known couple is read in full.
        const meta = await gmailGet(`/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Reply-To&metadataHeaders=Subject`);
        const c = classify(meta, book, venue);
        if (!c) continue;
        const msg = await gmailGet(`/messages/${id}?format=full`);
        // Never later than now: see the clamp next to the table definitions.
        const sentAt = sqlTime(Math.min(Number(msg.internalDate) || now, Date.now()));
        const subject = header(msg, 'Subject').slice(0, 500);
        const body = bodyText(msg.payload).slice(0, BODY_MAX);
        for (const coupleId of c.coupleIds) {
          const added = db.transaction(() => {
            const r = insert.run(id, msg.threadId || null, coupleId, c.direction, c.from.address, c.from.name || null,
              c.to.map(t => t.address).join(', '), subject, decodeEntities(msg.snippet).slice(0, 300), body, sentAt);
            if (!r.changes) return null;
            return c.direction === 'out' ? applyOutgoing(coupleId, sentAt, subject) : { contacted: false, tasks: 0 };
          })();
          if (!added) continue;
          result.saved++;
          if (added.contacted) result.contacted++;
          result.tasks_done += added.tasks;
        }
      }
      pageToken = result.looked_at < MAX_PER_RUN ? list.nextPageToken : '';
    } while (pageToken);
    // A capped run picks up where the cap fell next time, not from "now".
    const through = result.looked_at >= MAX_PER_RUN ? (a.synced_through || since + OVERLAP_SEC) : startedAt;
    db.prepare("UPDATE gmail_account SET synced_through = ?, last_sync_at = datetime('now'), last_result = ?, last_error = NULL WHERE id = 1")
      .run(through, JSON.stringify(result));
    // One line per check, so the server log shows the checks are working.
    console.log(`[gmail] checked: looked at ${result.looked_at}, saved ${result.saved}, marked contacted ${result.contacted}, tasks done ${result.tasks_done}`);
    return { connected: true, ...result };
  } catch (err) {
    db.prepare("UPDATE gmail_account SET last_sync_at = datetime('now'), last_error = ? WHERE id = 1").run(err.message.slice(0, 500));
    throw err;
  }
}

// ── What the screens show ───────────────────────────────────────────────────
function emailsFor(coupleId) {
  // decodeEntities also cleans previews saved before it existed.
  return db.prepare(`SELECT id, thread_id, direction, from_addr, from_name, to_addrs, subject, snippet, body, sent_at
                     FROM couple_emails WHERE couple_id = ? ORDER BY sent_at DESC, id DESC`).all(coupleId)
    .map(e => ({ ...e, snippet: decodeEntities(e.snippet) }));
}

// Couples whose latest email to the venue has had no reply for a day, newest
// first. "No reply needed" (email_handled_at) clears one until they write again.
function awaitingReply({ now = new Date() } = {}) {
  const cutoff = sqlTime(now.getTime() - REPLY_WITHIN_HOURS * 3600000);
  return db.prepare(`
    SELECT c.id, c.partner1_name, c.partner2_name, c.email, s.last_in, x.subject
    FROM couples c
    JOIN (
      SELECT couple_id,
             MAX(CASE WHEN direction = 'in' THEN sent_at END) AS last_in,
             MAX(CASE WHEN direction = 'out' THEN sent_at END) AS last_out
      FROM couple_emails GROUP BY couple_id
    ) s ON s.couple_id = c.id
    JOIN couple_emails x ON x.couple_id = c.id AND x.direction = 'in' AND x.sent_at = s.last_in
    WHERE c.archived_at IS NULL AND c.status != 'cancelled'
      AND s.last_in > COALESCE(s.last_out, '') AND s.last_in > COALESCE(c.email_handled_at, '')
      AND s.last_in <= ?
    GROUP BY c.id
    ORDER BY s.last_in ASC
  `).all(cutoff);
}

function markHandled(coupleId) {
  return db.prepare("UPDATE couples SET email_handled_at = datetime('now') WHERE id = ?").run(coupleId).changes > 0;
}

// Every few minutes while connected (index.js starts this outside tests).
function startPolling(everyMs = 5 * 60000) {
  const tick = () => {
    if (!account()) return;
    sync().catch(err => console.error('[gmail] check failed:', err.message));
  };
  setTimeout(tick, 30000).unref?.();
  setInterval(tick, everyMs).unref?.();
}

module.exports = {
  configured, status, authUrl, finishConnect, disconnect, sync, emailsFor, awaitingReply, markHandled, startPolling,
  // for tests
  parseAddresses, classify, bodyText, decodeEntities, redirectUri, REPLY_WITHIN_HOURS,
};
