// Connecting the venue Gmail and reading what it holds about a couple.
// See services/gmail.js.
const express = require('express');
const router = express.Router();
const db = require('../db');
const gmail = require('../services/gmail');
const { authenticateToken, requireAdmin } = require('../middleware/auth');

// The address this request came in on (https://crm.… behind Railway's proxy;
// index.js trusts it for the protocol).
const origin = (req) => `${req.protocol}://${req.get('host')}`;

router.get('/status', authenticateToken, (req, res) => res.json(gmail.status()));

// Starts the Google sign-in; the page sends the browser to the returned URL.
router.post('/connect', authenticateToken, requireAdmin, (req, res) => {
  try { res.json({ url: gmail.authUrl(req.user.userId, origin(req)) }); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

// Google sends the browser back here. Public (the browser carries no CRM
// token on a redirect); the one-time state proves it started from Settings.
router.get('/callback', async (req, res) => {
  // Back to Settings on the address Google returned to, where staff are signed in.
  const back = (q) => res.redirect(`${origin(req)}/settings?${new URLSearchParams(q)}#gmail`);
  if (req.query.error) return back({ gmail: 'error', reason: req.query.error === 'access_denied' ? 'You cancelled the Google sign-in.' : String(req.query.error) });
  try {
    await gmail.finishConnect({ code: String(req.query.code || ''), state: String(req.query.state || '') });
    gmail.sync().catch(err => console.error('[gmail] first check failed:', err.message));
    back({ gmail: 'connected' });
  } catch (err) {
    console.error('[gmail] connect failed:', err.message);
    back({ gmail: 'error', reason: err.message.slice(0, 300) });
  }
});

router.post('/sync', authenticateToken, async (req, res) => {
  try { res.json(await gmail.sync()); }
  catch (err) { res.status(502).json({ error: `Could not check Gmail: ${err.message}` }); }
});

router.post('/disconnect', authenticateToken, requireAdmin, async (req, res) => {
  await gmail.disconnect();
  res.json({ ok: true });
});

router.get('/couple/:id', authenticateToken, (req, res) => {
  res.json({ status: gmail.status(), emails: gmail.emailsFor(Number(req.params.id)) });
});

router.get('/awaiting-reply', authenticateToken, (req, res) => res.json(gmail.awaitingReply()));

// "No reply needed": clears the couple from the waiting list until they write again.
router.post('/couple/:id/handled', authenticateToken, (req, res) => {
  if (!db.prepare('SELECT 1 FROM couples WHERE id = ?').get(req.params.id)) return res.status(404).json({ error: 'Couple not found' });
  gmail.markHandled(Number(req.params.id));
  res.json({ ok: true });
});

module.exports = router;
