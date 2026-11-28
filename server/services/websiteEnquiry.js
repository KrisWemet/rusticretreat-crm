// Enquiries from the contact form on rusticretreatalberta.ca.
//
// That page is "Book a Venue Tour", so every enquiry is a tour request, whether
// or not the couple suggested dates.
//
// That form posts to Formspree, which emails the venue, and also sends a copy
// here so the couple lands in the CRM without anyone retyping it. Formspree
// stays the email notification, so nothing here emails staff.
//
// The form's fields are free text (a wedding date can be "Summer 2027"), so
// everything the couple wrote is kept in the notes; only an unambiguous date
// is copied into wedding_date.

const db = require('../db');
const { recordSystemSubmission, BOOKING_QUESTIONS } = require('./forms');

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july',
  'august', 'september', 'october', 'november', 'december'];

const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const pad = (n) => String(n).padStart(2, '0');

function isoDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

function monthIndex(word) {
  const w = word.toLowerCase();
  if (w.length < 3) return -1;
  return MONTHS.findIndex(m => m.startsWith(w));
}

// "2027-08-14", "August 14th, 2027", "Aug 14 2027", "14 August 2027" → ISO.
// Anything vaguer ("Summer 2027", "August 2027") → null.
function parseWeddingDate(text) {
  const s = clip(text, 100).replace(/(\d+)(st|nd|rd|th)\b/gi, '$1').replace(/,/g, ' ');
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return isoDate(+m[1], +m[2], +m[3]);
  m = s.match(/^([a-z]+)\.?\s+(\d{1,2})\s+(\d{4})$/i);
  if (m && monthIndex(m[1]) >= 0) return isoDate(+m[3], monthIndex(m[1]) + 1, +m[2]);
  m = s.match(/^(\d{1,2})\s+([a-z]+)\.?\s+(\d{4})$/i);
  if (m && monthIndex(m[2]) >= 0) return isoDate(+m[3], monthIndex(m[2]) + 1, +m[1]);
  return null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// A guest count typed as free text: "80", "about 80", "70-80" (the larger, so
// planning errs on the safe side). Nothing usable → null.
function parseGuestCount(text) {
  const nums = (clip(text, 100).match(/\d+/g) || []).map(Number).filter(n => n > 0 && n <= 1000);
  return nums.length ? Math.max(...nums) : null;
}

/**
 * Record one website enquiry. Returns { ok: true, coupleId, created } or
 * { ok: false, status, error }. A filled-in honeypot returns ok with no
 * couple, so bots get the same answer as people and learn nothing.
 */
function recordWebsiteEnquiry(body = {}, now = new Date()) {
  if (clip(body._gotcha, 200)) return { ok: true, coupleId: null, created: false, ignored: true };

  const partner1 = [clip(body.partner1FirstName, 80), clip(body.partner1LastName, 80)].filter(Boolean).join(' ');
  const partner2 = [clip(body.partner2FirstName, 80), clip(body.partner2LastName, 80)].filter(Boolean).join(' ');
  const email = clip(body.email, 200).toLowerCase();
  if (!partner1 || !partner2) return { ok: false, status: 400, error: 'Both partners’ names are required' };
  if (!EMAIL_RE.test(email)) return { ok: false, status: 400, error: 'A valid email address is required' };

  const phone = clip(body.phone, 40) || null;
  const weddingText = clip(body.weddingDate, 100);
  const tourDates = clip(body.tourDates, 500);
  const guests = clip(body.guestCount, 100);
  const prefers = clip(body.preferredContact, 20);
  const message = clip(body.message, 5000);
  const today = now.toISOString().slice(0, 10);

  const note = [
    `Website contact form, ${today}:`,
    weddingText && `Wedding date: ${weddingText}`,
    guests && `Guests: ${guests}`,
    tourDates && `Tour dates suggested: ${tourDates}`,
    prefers && `Prefers to be contacted by: ${prefers}`,
    message && `Message: ${message}`,
  ].filter(Boolean).join('\n');

  // The same answers, labelled, for the venue's notification email.
  const answers = [
    ['Couple', `${partner1} & ${partner2}`], ['Email', email], phone && ['Phone', phone],
    prefers && ['Prefers to be contacted by', prefers], weddingText && ['Wedding date', weddingText],
    guests && ['Guests', guests], tourDates && ['Tour dates suggested', tourDates], message && ['Message', message],
  ].filter(Boolean);

  const record = db.transaction(() => {
    const existing = db.prepare('SELECT * FROM couples WHERE LOWER(email) = ?').get(email);
    let coupleId, created;
    if (existing) {
      // A repeat enquiry adds to the record instead of being turned away.
      coupleId = existing.id; created = false;
      // An archived couple who writes in again is back in the client list.
      db.prepare(`UPDATE couples SET notes = ?, phone = COALESCE(phone, ?), archived_at = NULL,
                  wedding_date = COALESCE(wedding_date, ?), guest_count = COALESCE(guest_count, ?) WHERE id = ?`)
        .run(existing.notes ? `${existing.notes}\n\n${note}` : note, phone, parseWeddingDate(weddingText), parseGuestCount(guests), coupleId);
    } else {
      created = true;
      coupleId = db.prepare(`
        INSERT INTO couples (partner1_name, partner2_name, email, phone, wedding_date, status, pipeline_stage, notes, budget_total, guest_count)
        VALUES (?, ?, ?, ?, ?, 'inquiry', 'tour', ?, 0, ?)
      `).run(partner1, partner2, email, phone, parseWeddingDate(weddingText), note, parseGuestCount(guests)).lastInsertRowid;
    }

    // Every website enquiry asks for a site tour, so it starts in the Tour column.
    db.prepare(`UPDATE couples SET pipeline_stage = 'tour' WHERE id = ? AND (pipeline_stage IS NULL OR pipeline_stage = 'inquiry')`).run(coupleId);
    const names = `${partner1} & ${partner2}`;
    const tourNote = tourDates ? `Dates suggested on the website: ${tourDates}` : 'Requested on the website; no dates suggested yet.';
    const openTour = db.prepare(`SELECT id, notes FROM tours WHERE couple_id = ? AND status IN ('requested', 'scheduled')
                                 ORDER BY id DESC LIMIT 1`).get(coupleId);
    if (openTour) {
      // One open tour per couple: a repeat enquiry adds its dates to it.
      db.prepare('UPDATE tours SET notes = ? WHERE id = ?')
        .run(openTour.notes ? `${openTour.notes}\n${tourNote}` : tourNote, openTour.id);
    } else {
      db.prepare(`INSERT INTO tours (couple_id, name, email, phone, status, notes) VALUES (?, ?, ?, ?, 'requested', ?)`)
        .run(coupleId, names, email, phone, tourNote);
    }
    // The website promises a reply within 24 hours.
    const tomorrow = new Date(now.getTime() + 86400000).toISOString().slice(0, 10);
    db.prepare(`INSERT INTO tasks (title, description, couple_id, due_date, priority) VALUES (?, ?, ?, ?, 'high')`)
      .run('Follow up on website enquiry and book their tour',
        `${names} wrote in through the website contact form. The website promises a reply within 24 hours${prefers ? `; they prefer ${prefers}` : ''}. After their tour, send the booking questionnaire from their client page (Forms).`,
        coupleId, tomorrow);
    // The answers as an editable form response on the couple's record.
    recordSystemSubmission('website-enquiry', coupleId, body);
    return { coupleId, created };
  });

  return { ok: true, ...record(), notice: { coupleNames: `${partner1} & ${partner2}`, email, answers } };
}

// ── Booking requests (the 2026 and 2027 booking-request pages) ────────────────
// A fuller questionnaire from a couple ready to book. It records every answer,
// moves the couple to 'inquiry' and asks staff to review it and send a
// proposal; it books nothing, since dates and price are confirmed by staff.

// Labels as the questionnaire shows them, so the notes read the way the couple
// saw the questions. Fields not listed here are ignored. (Names, email and the
// form year are recorded separately.)
const NOT_IN_NOTES = new Set(['bookingForm', 'client1Name', 'client2Name', 'email']);
// Short labels for the notes and the venue's email, where the questionnaire
// asks a long question.
const SHORT = {
  package: 'Package', guestCount: 'Ceremony & reception guests', eventTypeOther: 'Event type (other)',
  contact1Name: 'On-site contact 1', contact1Role: 'Contact 1 role', contact1Phone: 'Contact 1 phone',
  contact2Name: 'On-site contact 2', contact2Role: 'Contact 2 role', contact2Phone: 'Contact 2 phone',
  activities: 'Special guest activities?', activitiesDetail: 'Activities', pets: 'Pets attending?',
  fireworks: 'Fireworks?', planningSupport: 'Planning support', heardAbout: 'Heard about us',
  vision: 'Their vision', anythingElse: 'Anything else',
};
const BOOKING_FIELDS = BOOKING_QUESTIONS.filter(([key]) => !NOT_IN_NOTES.has(key)).map(([key, label]) => [key, SHORT[key] || label]);

// The booking form asks for DD/MM/YYYY; its check-in picker gives YYYY-MM-DD.
function parseDayFirst(text) {
  const s = clip(text, 40);
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return isoDate(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/);
  if (m) return isoDate(+m[3], +m[2], +m[1]);
  return parseWeddingDate(s);
}

// A CRM package name as is (the CRM's own questionnaire offers them), or the
// website's "3-Day Weekend ($6,500)" → the CRM's package of that length, e.g.
// "5-Day Weekend ($7,500)" → "5-Day Experience". Unmatched text is left out.
function matchPackage(text) {
  const exact = db.prepare('SELECT name FROM packages WHERE name = ?').get(clip(text, 100));
  if (exact) return exact.name;
  const m = clip(text, 100).match(/(\d+)\s*-?\s*Day/i);
  if (!m) return null;
  const row = db.prepare("SELECT name FROM packages WHERE name LIKE ? ORDER BY is_active DESC, id LIMIT 1").get(`${m[1]}-Day%`);
  return row ? row.name : null;
}

function recordBookingRequest(body = {}, now = new Date()) {
  if (clip(body._gotcha, 200)) return { ok: true, coupleId: null, created: false, ignored: true };

  const partner1 = clip(body.client1Name, 120);
  const partner2 = clip(body.client2Name, 120);
  const email = clip(body.email, 200).toLowerCase();
  if (!partner1 || !partner2) return { ok: false, status: 400, error: 'Both clients’ names are required' };
  if (!EMAIL_RE.test(email)) return { ok: false, status: 400, error: 'A valid email address is required' };

  const year = /^\d{4}$/.test(clip(body.bookingForm, 10)) ? clip(body.bookingForm, 10) : null;
  const phone = clip(body.client1Phone, 40) || clip(body.contactPhone, 40) || null;
  const phone2 = clip(body.client2Phone, 40) || null;
  const weddingDate = parseDayFirst(body.eventDate) || parseDayFirst(body.checkinDate);
  const pkg = matchPackage(body.package);
  // Ceremony & reception guests (or the "over 80" estimate, if larger), else the total.
  const guestCount = Math.max(parseGuestCount(body.guestCount) || 0, parseGuestCount(body.over80Count) || 0)
    || parseGuestCount(body.totalGuestCount);
  // The stay they asked for; a check-out before check-in is dropped.
  const checkin = parseDayFirst(body.checkinDate);
  let checkout = parseDayFirst(body.checkoutDate);
  if (checkin && checkout && checkout < checkin) checkout = null;
  const heard = clip(body.heardAbout, 200) || null;
  const today = now.toISOString().slice(0, 10);

  const answers = BOOKING_FIELDS
    .map(([key, label]) => [label, clip(body[key], 2000)])
    .filter(([, v]) => v)
    .map(([label, v]) => `${label}: ${v}`);
  const note = [`Website booking request${year ? ` (${year} form)` : ''}, ${today}:`, ...answers].join('\n');

  const record = db.transaction(() => {
    const existing = db.prepare('SELECT * FROM couples WHERE LOWER(email) = ?').get(email);
    let coupleId, created;
    if (existing) {
      coupleId = existing.id; created = false;
      // A lead who now asks to book is an inquiry; later stages are left alone.
      db.prepare(`UPDATE couples SET notes = ?, phone = COALESCE(phone, ?), partner2_phone = COALESCE(partner2_phone, ?), archived_at = NULL,
                  wedding_date = COALESCE(wedding_date, ?), venue_package = COALESCE(venue_package, ?),
                  referral_source = COALESCE(referral_source, ?), guest_count = COALESCE(guest_count, ?),
                  checkin_date = COALESCE(checkin_date, ?), checkout_date = COALESCE(checkout_date, ?),
                  status = CASE WHEN status = 'lead' THEN 'inquiry' ELSE status END WHERE id = ?`)
        .run(existing.notes ? `${existing.notes}\n\n${note}` : note, phone, phone2, weddingDate, pkg, heard,
          guestCount, checkin, checkout, coupleId);
    } else {
      created = true;
      coupleId = db.prepare(`
        INSERT INTO couples (partner1_name, partner2_name, email, phone, partner2_phone, wedding_date, venue_package,
                             status, notes, budget_total, referral_source, guest_count, checkin_date, checkout_date)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'inquiry', ?, 0, ?, ?, ?, ?)
      `).run(partner1, partner2, email, phone, phone2, weddingDate, pkg, note, heard, guestCount, checkin, checkout).lastInsertRowid;
    }

    const summary = [clip(body.package, 100), clip(body.checkinDate, 20) && `check-in ${clip(body.checkinDate, 20)}`,
      clip(body.guestCount, 60) && `${clip(body.guestCount, 60)} guests`].filter(Boolean).join(', ');
    const tomorrow = new Date(now.getTime() + 86400000).toISOString().slice(0, 10);
    db.prepare(`INSERT INTO tasks (title, description, couple_id, due_date, priority) VALUES (?, ?, ?, ?, 'high')`)
      .run('Review booking request and send the contract',
        `${partner1} & ${partner2} sent a booking request through the website${summary ? ` (${summary})` : ''}. Check the dates are free, then Contracts → New Contract: the agreement fills in from their answers, which are also in the client notes.`,
        coupleId, tomorrow);
    // Dates are filed as 2027-08-14 so the form's date boxes can show them.
    const filed = { ...body };
    for (const key of ['eventDate', 'backupDate', 'checkinDate', 'checkoutDate']) filed[key] = parseDayFirst(body[key]) || body[key];
    recordSystemSubmission('booking-request', coupleId, filed);
    return { coupleId, created };
  });

  const mailAnswers = [['Couple', `${partner1} & ${partner2}`], ['Email', email], year && ['Booking form', year],
    ...BOOKING_FIELDS.map(([key, label]) => [label, clip(body[key], 2000)]).filter(([, v]) => v)].filter(Boolean);
  return { ok: true, ...record(), notice: { coupleNames: `${partner1} & ${partner2}`, email, answers: mailAnswers } };
}

// The same questionnaire, filled in by the couple on the private link staff
// sent from the CRM. Its answers are already saved on the form; this brings
// them onto the couple's record and asks staff to send the contract. Before the
// couple is booked their answers are the latest word, so they replace the
// date, package, guests and stay; after that they only fill gaps.
function applyBookingQuestionnaire(coupleId, answers = {}, now = new Date()) {
  const c = db.prepare('SELECT * FROM couples WHERE id = ?').get(coupleId);
  if (!c) return null;
  const early = ['lead', 'inquiry'].includes(c.status);
  const guestCount = Math.max(parseGuestCount(answers.guestCount) || 0, parseGuestCount(answers.over80Count) || 0)
    || parseGuestCount(answers.totalGuestCount);
  const checkin = parseDayFirst(answers.checkinDate);
  let checkout = parseDayFirst(answers.checkoutDate);
  if (checkin && checkout && checkout < checkin) checkout = null;
  const v = {
    wedding_date: parseDayFirst(answers.eventDate) || checkin, venue_package: matchPackage(answers.package),
    guest_count: guestCount || null, checkin_date: checkin, checkout_date: checkout,
    phone: clip(answers.client1Phone, 40) || null, partner2_phone: clip(answers.client2Phone, 40) || null,
    partner2_email: EMAIL_RE.test(clip(answers.client2Email, 200)) ? clip(answers.client2Email, 200).toLowerCase() : null,
    referral_source: clip(answers.heardAbout, 200) || null,
  };
  const replace = early ? ['wedding_date', 'venue_package', 'guest_count', 'checkin_date', 'checkout_date'] : [];
  const sets = Object.keys(v).map(k => (replace.includes(k) ? `${k} = COALESCE(?, ${k})` : `${k} = COALESCE(${k}, ?)`));
  const today = now.toISOString().slice(0, 10);
  const lines = BOOKING_FIELDS.map(([key, label]) => [label, clip(answers[key], 2000)]).filter(([, x]) => x).map(([l, x]) => `${l}: ${x}`);
  const note = [`Booking questionnaire (sent from the CRM), ${today}:`, ...lines].join('\n');
  const names = `${c.partner1_name} & ${c.partner2_name}`;
  db.transaction(() => {
    db.prepare(`UPDATE couples SET ${sets.join(', ')}, notes = ?,
      status = CASE WHEN status = 'lead' THEN 'inquiry' ELSE status END WHERE id = ?`)
      .run(...Object.values(v), c.notes ? `${c.notes}\n\n${note}` : note, coupleId);
    // One "send the contract" task at a time: a couple changing their answers
    // does not pile up tasks.
    const open = db.prepare("SELECT id FROM tasks WHERE couple_id = ? AND title = 'Review booking questionnaire and send the contract' AND COALESCE(completed, 0) = 0").get(coupleId);
    if (!open && early) {
      const summary = [clip(answers.package, 100), checkin && `check-in ${checkin}`, guestCount && `${guestCount} guests`].filter(Boolean).join(', ');
      const tomorrow = new Date(now.getTime() + 86400000).toISOString().slice(0, 10);
      db.prepare(`INSERT INTO tasks (title, description, couple_id, due_date, priority) VALUES (?, ?, ?, ?, 'high')`)
        .run('Review booking questionnaire and send the contract',
          `${names} filled in the booking questionnaire${summary ? ` (${summary})` : ''}. Check the dates are free, then Contracts → New Contract: the agreement fills in from their answers (under Forms on their client page).`,
          coupleId, tomorrow);
    }
  })();
  const mailAnswers = [['Couple', names], ['Email', c.email],
    ...BOOKING_FIELDS.map(([key, label]) => [label, clip(answers[key], 2000)]).filter(([, x]) => x)];
  return { coupleNames: names, email: c.email, answers: mailAnswers };
}

module.exports = { recordWebsiteEnquiry, recordBookingRequest, applyBookingQuestionnaire, parseWeddingDate, parseDayFirst, parseGuestCount };
