// What the venue needs to know today and this week — one list shared by the
// dashboard panel and the 7 am summary email, so the two never disagree.
const db = require('../db');
const { needsFollowUp } = require('./leadNurture');
const { defaultEndDate } = require('./bookingRules');
const damageDeposit = require('./damageDeposit');

function addDays(day, n) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const names = r => [r.partner1_name, r.partner2_name].filter(Boolean).join(' & ');

function todaySummary(today) {
  const weekEnd = addDays(today, 6);
  const live = "c.archived_at IS NULL AND c.status != 'cancelled'";

  // Tour times are entered as Alberta local time ("2026-10-03T10:00").
  const tours = db.prepare(`
    SELECT t.id, t.couple_id, t.name, t.scheduled_at, t.email, t.phone
    FROM tours t LEFT JOIN couples c ON c.id = t.couple_id
    WHERE t.status = 'scheduled' AND substr(t.scheduled_at, 1, 10) BETWEEN ? AND ?
      AND (c.id IS NULL OR c.archived_at IS NULL)
    ORDER BY t.scheduled_at
  `).all(today, weekEnd);
  const tourRequests = db.prepare(`
    SELECT COUNT(*) AS n FROM tours t LEFT JOIN couples c ON c.id = t.couple_id
    WHERE t.status = 'requested' AND (c.id IS NULL OR c.archived_at IS NULL)
  `).get().n;

  const tasks = db.prepare(`
    SELECT t.id, t.title, t.due_date, t.priority, t.couple_id, c.partner1_name, c.partner2_name
    FROM tasks t LEFT JOIN couples c ON c.id = t.couple_id
    WHERE t.completed = 0 AND t.due_date IS NOT NULL AND t.due_date <= ?
      AND (c.id IS NULL OR c.archived_at IS NULL)
    ORDER BY t.due_date, CASE t.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END
  `).all(today);

  const payments = db.prepare(`
    SELECT i.id, i.description, i.amount, i.due_date, i.couple_id, c.partner1_name, c.partner2_name
    FROM invoices i JOIN couples c ON c.id = i.couple_id
    WHERE i.paid = 0 AND i.due_date IS NOT NULL AND i.due_date <= ? AND ${live}
    ORDER BY i.due_date
  `).all(addDays(today, 7));

  const contracts = db.prepare(`
    SELECT ct.id, ct.title, ct.couple_id, ct.sent_at, ct.signing_expires_at, c.partner1_name, c.partner2_name,
      (SELECT s.name FROM contract_signers s WHERE s.contract_id = ct.id AND s.status != 'signed' ORDER BY s.sign_order LIMIT 1) AS waiting_on
    FROM contracts ct JOIN couples c ON c.id = ct.couple_id
    WHERE ct.status = 'sent' AND ${live}
    ORDER BY ct.sent_at
  `).all();

  const forms = db.prepare(`
    SELECT fa.id, fa.couple_id, fa.link_sent_at, f.title, c.partner1_name, c.partner2_name
    FROM form_assignments fa JOIN forms f ON f.id = fa.form_id JOIN couples c ON c.id = fa.couple_id
    WHERE fa.status = 'pending' AND fa.link_sent_at IS NOT NULL AND ${live}
    ORDER BY fa.link_sent_at
  `).all();

  const weddings = db.prepare(`
    SELECT b.id, b.couple_id, b.event_date, b.end_date, b.package_name, b.guest_count, c.partner1_name, c.partner2_name
    FROM bookings b JOIN couples c ON c.id = b.couple_id
    WHERE b.event_date IS NOT NULL AND b.event_date <= ? AND ${live}
    ORDER BY b.event_date
  `).all(weekEnd).map(b => ({ ...b, end_date: b.end_date || defaultEndDate(b.event_date, b.package_name) || b.event_date }))
    .filter(b => b.end_date >= today);

  // Couples write from their portal; until a member of staff opens the
  // conversation the messages count as unread.
  const unread = db.prepare(`
    SELECT m.couple_id, COUNT(*) AS n, substr(MIN(m.created_at), 1, 10) AS oldest, c.partner1_name, c.partner2_name
    FROM messages m JOIN couples c ON c.id = m.couple_id
    WHERE m.sender_type = 'couple' AND m.read_at IS NULL AND ${live}
    GROUP BY m.couple_id ORDER BY MIN(m.created_at)
  `).all();

  return {
    today, week_end: weekEnd,
    unread_messages: unread.map(m => ({ ...m, couple_names: names(m) })),
    tours_today: tours.filter(t => t.scheduled_at.slice(0, 10) === today),
    tours_week: tours.filter(t => t.scheduled_at.slice(0, 10) !== today),
    tour_requests: tourRequests,
    tasks_due: tasks.map(t => ({ ...t, couple_names: t.couple_id ? names(t) : null, overdue: t.due_date < today })),
    payments_due: payments.map(p => ({ ...p, couple_names: names(p), overdue: p.due_date < today })),
    follow_ups: needsFollowUp().map(c => ({ ...c, couple_names: names(c) })),
    // Couples who emailed the venue Gmail a day ago or more with no reply yet.
    emails_waiting: require('./gmail').awaitingReply().map(c => ({ ...c, couple_names: names(c) })),
    contracts_waiting: contracts.map(c => ({ ...c, couple_names: names(c) })),
    forms_waiting: forms.map(f => ({ ...f, couple_names: names(f) })),
    weddings_week: weddings.map(w => ({ ...w, couple_names: names(w), on_site: w.event_date <= today })),
    // The damage deposit (agreement Section 4.2): collect at check-in, inspect
    // within 48 hours of check-out, send the refund.
    deposits: damageDeposit.actionList(today, weekEnd),
  };
}

// How many things are in the summary (weddings and tours count as news too).
function itemCount(s) {
  return s.tours_today.length + s.tours_week.length + s.tasks_due.length + s.payments_due.length +
    s.follow_ups.length + s.contracts_waiting.length + s.forms_waiting.length + s.weddings_week.length +
    (s.unread_messages ? s.unread_messages.length : 0) + (s.emails_waiting ? s.emails_waiting.length : 0) +
    (s.deposits ? s.deposits.collect.length + s.deposits.inspect.length + s.deposits.refund.length : 0);
}

module.exports = { todaySummary, itemCount, addDays };
