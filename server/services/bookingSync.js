// A booking is where the stay is entered; the couple's record carries the same
// facts for everything that reads it (the client list, the portal countdown,
// proposals, agreements). After a booking is saved, fill the couple's wedding
// date, package and guest count from it, without overwriting anything staff
// set themselves: a field is filled when it is empty, or when it still holds
// what the booking said before this change.
// Loaded when used: db.js runs a one-time catch-up that requires this file
// while db.js itself is still loading.
const getDb = () => require('../db');

const addDays = (d, n) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

// The wedding day in a stay: its first Saturday (a 3-Day Weekend checks in on
// Friday), else the check-in day.
function weddingDayOf(b) {
  if (!b?.event_date) return null;
  const last = b.end_date && b.end_date >= b.event_date ? b.end_date : b.event_date;
  for (let d = b.event_date; d <= last; d = addDays(d, 1)) {
    if (new Date(`${d}T00:00:00Z`).getUTCDay() === 6) return d;
  }
  return b.event_date;
}

function syncCoupleFromBooking(booking, before = null, { markBooked = true } = {}) {
  if (!booking?.couple_id) return;
  const db = getDb();
  const c = db.prepare('SELECT * FROM couples WHERE id = ?').get(booking.couple_id);
  if (!c) return;
  const take = (current, old, value) => (value != null && value !== '' && (current == null || current === '' || (old != null && String(current) === String(old))) ? value : current);
  const wedding = take(c.wedding_date, before ? weddingDayOf(before) : null, weddingDayOf(booking));
  const pkg = take(c.venue_package, before?.package_name, booking.package_name || null);
  const guests = take(c.guest_count, before?.guest_count, booking.guest_count ? Number(booking.guest_count) : null);
  const promote = markBooked && ['lead', 'inquiry'].includes(c.status);
  db.prepare(`UPDATE couples SET wedding_date = ?, venue_package = ?, guest_count = ?,
      status = CASE WHEN ? THEN 'booked' ELSE status END,
      pipeline_stage = CASE WHEN ? THEN 'booked' ELSE pipeline_stage END
    WHERE id = ?`).run(wedding, pkg, guests, promote ? 1 : 0, promote ? 1 : 0, c.id);
}

module.exports = { syncCoupleFromBooking, weddingDayOf };
