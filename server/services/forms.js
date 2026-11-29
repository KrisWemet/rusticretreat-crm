// Forms: questions, a couple's answers, private links, and the website forms.
//
// A form is a list of questions (form_fields). Giving a form to a couple makes
// an assignment, and its answers are form_responses. Answers can come from
// staff typing them in, from the couple through a private link, or from the
// website's contact and booking-request forms.

const crypto = require('crypto');
const db = require('../db');

const FIELD_TYPES = ['text', 'textarea', 'number', 'date', 'select', 'checkbox'];
const LINK_DAYS = 60;

// Save a form's questions without losing answers already given. Answers point
// at a question's id (and are deleted with it), so questions are updated in
// place by id; only questions actually removed are deleted.
function saveFields(formId, fields) {
  const current = new Set(db.prepare('SELECT id FROM form_fields WHERE form_id = ?').all(formId).map(r => r.id));
  const keep = new Set();
  const update = db.prepare(`UPDATE form_fields SET label = ?, field_type = ?, options = ?, required = ?, order_index = ?
                             WHERE id = ? AND form_id = ?`);
  const insert = db.prepare(`INSERT INTO form_fields (form_id, label, field_type, options, required, order_index, field_key)
                             VALUES (?, ?, ?, ?, ?, ?, ?)`);
  (fields || []).forEach((f, idx) => {
    const type = FIELD_TYPES.includes(f.field_type) ? f.field_type : 'text';
    const options = f.options ? (typeof f.options === 'string' ? f.options : JSON.stringify(f.options)) : null;
    const label = String(f.label || '').trim() || 'Question';
    const id = Number(f.id);
    if (id && current.has(id)) {
      update.run(label, type, options, f.required ? 1 : 0, idx, id, formId);
      keep.add(id);
    } else {
      insert.run(formId, label, type, options, f.required ? 1 : 0, idx, f.field_key || null);
    }
  });
  for (const id of current) if (!keep.has(id)) db.prepare('DELETE FROM form_fields WHERE id = ?').run(id);
}

function fieldsWithValues(assignment) {
  return db.prepare(`
    SELECT ff.id, ff.label, ff.field_type, ff.options, ff.required, ff.order_index, ff.field_key,
           ff.section_title, ff.section_intro, ff.help_text, r.value
    FROM form_fields ff
    LEFT JOIN form_responses r ON r.field_id = ff.id AND r.assignment_id = ?
    WHERE ff.form_id = ?
    ORDER BY ff.order_index, ff.id
  `).all(assignment.id, assignment.form_id);
}

function fullAssignment(id) {
  const assignment = db.prepare(`
    SELECT fa.*, c.partner1_name, c.partner2_name, c.email AS couple_email, c.partner2_email
    FROM form_assignments fa JOIN couples c ON c.id = fa.couple_id WHERE fa.id = ?
  `).get(id);
  if (!assignment) return null;
  const form = db.prepare('SELECT id, title, description, closing_text, system_key FROM forms WHERE id = ?').get(assignment.form_id);
  const { access_token, ...safe } = assignment;
  return { assignment: { ...safe, has_link: !!access_token }, form, fields: fieldsWithValues(assignment) };
}

// Replace an assignment's answers. `answers` maps field id to value; ids that
// are not questions on this form are ignored. Required questions are checked
// only when the answers are submitted as complete.
function saveAnswers(assignment, answers, { by, complete = true } = {}) {
  const fields = db.prepare('SELECT id, label, required FROM form_fields WHERE form_id = ?').all(assignment.form_id);
  const valid = new Set(fields.map(f => f.id));
  const clean = {};
  for (const [k, v] of Object.entries(answers || {})) {
    if (valid.has(Number(k)) && v != null && String(v).trim() !== '') clean[Number(k)] = String(v).slice(0, 10000);
  }
  // Answers the website filed are kept as the couple gave them: staff can
  // correct them without first filling every required question.
  if (complete && assignment.filled_by !== 'website') {
    const missing = fields.filter(f => f.required && !(f.id in clean)).map(f => f.label);
    if (missing.length) return { ok: false, error: `Please answer: ${missing.join(', ')}` };
  }
  db.transaction(() => {
    db.prepare('DELETE FROM form_responses WHERE assignment_id = ?').run(assignment.id);
    const insert = db.prepare('INSERT INTO form_responses (assignment_id, field_id, value) VALUES (?, ?, ?)');
    for (const [fieldId, value] of Object.entries(clean)) insert.run(assignment.id, Number(fieldId), value);
    db.prepare(`UPDATE form_assignments SET
                  status = CASE WHEN ? THEN 'completed' ELSE status END,
                  submitted_at = CASE WHEN ? AND submitted_at IS NULL THEN datetime('now') ELSE submitted_at END,
                  filled_by = COALESCE(filled_by, ?), updated_by = ?, updated_at = datetime('now')
                WHERE id = ?`)
      .run(complete ? 1 : 0, complete ? 1 : 0, by || null, by || null, assignment.id);
  })();
  return { ok: true };
}

