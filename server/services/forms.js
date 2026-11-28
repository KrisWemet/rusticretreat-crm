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
    SELECT ff.id, ff.label, ff.field_type, ff.options, ff.required, ff.order_index, ff.field_key, r.value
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
  const form = db.prepare('SELECT id, title, description, system_key FROM forms WHERE id = ?').get(assignment.form_id);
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
// The booking questionnaire, question by question, keyed by the website's
// field names: [key, label, type, options, required]. The same questions are
// asked on the website's booking-request pages and on the private link staff
// send from the CRM, and both file their answers here.
const YES_NO = ['Yes', 'No'];
const YES_NO_UNSURE = ['Yes', 'No', 'Not sure yet'];
const BOOKING_QUESTIONS = [
  ['bookingForm', 'Booking form year'],
  ['client1Name', 'Client 1 full name', 'text', null, true],
  ['client2Name', 'Client 2 full name', 'text', null, true],
  ['email', 'Email', 'text', null, true],
  ['package', 'Package', 'select', 'packages', true],
  ['eventDate', 'Wedding / event date', 'date', null, true],
  ['backupDate', 'Second-choice date', 'date'],
  ['checkinDate', 'Check-in date', 'date'],
  ['checkoutDate', 'Check-out date', 'date'],
  ['eventType', 'Event type', 'select', ['Wedding', 'Elopement', 'Vow renewal', 'Other']],
  ['eventTypeOther', 'Event type (if other)'],
  ['guestCount', 'Ceremony & reception guests'],
  ['totalGuestCount', 'Total guests'],
  ['over80', 'More than 80 ceremony/reception guests?', 'select', YES_NO],
  ['over80Count', 'Approximate total if over 80'],
  ['overnightGuests', 'Overnight camping guests'],
  ['tents', 'Tents'],
  ['rvs', 'RVs'],
  ['client1Phone', 'Client 1 phone'],
  ['client2Phone', 'Client 2 phone'],
  ['contactPref', 'Preferred contact method', 'select', ['Phone call', 'Text message', 'Email']],
  ['contactPhone', 'Best phone for texts'],
  ['contactEmail', 'Best email'],
  ['address', 'Mailing address'],
  ['city', 'City'],
  ['province', 'Province'],
  ['postal', 'Postal code'],
  ['contact1Name', 'Day-of contact 1'],
  ['contact1Role', 'Contact 1 role'],
  ['contact1Phone', 'Contact 1 phone'],
  ['contact2Name', 'Day-of contact 2'],
  ['contact2Role', 'Contact 2 role'],
  ['contact2Phone', 'Contact 2 phone'],
  ['activities', 'Special guest activities?', 'select', YES_NO],
  ['activitiesDetail', 'Activities (if yes)', 'textarea'],
  ['drones', 'Drones?', 'select', YES_NO_UNSURE],
  ['structures', 'Temporary structures?', 'select', YES_NO_UNSURE],
  ['structuresDetail', 'Structures (if yes)', 'textarea'],
  ['pets', 'Pets attending?', 'select', YES_NO_UNSURE],
  ['dj', 'DJ or band?', 'select', YES_NO_UNSURE],
  ['caterer', 'Caterer?', 'select', YES_NO_UNSURE],
  ['generator', 'Generator needed?', 'select', YES_NO_UNSURE],
  ['powerOther', 'Other items needing power', 'textarea'],
  ['fireworks', 'Fireworks?', 'select', YES_NO_UNSURE],
  ['fireworksBudget', 'Fireworks budget'],
  ['heardAbout', 'Heard about us'],
  ['vision', 'Their vision', 'textarea'],
  ['photoPermission', 'Photo & story permission', 'select', YES_NO],
  ['anythingElse', 'Anything else', 'textarea'],
];
// Questions a couple never sees on their private link.
const HIDDEN_FROM_COUPLE = new Set(['bookingForm']);
const OLD_BOOKING_TITLE = 'Website booking request';

