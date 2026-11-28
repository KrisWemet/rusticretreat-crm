// From the booking questionnaire to the venue agreement.
//
// The couple's latest questionnaire answers (sent from the CRM, or from the
// website's booking page) are mapped onto the agreement's own fields and
// choices. The questionnaire words its choices differently from the
// agreement ("Day-Of Coordination" vs "Yes, we are interested in Day-of
// Coordination"), so each is translated here; an answer with no match is
// left for the couple to choose when they sign.
const db = require('../db');
const { answersByKey } = require('./forms');

const EVENT_TYPE = { 'wedding weekend': 'Wedding', wedding: 'Wedding', elopement: 'Elopement', 'vow renewal': 'Vow Renewal',
  'other (describe below)': 'Other Celebration', other: 'Other Celebration' };
const FIREWORKS = { 'yes, i’m interested': 'yes', "yes, i'm interested": 'yes', yes: 'yes', 'no, not interested': 'no', no: 'no',
  'maybe, let’s discuss later!': 'undecided', "maybe, let's discuss later!": 'undecided', maybe: 'undecided', 'not sure yet': 'undecided' };
const PLANNING = { 'full wedding planning': 'full', 'day-of coordination': 'day_of', 'not sure yet': 'undecided',
  'not interested at this time': 'none' };
const CONTACT = { 'text message': 'text', text: 'text', email: 'email' };
const pick = (map, v) => map[String(v || '').trim().toLowerCase()] || null;

// The latest questionnaire a couple filled in (one with answers), as
// { fieldKey: value }, or {} when there is none.
function latestAnswers(coupleId) {
  const a = db.prepare(`SELECT fa.id FROM form_assignments fa JOIN forms f ON f.id = fa.form_id
    WHERE fa.couple_id = ? AND f.system_key = 'booking-request' AND fa.status = 'completed'
    ORDER BY COALESCE(fa.submitted_at, fa.created_at) DESC, fa.id DESC LIMIT 1`).get(coupleId);
  return a ? answersByKey(a.id) : {};
}

function questionnaireSeed(couple) {
  const a = latestAnswers(couple.id);
  const contact = pick(CONTACT, a.contactPref);
  return {
    // Fields the venue fills in on the agreement.
    venue: {
      client2_phone: couple.partner2_phone || a.client2Phone,
      client2_email: couple.partner2_email || a.client2Email,
      mailing_address: a.address,
      city: a.city,
      province: a.province,
      postal_code: a.postal,
      event_type: pick(EVENT_TYPE, a.eventType),
    },
    // Fields the couple fills in when they sign.
    client: {
      onsite1_name: a.contact1Name, onsite1_relationship: a.contact1Role, onsite1_phone: a.contact1Phone,
      onsite2_name: a.contact2Name, onsite2_relationship: a.contact2Role, onsite2_phone: a.contact2Phone,
      fireworks_interest: pick(FIREWORKS, a.fireworks),
      planning_support: pick(PLANNING, a.planningSupport),
      preferred_contact_method: contact,
      preferred_contact_details: contact === 'text' ? (a.client1Phone || couple.phone) : contact === 'email' ? (a.email || couple.email) : null,
    },
  };
}

module.exports = { questionnaireSeed, latestAnswers };