// A private link for the couple, like a contract signing link. Re-issuing gives
// a fresh token, so an old link stops working once a new one is sent.
function issueLink(assignmentId) {
  const token = crypto.randomBytes(24).toString('hex');
  const expires = new Date(Date.now() + LINK_DAYS * 86400000).toISOString();
  db.prepare('UPDATE form_assignments SET access_token = ?, token_expires_at = ?, link_sent_at = datetime(\'now\') WHERE id = ?')
    .run(token, expires, assignmentId);
  return { token, expires };
}

function assignmentForToken(token) {
  if (!/^[a-f0-9]{48}$/.test(String(token || ''))) return null;
  const a = db.prepare('SELECT * FROM form_assignments WHERE access_token = ?').get(token);
  if (!a || (a.token_expires_at && new Date(a.token_expires_at) < new Date())) return null;
  return a;
}

// ── The website's forms ──────────────────────────────────────────────────────
// Each is a normal CRM form (so its answers can be viewed and edited like any
// other), created on first use and marked with a system_key. Questions are
// matched to the website's field names by field_key; new ones are appended and
// staff edits to a label are kept.
// The booking questionnaire, as on the venue's own 2027 Booking Questionnaire
// (Word/PDF, 20 Aug 2026), question by question, keyed by the website's field
// names: [key, label, type, options, required, extra]. extra may carry a
// section heading and intro shown above the question, and a help line under
// its label. Both the website's booking-request pages and the private link
// staff send from the CRM file their answers here.
//
// The website's older booking page asked a few more questions; they are kept
// at the end so its answers still have a home, and couples never see them on
// the CRM link (websiteOnly).
const BOOKING_QUESTIONS = [
  ['client1Name', 'Client 1: Full legal name', 'text', null, true, { section: '1. Your Details' }],
  ['client2Name', 'Client 2: Full legal name', 'text', null, true],
  ['client1Phone', 'Client 1: Phone number'],
  ['client2Phone', 'Client 2: Phone number'],
  ['email', 'Client 1: Email address', 'text', null, true],
  ['client2Email', 'Client 2: Email address'],
  ['address', 'Mailing address (street)'],
  ['city', 'City'],
  ['province', 'Province'],
  ['postal', 'Postal code'],
  ['contactPref', 'Preferred contact method', 'select', ['Text message', 'Email']],

  ['eventDate', 'Wedding / event date', 'date', null, true, { section: '2. Your Event' }],
  ['checkinDate', 'Check-in date', 'date', null, false, { help: 'Standard check-in time is 8:00 AM; standard check-out time is 8:00 PM.' }],
  ['checkoutDate', 'Check-out date', 'date', null, false, { help: 'Fills in from your check-in date and package; change it if you need to.' }],
  ['eventType', 'Event type', 'select', ['Wedding Weekend', 'Elopement', 'Other (describe below)']],
  ['eventTypeOther', 'If other, please describe'],

  ['package', 'Which package are you interested in?', 'select', 'packages', true, { section: '3. Package & Access',
    intro: "Tip: If you're planning an Event Day with your guests, we highly recommend the 5-Day Weekend package. The extra days allow plenty of time for setup and clean-up so you're not rushing celebration days with your guests." }],

  ['guestCount', 'Estimated ceremony & reception guest count', 'text', null, false, { section: '4. Guest Counts',
    intro: 'The Basic Venue Package includes up to 80 ceremony & reception guests and 60 overnight camping guests (up to 12 tents and 8 RVs). Our hard cap is 100 guests, 15 RVs, and unlimited tents.' }],

  ['contact1Name', 'On-site contact 1: Full name', 'text', null, false, { section: '5. On-Site Contacts',
    intro: 'Please designate two trusted people who will act as your on-site contacts on the day of your wedding. These are the people our team will reach out to with any questions, so you can stay fully present in your moment. Choose people who are calm under pressure, know your vision, and are empowered to make decisions on your behalf.' }],
  ['contact1Role', 'On-site contact 1: Relationship / role (e.g. MOH, Best Man)'],
  ['contact1Phone', 'On-site contact 1: Phone number'],
  ['contact2Name', 'On-site contact 2: Full name'],
  ['contact2Role', 'On-site contact 2: Relationship / role'],
  ['contact2Phone', 'On-site contact 2: Phone number'],

  ['activities', 'Are you planning any special guest activities on the property? (e.g. paintball, inflatables, axe throwing, all require advance Venue approval)',
    'select', ['Yes (describe below)', 'No', 'Not sure yet'], false, { section: '6. Activities & Special Requests' }],
  ['activitiesDetail', 'Tell us about your ideas or what you would love to see — no need to have it all figured out yet!', 'textarea'],
  ['pets', 'Do you have pets attending? (cabin stays only, $50 pet cleaning fee applies)', 'select', ['Yes', 'No']],

  ['fireworks', 'Are you interested in a private fireworks display?', 'select',
    ['Yes, I’m interested', 'No, not interested', 'Maybe, let’s discuss later!'], false, { section: '7. Fireworks Interest',
    intro: 'Fireworks displays are arranged exclusively through Rustic Retreat and are confirmed in the week prior to your event, subject to any active Fire Ban, Advisory, or Restriction. Guest-supplied fireworks, sky lanterns, or pyrotechnics of any kind are strictly prohibited. A separate Fireworks Order Form will be provided if you wish to proceed. This section is for interest only, no commitment or payment required here.' }],

  ['planningSupport', 'Are you interested in Full Wedding Planning Services?', 'select',
    ['Full Wedding Planning', 'Day-Of Coordination', 'Not sure yet', 'Not interested at this time'], false, { section: '8. Planning Support' }],

  ['heardAbout', 'How did you hear about Rustic Retreat?', 'text', null, false, { section: '9. A Bit About You',
    intro: 'This section is entirely optional, just for us to get to know you a little before we connect!' }],
  ['vision', 'Tell us a little about your vision for your day', 'textarea', null, false, { help: 'Completely optional, share as much or as little as you like.' }],

  ['anythingElse', 'Any questions for us, or anything else you’d like us to know before we prepare your contract?', 'textarea', null, false, { section: '10. Anything Else?' }],

  // Only on the website's older booking page. Kept for its answers; couples
  // are not asked these on the CRM link.
  ['bookingForm', 'Booking form year', 'text', null, false, { websiteOnly: true, section: 'From the website booking page only',
    intro: 'Older questions only the website booking page asks. Couples do not see these on the link sent from the CRM.' }],
  ['backupDate', 'Second-choice date', 'date', null, false, { websiteOnly: true }],
  ['totalGuestCount', 'Total guests', 'text', null, false, { websiteOnly: true }],
  ['over80', 'More than 80 ceremony/reception guests?', 'text', null, false, { websiteOnly: true }],
  ['over80Count', 'Approximate total if over 80', 'text', null, false, { websiteOnly: true }],
  ['overnightGuests', 'Overnight camping guests', 'text', null, false, { websiteOnly: true }],
  ['tents', 'Tents', 'text', null, false, { websiteOnly: true }],
  ['rvs', 'RVs', 'text', null, false, { websiteOnly: true }],
  ['contactPhone', 'Best phone for texts', 'text', null, false, { websiteOnly: true }],
  ['contactEmail', 'Best email', 'text', null, false, { websiteOnly: true }],
  ['drones', 'Drones?', 'text', null, false, { websiteOnly: true }],
  ['structures', 'Temporary structures?', 'text', null, false, { websiteOnly: true }],
  ['structuresDetail', 'Structures', 'textarea', null, false, { websiteOnly: true }],
  ['dj', 'DJ or band?', 'text', null, false, { websiteOnly: true }],
  ['caterer', 'Caterer?', 'text', null, false, { websiteOnly: true }],
  ['generator', 'Generator needed?', 'text', null, false, { websiteOnly: true }],
  ['powerOther', 'Other items needing power', 'textarea', null, false, { websiteOnly: true }],
  ['fireworksBudget', 'Fireworks budget', 'text', null, false, { websiteOnly: true }],
  ['photoPermission', 'Photo & story permission', 'text', null, false, { websiteOnly: true }],
];
// Questions a couple never sees on their private link.
const HIDDEN_FROM_COUPLE = new Set(BOOKING_QUESTIONS.filter(q => q[5]?.websiteOnly).map(q => q[0]));
// Bump when BOOKING_QUESTIONS' wording or order changes: the live form is
// then rewritten to match (answers are kept; they hang off the question ids).
const BOOKING_VERSION = 3;