const SYSTEM_FORMS = {
  'website-enquiry': {
    title: 'Website enquiry (contact page)',
    description: 'Filled in automatically from the "Book a Venue Tour" form on rusticretreatalberta.ca.',
    fields: [
      ['partner1FirstName', 'Partner 1 first name'], ['partner1LastName', 'Partner 1 last name'],
      ['partner2FirstName', 'Partner 2 first name'], ['partner2LastName', 'Partner 2 last name'],
      ['email', 'Email'], ['phone', 'Phone'], ['preferredContact', 'Preferred contact method'],
      ['weddingDate', 'Wedding date'], ['tourDates', 'Tour dates suggested'], ['guestCount', 'Guest count'],
      ['message', 'Message', 'textarea'],
    ],
  },
  // Couples see this title and description on their private link.
  'booking-request': {
    title: 'Booking questionnaire',
    description: 'Tell us about your weekend so we can check your dates and prepare your proposal. Questions marked * are required; answer the rest as best you can.',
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

// "packages" stands for the venue's active packages, read when the question
// is first given its choices.
function optionsFor(options) {
  if (options === 'packages') return db.prepare('SELECT name FROM packages WHERE is_active = 1 ORDER BY id').all().map(r => r.name);
  return options || null;
}

function ensureSystemForm(key, extraFields = []) {
  const def = SYSTEM_FORMS[key];
  let form = db.prepare('SELECT * FROM forms WHERE system_key = ?').get(key);
  if (!form) {
    const id = db.prepare('INSERT INTO forms (title, description, system_key) VALUES (?, ?, ?)').run(def.title, def.description, key).lastInsertRowid;
    form = db.prepare('SELECT * FROM forms WHERE id = ?').get(id);
  } else if (key === 'booking-request' && form.title === OLD_BOOKING_TITLE) {
    // The form couples are now sent: give it the title and description they see.
    db.prepare('UPDATE forms SET title = ?, description = ? WHERE id = ?').run(def.title, def.description, form.id);
    form = db.prepare('SELECT * FROM forms WHERE id = ?').get(form.id);
  }
  const rows = db.prepare('SELECT id, field_key, field_type, options FROM form_fields WHERE form_id = ?').all(form.id);
  const have = new Map(rows.map(r => [r.field_key, r.id]));
  const byKey = new Map(rows.map(r => [r.field_key, r]));
  let order = db.prepare('SELECT COALESCE(MAX(order_index), -1) AS m FROM form_fields WHERE form_id = ?').get(form.id).m;
  for (const [fieldKey, label, type, options, required] of [...def.fields, ...extraFields]) {
    const row = byKey.get(fieldKey);
    if (row) {
      // A question first filed as plain text (by an older version) gets its
      // proper type and choices; one staff already changed is left alone.
      if (type && type !== 'text' && row.field_type === 'text' && !row.options) {
        const opts = optionsFor(options);
        db.prepare('UPDATE form_fields SET field_type = ?, options = ?, required = ? WHERE id = ?')
          .run(type, opts ? JSON.stringify(opts) : null, required ? 1 : 0, row.id);
        // Dates the website sent day first (14/08/2027) become 2027-08-14, so a
        // date box can show them.
        if (type === 'date') {
          for (const r of db.prepare('SELECT id, value FROM form_responses WHERE field_id = ?').all(row.id)) {
            const iso = isoDay(r.value);
            if (iso && iso !== r.value) db.prepare('UPDATE form_responses SET value = ? WHERE id = ?').run(iso, r.id);
          }
        }
      } else if (required && type === 'text' && row.field_type === 'text') {
        db.prepare('UPDATE form_fields SET required = 1 WHERE id = ? AND required = 0').run(row.id);
      }
      continue;
    }
    if (have.has(fieldKey)) continue;
    const opts = optionsFor(options);
    const id = db.prepare('INSERT INTO form_fields (form_id, label, field_type, options, required, field_key, order_index) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(form.id, label, type || (/vision|anything|message|detail/i.test(fieldKey) ? 'textarea' : 'text'),
        opts ? JSON.stringify(opts) : null, required ? 1 : 0, fieldKey, ++order).lastInsertRowid;
    have.set(fieldKey, id);
  }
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
    client1Phone: couple.phone, client2Phone: couple.partner2_phone,
    package: pkgOptions.includes(couple.venue_package) ? couple.venue_package : null,
    eventDate: couple.wedding_date, checkinDate: couple.checkin_date, checkoutDate: couple.checkout_date,
    guestCount: couple.guest_count, heardAbout: couple.referral_source,
  };
  const insert = db.prepare('INSERT INTO form_responses (assignment_id, field_id, value) VALUES (?, ?, ?)');
  for (const [k, v] of Object.entries(known)) if (v != null && v !== '' && fieldIds.has(k)) insert.run(id, fieldIds.get(k), String(v));
  return { assignment: db.prepare('SELECT * FROM form_assignments WHERE id = ?').get(id), created: true };
}

// File one website submission as a completed assignment for the couple. Every
// submission is its own assignment, so repeat enquiries keep their history.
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
