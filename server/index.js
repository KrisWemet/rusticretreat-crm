const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const app = express();

const IS_PROD = process.env.NODE_ENV === 'production';
const BOOTED_AT = new Date();

// Trust exactly one proxy hop (Railway/Vercel/Fly all sit in front of us) so
// req.ip is the proxy-validated client address rather than a client-supplied
// X-Forwarded-For value. The rate limiters key on req.ip.
app.set('trust proxy', 1);

// ── Security headers ─────────────────────────────────────────────────────────
// No page of the CRM is meant to be shown inside another site (that is how
// click-jacking works on a signing page), nothing should be sniffed as another
// content type, and signing and proposal links carry their token in the URL,
// so the full address is never sent to other sites as a referrer.
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (IS_PROD) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  next();
});

// ── Preview gate ─────────────────────────────────────────────────────────────
// While the CRM is deployed for private testing, CRM_GATE_KEY puts a shared
// secret in front of the whole app: without the cookie every path 404s, so the
// host looks empty to a scanner and nothing — not the login page, not the JS
// bundle, not any /api route — is reachable.
//
// This FAILS CLOSED. An unset key in production is a hard boot error rather
// than an open door, because the ordinary ways a variable goes missing (a new
// environment, a preview deploy, a renamed service, a typo) would otherwise
// silently publish an app whose seeded admin password is in public git history.
if (IS_PROD && !process.env.CRM_GATE_KEY && process.env.CRM_PUBLIC === '1') {
  console.warn('[gate] CRM_PUBLIC=1 — preview gate disabled, app is publicly reachable');
} else if (IS_PROD && !process.env.CRM_GATE_KEY) {
  throw new Error(
    'CRM_GATE_KEY is required in production. Set it to a random secret ' +
    '(openssl rand -hex 24), or set CRM_PUBLIC=1 to intentionally go public.'
  );
}