const SYSTEM_FORMS = {
  'website-enquiry': {
    title: 'Website inquiry (contact page)',
    // Bumped so the live form's stored title is rewritten ("enquiry" → "inquiry").
    version: 1,
    description: 'Filled in automatically from the "Book a Venue Tour" form on rusticretreatalberta.ca.',
    fields: [
      ['partner1FirstName', 'Partner 1 first name'], ['partner1LastName', 'Partner 1 last name'],
      ['partner2FirstName', 'Partner 2 first name'], ['partner2LastName', 'Partner 2 last name'],
      ['email', 'Email'], ['phone', 'Phone'], ['preferredContact', 'Preferred contact method'],
      ['weddingDate', 'Wedding date'], ['tourDates', 'Tour dates suggested'], ['guestCount', 'Guest count'],
      ['message', 'Message', 'textarea'],
    ],
  },
  // Couples see this title and description on their private link: the
  // venue's own wording from the questionnaire.
  'booking-request': {
    title: 'Booking questionnaire',
    description: 'Thank you so much for touring Rustic Retreat with us — we loved meeting you and hope you left with a clear picture of your day here! Please complete this questionnaire so we can prepare your contract and confirm your booking details. Your date is not confirmed until your contract is signed and the initial deposit has been received.',
    closing: 'Once we receive your completed questionnaire, we will prepare your contract and reach out to confirm next steps.',
    version: BOOKING_VERSION,
    fields: BOOKING_QUESTIONS,
  },
};

// 2027-08-14 or day-first 14/08/2027 → 2027-08-14; anything else → null.
function isoDay(text) {
  const s = String(text || '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) m = [+m[1], +m[2], +m[3]];
  else { m = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/); if (m) m = [+m[3], +m[2], +m[1]]; }
  if (!m) return null;
  const d = new Date(Date.UTC(m[0], m[1] - 1, m[2]));
  return d.getUTCMonth() === m[1] - 1 && d.getUTCDate() === m[2] ? d.toISOString().slice(0, 10) : null;
}

// "packages" stands for the venue's active packages.
function optionsFor(options) {
  if (options === 'packages') return db.prepare('SELECT name FROM packages WHERE is_active = 1 ORDER BY id').all().map(r => r.name);
  return options || null;
}

const defaultType = (fieldKey) => (/vision|anything|message|detail/i.test(fieldKey) ? 'textarea' : 'text');

function ensureSystemForm(key, extraFields = []) {
  const def = SYSTEM_FORMS[key];
  let form = db.prepare('SELECT * FROM forms WHERE system_key = ?').get(key);
  if (!form) {
    const id = db.prepare('INSERT INTO forms (title, description, system_key, closing_text, system_version) VALUES (?, ?, ?, ?, ?)')
      .run(def.title, def.description, key, def.closing || null, def.version || 0).lastInsertRowid;
    form = db.prepare('SELECT * FROM forms WHERE id = ?').get(id);
  }
  const rows = db.prepare('SELECT id, field_key FROM form_fields WHERE form_id = ?').all(form.id);
  const have = new Map(rows.map(r => [r.field_key, r.id]));

  // A newer definition rewrites the form to match it: title, intro, each
  // question's wording, type, choices and place. Answers stay with their
  // question.
  const stale = def.version && (form.system_version || 0) < def.version;
  if (stale) {
    db.prepare('UPDATE forms SET title = ?, description = ?, closing_text = ?, system_version = ? WHERE id = ?')
      .run(def.title, def.description, def.closing || null, def.version, form.id);
    form = db.prepare('SELECT * FROM forms WHERE id = ?').get(form.id);
  }

  let order = db.prepare('SELECT COALESCE(MAX(order_index), -1) AS m FROM form_fields WHERE form_id = ?').get(form.id).m;
  const seen = new Set();
  def.fields.concat(extraFields).forEach(([fieldKey, label, type, options, required, extra = {}], idx) => {
    if (seen.has(fieldKey)) return;
    seen.add(fieldKey);
    const t = type || defaultType(fieldKey);
    const opts = optionsFor(options);
    const cols = [label, t, opts ? JSON.stringify(opts) : null, required ? 1 : 0,
      extra.section || null, extra.intro || null, extra.help || null];
    if (have.has(fieldKey)) {
      if (!stale) return;
      const id = have.get(fieldKey);
      db.prepare(`UPDATE form_fields SET label = ?, field_type = ?, options = ?, required = ?, section_title = ?, section_intro = ?,
        help_text = ?, order_index = ? WHERE id = ?`).run(...cols, idx, id);
      // Dates the website sent day first (14/08/2027) become 2027-08-14, so a
      // date box can show them.
      if (t === 'date') {
        for (const r of db.prepare('SELECT id, value FROM form_responses WHERE field_id = ?').all(id)) {
          const iso = isoDay(r.value);
          if (iso && iso !== r.value) db.prepare('UPDATE form_responses SET value = ? WHERE id = ?').run(iso, r.id);
        }
      }
      return;
    }
    const id = db.prepare(`INSERT INTO form_fields (form_id, label, field_type, options, required, section_title, section_intro, help_text,
      field_key, order_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(form.id, ...cols, fieldKey, def.version ? idx : ++order).lastInsertRowid;
    have.set(fieldKey, id);
  });
  return { form, fieldIds: have };
}

// The answers on one assignment, by the website's field names.
function answersByKey(assignmentId) {
  return Object.fromEntries(db.prepare(`SELECT ff.field_key, r.value FROM form_responses r JOIN form_fields ff ON ff.id = r.field_id
    WHERE r.assignment_id = ? AND ff.field_key IS NOT NULL`).all(assignmentId).map(r => [r.field_key, r.value]));
}

// Staff send the booking questionnaire from the CRM. The couple gets one
// questionnaire to fill in: sending again re-sends the same one (with a fresh
// link). A new one starts with what the CRM already knows filled in.
function bookingQuestionnaireFor(coupleId) {
  const couple = db.prepare('SELECT * FROM couples WHERE id = ?').get(coupleId);
  if (!couple) return null;
  const { form, fieldIds } = ensureSystemForm('booking-request');
  const open = db.prepare(`SELECT * FROM form_assignments WHERE form_id = ? AND couple_id = ? AND (filled_by IS NULL OR filled_by <> 'website')
    ORDER BY id DESC LIMIT 1`).get(form.id, coupleId);
  if (open) return { assignment: open, created: false };
  const id = db.prepare('INSERT INTO form_assignments (form_id, couple_id) VALUES (?, ?)').run(form.id, coupleId).lastInsertRowid;
  const pkgOptions = optionsFor('packages');
  const known = {
    client1Name: couple.partner1_name, client2Name: couple.partner2_name, email: couple.email,
    client1Phone: couple.phone, client2Phone: couple.partner2_phone, client2Email: couple.partner2_email,
    package: pkgOptions.includes(couple.venue_package) ? couple.venue_package : null,
    eventDate: couple.wedding_date, checkinDate: couple.checkin_date, checkoutDate: couple.checkout_date,
    guestCount: couple.guest_count, heardAbout: couple.referral_source,
  };
  const insert = db.prepare('INSERT INTO form_responses (assignment_id, field_id, value) VALUES (?, ?, ?)');
  for (const [k, v] of Object.entries(known)) if (v != null && v !== '' && fieldIds.has(k)) insert.run(id, fieldIds.get(k), String(v));
  return { assignment: db.prepare('SELECT * FROM form_assignments WHERE id = ?').get(id), created: true };
}

// File one website submission as a completed assignment for the couple. Every
// submission is its own assignment, so repeat inquiries keep their history.
function recordSystemSubmission(key, coupleId, values, extraFields = []) {
  const { form, fieldIds } = ensureSystemForm(key, extraFields);
  const id = db.prepare(`INSERT INTO form_assignments (form_id, couple_id, status, submitted_at, filled_by, updated_at)
                         VALUES (?, ?, 'completed', datetime('now'), 'website', datetime('now'))`).run(form.id, coupleId).lastInsertRowid;
  const insert = db.prepare('INSERT INTO form_responses (assignment_id, field_id, value) VALUES (?, ?, ?)');
  for (const [fieldKey, value] of Object.entries(values)) {
    const v = String(value ?? '').trim();
    if (v && fieldIds.has(fieldKey)) insert.run(id, fieldIds.get(fieldKey), v.slice(0, 10000));
  }
  return id;
}

module.exports = {
  saveFields, fieldsWithValues, fullAssignment, saveAnswers, issueLink, assignmentForToken,
  ensureSystemForm, recordSystemSubmission, LINK_DAYS,
  BOOKING_QUESTIONS, HIDDEN_FROM_COUPLE, answersByKey, bookingQuestionnaireFor,
};