const GATE_KEY = process.env.CRM_GATE_KEY;
if (GATE_KEY && GATE_KEY.length < 16) {
  throw new Error('CRM_GATE_KEY must be at least 16 characters');
}
if (GATE_KEY && /[$][{(]/.test(GATE_KEY)) {
  throw new Error('CRM_GATE_KEY looks like an un-evaluated shell expression — paste the generated value, not the command');
}

// Paths the gate must let through, because the people who use them are not
// staff and will never hold the cookie.
//
// A contract signing link is emailed to a couple. Before this list existed the
// gate answered them with "Not found" — the link worked perfectly for staff,
// whose browser already had the cookie, and was a dead end for every couple it
// was actually sent to. The same applied to proposal links and the public
// inquiry form.
//
// The built assets have to be here too: these pages are served by the SPA
// shell, so blocking /assets would leave the couple staring at a blank page
// having fetched an HTML file it could not run. Those files are client-side
// bundles with no secrets in them; the gate exists to keep the CRM itself
// unbrowsable, and the app root, the login page and every authenticated route
// stay behind it.
//
// Each of these paths carries its own protection: signing and proposal links
// require an unguessable token, and the inquiry form is rate-limited.
const PUBLIC_PATHS = [
  /^\/api\/health$/,                 // platform healthcheck — probers send no cookies
  /^\/api\/payments\/webhook$/,      // Stripe authenticates by signature instead
  /^\/api\/sms\/inbound$/,           // the SMS provider signs its webhooks too
  /^\/api\/email\/inbound$/,         // Resend posts received mail, signed
  /^\/api\/calendar\/feed\//,       // calendar apps polling the private feed (token in the path)
  /^\/sign\//,                       // couple opening their contract signing link
  /^\/api\/contracts\/sign\//,       // …and the API that page calls, incl. /print
  /^\/proposal\//,                   // couple reviewing a proposal
  /^\/api\/proposals\/public\//,
  /^\/form\//,                       // couple filling in a form from their private link
  /^\/api\/forms\/public\//,          // …and the API that page calls (token + rate limit)
  /^\/portal\/setup\//,               // couple choosing their portal password from the emailed link
  /^\/api\/portal\/setup\//,           // …and the API it calls (token + rate limit)
  /^\/api\/auth\/couple-forgot-password$/,
  /^\/pay\//,                        // couple paying an invoice from its private link
  /^\/api\/payments\/public\//,      // …and the API that page calls (token + rate limit)
  /^\/final-details\//,              // couple filling in the Final Details Form from their private link
  /^\/api\/final-details\/public\//,  // …and the API that page calls (token + rate limit)
  /^\/inquire\/?$/,                  // public inquiry form
  /^\/signup\//,                     // staff choosing a password from their invite link
  /^\/forgot-password\/?$/,          // staff asking for a reset link (no login, by definition)
  /^\/api\/auth\/forgot-password$/,   // …and the API it calls (rate limited, same reply for any address)
  /^\/api\/auth\/invite\//,           // …and the API that page calls (token + rate limit)
  /^\/api\/inquire/,
  /^\/api\/gmail\/callback$/,       // Google sending the browser back after Connect Gmail (one-time state)
  /^\/assets\//,                     // JS/CSS the above pages need to render
  /^\/favicon\.(ico|svg|png)$/,
];

app.use((req, res, next) => {
  res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  if (!GATE_KEY) return next();

  if (PUBLIC_PATHS.some(p => p.test(req.path))) return next();

  const cookies = req.headers.cookie || '';
  if (cookies.split(';').some(c => c.trim() === 'crm_gate=' + GATE_KEY)) return next();

  if (req.query.gate === GATE_KEY) {
    res.setHeader('Set-Cookie',
      `crm_gate=${GATE_KEY}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`);
    // Normalise before redirecting: req.path preserves a leading '//', and a
    // protocol-relative Location would send the browser to another site.
    return res.redirect('/' + req.path.replace(/^\/+/, ''));
  }
  return res.status(404).send('Not found');
});

// Middleware
app.use(cors(require('./middleware/corsPolicy').corsPolicy()));
// Stripe webhook needs the raw body for signature verification — mount it
// BEFORE the JSON body parser.
const { webhookHandler } = require('./routes/payments');
app.post('/api/payments/webhook', express.raw({ type: 'application/json' }), webhookHandler);
// Same reasoning for inbound SMS: the signature covers the bytes as sent, so
// the body must not be parsed and re-serialised first. type '*/*' because the
// two supported providers disagree — Telnyx posts JSON, Twilio form-encoded.
const { inboundHandler } = require('./routes/sms');
app.post('/api/sms/inbound', express.raw({ type: '*/*' }), inboundHandler);
// Mail received at the venue's domain, posted by Resend and signed the same
// way, so it also needs the raw bytes. See routes/inboundEmail.js.
const { inboundEmailHandler } = require('./routes/inboundEmail');
app.post('/api/email/inbound', express.raw({ type: '*/*', limit: '1mb' }), inboundEmailHandler);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Static files for uploads
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Initialize database
require('./db');

// Routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/couples', require('./routes/couples'));
app.use('/api/bookings', require('./routes/bookings'));
app.use('/api/messages', require('./routes/messages'));
app.use('/api/checklist', require('./routes/checklist'));
app.use('/api/guests', require('./routes/guests'));
app.use('/api/budget', require('./routes/budget'));
app.use('/api/vendors', require('./routes/vendors'));
app.use('/api/timeline', require('./routes/timeline'));
app.use('/api/portal', require('./routes/portal'));
app.use('/api/tasks', require('./routes/tasks'));
app.use('/api/contracts', require('./routes/contracts'));
app.use('/api/invoices', require('./routes/invoices'));
app.use('/api/calendar', require('./routes/calendar'));
app.use('/api/inquire', require('./routes/inquire'));
app.use('/api/analytics', require('./routes/analytics'));
app.use('/api/packages', require('./routes/packages'));
app.use('/api/tours', require('./routes/tours'));
app.use('/api/addons', require('./routes/addons'));
app.use('/api/proposals', require('./routes/proposals'));
app.use('/api/forms', require('./routes/forms'));
app.use('/api/payments', require('./routes/payments'));
app.use('/api/backup', require('./routes/backup'));
app.use('/api/floorplans', require('./routes/floorplans'));
app.use('/api/couple-files', require('./routes/coupleFiles'));
app.use('/api/notes', require('./routes/notes'));
app.use('/api/event-order', require('./routes/eventOrder'));
app.use('/api/vendor-directory', require('./routes/vendorDirectory'));
app.use('/api/task-templates', require('./routes/taskTemplates'));
app.use('/api/email-templates', require('./routes/emailTemplates'));
app.use('/api/reports', require('./routes/reports'));
app.use('/api/final-details', require('./routes/finalDetails'));
app.use('/api/damage-deposits', require('./routes/damageDeposits'));
app.use('/api/extras', require('./routes/extras'));
app.use('/api/gmail', require('./routes/gmail'));

// ── Daily jobs (Alberta time; see services/schedule.js) ─────────────────────
const schedule = require('./services/schedule');
const housekeeping = require('./services/housekeeping');
schedule.registerJob('backup', 2, () => require('./services/backup').dailyBackup());
schedule.registerJob('complete-past-weddings', 3, ({ day }) => housekeeping.completePastWeddings(day));
schedule.registerJob('expire-proposals', 3, ({ day }) => housekeeping.expireProposals(day));
schedule.registerJob('morning-summary', 7, async ({ day }) => {
  const today = require('./services/today');
  const summary = today.todaySummary(day);
  const items = today.itemCount(summary);
  if (!items) return { sent: false, items };
  if (!process.env.ADMIN_EMAIL && !process.env.SMTP_USER) return { sent: false, reason: 'No ADMIN_EMAIL set' };
  const r = await require('./services/email').sendMorningSummary(summary);
  if (!r.delivered) throw new Error(`Morning summary not sent: ${r.error}`);
  return { sent: true, items };
}, { until: 11 });
schedule.registerJob('payment-reminders', 8, () => require('./services/paymentReminder').checkAndSendReminders());
schedule.registerJob('follow-ups', 8, () => require('./services/leadNurture').checkFollowUps());
// A job that fails (a backup above all) is emailed to the venue, not just logged.
schedule.setFailureHandler((name, err) => require('./services/email').sendJobFailureAdmin({ job: name, error: err.message }));
if (process.env.NODE_ENV !== 'test') schedule.startScheduler();
// The venue Gmail, checked every 5 minutes once connected (services/gmail.js).
if (process.env.NODE_ENV !== 'test') require('./services/gmail').startPolling();

// Health check. Must be registered BEFORE the production SPA catch-all below —
// Express matches in registration order, so app.get('*') would otherwise shadow
// it and return index.html with a 200, making the platform healthcheck pass even
// when every API router is broken.
app.get('/api/health', (req, res) => {
  // A trivial query proves the database file is open and readable; a server
  // that is up but cannot reach its data is not healthy.
  try {
    require('./db').prepare('SELECT 1').get();
  } catch (err) {
    console.error('[health] database check failed:', err.message);
    return res.status(503).json({ status: 'error', error: 'Database unavailable' });
  }
  // uptime_seconds makes a crash loop visible from the outside: if this keeps
  // resetting to a few seconds, the process is dying and being restarted, which
  // is what a 502 on every page actually means.
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime_seconds: Math.round(process.uptime()),
    booted_at: BOOTED_AT.toISOString(),
  });
});

// Unmatched /api paths must 404 as JSON. Without this the SPA catch-all answers
// them with the HTML shell and a 200, so a typo'd endpoint surfaces as a JSON
// parse error in the client instead of an honest 404.
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Serve built React frontend in production
if (IS_PROD) {
  const clientBuild = path.join(__dirname, '../client/dist');
  app.use(express.static(clientBuild));
  app.get('*', (req, res) => {
    res.sendFile(path.join(clientBuild, 'index.html'));
  });
}

// Error handler
// Internal error details go to the log, not to whoever made the request.
// Requests that are simply malformed (a garbled URL from a bot, bad JSON, a
// body too large) get their 4xx instead of being logged as a server fault.
app.use((err, req, res, next) => {
  if (err instanceof URIError) return res.status(400).json({ error: 'Bad request' });
  const status = err.status || err.statusCode;
  if (status >= 400 && status < 500) return res.status(status).json({ error: err.expose ? err.message : 'Bad request' });
  console.error(err.stack);
  res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
});

// ── Last-resort crash guards ─────────────────────────────────────────────────
// Node kills the process on an unhandled promise rejection, and Express 4 does
// not catch a rejected async route handler — so one failed email inside one
// request could take the whole CRM offline, and every page would answer 502
// until the platform noticed and restarted it. That has happened.
//
// Individual handlers still catch their own errors; this only stops a miss from
// being fatal. Both are logged loudly and prefixed so they are findable in the
// deploy log, because a swallowed crash that nobody can see is its own problem.
process.on('unhandledRejection', (reason) => {
  console.error('[FATAL-GUARD] Unhandled promise rejection — request failed, server kept running');
  console.error(reason instanceof Error ? reason.stack : reason);
});

process.on('uncaughtException', (err) => {
  // Node's own advice is to exit here, on the grounds that state may be
  // corrupt. For this app the realistic source is an async callback in one
  // request, and taking a venue's entire CRM offline is the worse failure —
  // Railway would restart it, but only after every page has been dead for a
  // while. Log it as needing investigation and stay up.
  console.error('[FATAL-GUARD] Uncaught exception — server kept running, investigate this');
  console.error(err?.stack || err);
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`Rustic Retreat CRM server running on port ${PORT}`);
});

module.exports = app;
