const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// Hosted containers replace the app directory on every deploy, so in production
// this must point at a mounted volume (e.g. DB_PATH=/data/rusticretreat.db) or
// every record is destroyed on each push. The fallback keeps local dev identical.
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'rusticretreat.db');

// The warning above was advice, and advice does not survive a deploy at 11pm.
// A DB_PATH left inside the app directory in production is silent, total data
// loss on the next push — the bookings, invoices and signed contracts this CRM
// exists to keep are simply gone, and nothing surfaces until someone looks.
// Refuse to boot instead: a failed deploy is recoverable, an erased ledger is not.
if (process.env.NODE_ENV === 'production') {
  const resolved = path.resolve(DB_PATH);
  const appDir = path.resolve(__dirname, '..');
  if (resolved === appDir || resolved.startsWith(appDir + path.sep)) {
    throw new Error(
      `DB_PATH (${resolved}) is inside the application directory, which hosted ` +
      'platforms replace on every deploy — all CRM data would be destroyed on the ' +
      'next push. Attach a persistent volume and set DB_PATH to a path on it ' +
      '(e.g. mount /data, then DB_PATH=/data/rusticretreat.db).'
    );
  }

  // Pointing DB_PATH somewhere like /data satisfies the check above whether or
  // not a volume is actually mounted there — the app would boot happily and
  // write to ordinary container disk that vanishes on the next deploy. That is
  // the same silent data loss, just harder to spot. Railway names the real
  // mount point, so on Railway we can insist the database lives inside it.
  const mount = process.env.RAILWAY_VOLUME_MOUNT_PATH;
  if (process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_SERVICE_ID) {
    if (!mount) {
      throw new Error(
        'Running on Railway with no volume attached, so nothing written here ' +
        'survives a deploy. Add a volume to this service (Settings → Volumes, ' +
        'mount path /data) and set DB_PATH to a file on it, e.g. ' +
        '/data/rusticretreat.db.'
      );
    }
    const mountDir = path.resolve(mount);
    if (resolved !== mountDir && !resolved.startsWith(mountDir + path.sep)) {
      throw new Error(
        `DB_PATH (${resolved}) is not on the attached Railway volume ` +
        `(mounted at ${mountDir}), so the database would be written to ` +
        'container disk and lost on the next deploy. Set DB_PATH to a file ' +
        `inside ${mountDir}, e.g. ${path.join(mountDir, 'rusticretreat.db')}.`
      );
    }
  }
}

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);

// Enable WAL mode for better performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Create all tables
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'staff' CHECK(role IN ('admin', 'staff')),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS couples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    partner1_name TEXT NOT NULL,
    partner2_name TEXT NOT NULL,
    -- Partner 1's address, and the couple's portal login. Kept UNIQUE because
    -- auth.js looks a couple up by it.
    email TEXT UNIQUE NOT NULL,
    -- Partner 2's own address, used for their signing link and their copy of
    -- contract emails. Nullable on purpose: plenty of couples share one inbox,
    -- and requiring a second address would block booking them at all. When it
    -- is blank both signing links go to partner 1 to pass on.
    partner2_email TEXT,
    phone TEXT,
    password_hash TEXT,
    wedding_date DATE,
    venue_package TEXT,
    status TEXT NOT NULL DEFAULT 'lead' CHECK(status IN ('lead', 'inquiry', 'booked', 'completed', 'cancelled')),
    notes TEXT,
    -- The couple's WHOLE wedding budget, not what they pay this venue. The
    -- portal shows their budget_items spend against it, and those items cover
    -- flowers, catering, photography and so on — so setting this to the venue
    -- package price makes every couple read as massively over budget.
    budget_total REAL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    event_date DATE NOT NULL,
    start_time TEXT,
    end_time TEXT,
    package_name TEXT,
    guest_count INTEGER,
    ceremony_location TEXT,
    reception_location TEXT,
    catering_type TEXT,
    special_requests TEXT,
    payment_status TEXT DEFAULT 'pending' CHECK(payment_status IN ('pending', 'partial', 'paid', 'overdue')),
    deposit_paid REAL DEFAULT 0,
    total_price REAL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    sender_type TEXT NOT NULL CHECK(sender_type IN ('staff', 'couple')),
    sender_name TEXT NOT NULL,
    content TEXT NOT NULL,
    read_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS checklist_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT,
    due_date DATE,
    completed INTEGER DEFAULT 0,
    completed_at DATETIME,
    category TEXT DEFAULT 'General',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS guests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    rsvp_status TEXT DEFAULT 'pending' CHECK(rsvp_status IN ('pending', 'accepted', 'declined')),
    meal_preference TEXT,
    plus_one INTEGER DEFAULT 0,
    dietary_restrictions TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS budget_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    description TEXT NOT NULL,
    estimated_cost REAL DEFAULT 0,
    actual_cost REAL DEFAULT 0,
    paid INTEGER DEFAULT 0,
    vendor_name TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS vendors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    vendor_type TEXT NOT NULL,
    business_name TEXT NOT NULL,
    contact_name TEXT,
    phone TEXT,
    email TEXT,
    website TEXT,
    notes TEXT,
    booked INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS timeline_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    time TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    location TEXT,
    duration_minutes INTEGER DEFAULT 30,
    order_index INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    file_name TEXT NOT NULL,
    file_type TEXT,
    uploaded_by TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    assigned_to TEXT,
    couple_id INTEGER REFERENCES couples(id) ON DELETE SET NULL,
    due_date DATE,
    priority TEXT DEFAULT 'medium' CHECK(priority IN ('low', 'medium', 'high')),
    completed INTEGER DEFAULT 0,
    completed_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS contracts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'sent', 'signed', 'declined')),
    signing_token TEXT UNIQUE,
    sent_at DATETIME,
    signed_at DATETIME,
    signer_name TEXT,
    signer_email TEXT,
    signature_data TEXT,
    signer_ip TEXT,
    -- Signing-ceremony audit trail. Alberta's Electronic Transactions Act does
    -- not prescribe a format, but if a signature is ever disputed the useful
    -- evidence is what the signer was shown, that they affirmatively accepted
    -- it, and from where — not just that a row says 'signed'.
    signer_user_agent TEXT,
    consent_text TEXT,
    viewed_at DATETIME,
    signing_expires_at DATETIME,
    portal_credentials_sent INTEGER DEFAULT 0,
    wedding_date DATE,
    start_time TEXT,
    end_time TEXT,
    guest_count INTEGER,
    ceremony_location TEXT,
    reception_location TEXT,
    package_name TEXT,
    total_price REAL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    booking_id INTEGER REFERENCES bookings(id) ON DELETE SET NULL,
    description TEXT NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    due_date DATE,
    paid INTEGER DEFAULT 0,
    paid_at DATETIME,
    payment_method TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS blocked_dates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date DATE NOT NULL UNIQUE,
    reason TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// ── Contract signers ─────────────────────────────────────────────────────────
// A venue agreement is signed by three people in a fixed order: the venue
// commits first, then each partner. One row per signer, each with its own token,
// so only the person whose turn it is holds a working link — the next link does
// not exist until the previous signature lands.
//
// The contracts table keeps its original single-signer columns. They are the
// historical record for contracts signed before this existed, and the print view
// still falls back to them, so old agreements keep rendering correctly.
db.exec(`
  CREATE TABLE IF NOT EXISTS contract_signers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
    -- 1 = venue, 2 = partner 1, 3 = partner 2. Signing follows this order.
    sign_order INTEGER NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('venue', 'partner1', 'partner2')),
    name TEXT NOT NULL,
    email TEXT,
    signing_token TEXT UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'sent', 'signed')),
    sent_at DATETIME,
    viewed_at DATETIME,
    signed_at DATETIME,
    signature_data TEXT,
    signer_ip TEXT,
    signer_user_agent TEXT,
    consent_text TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (contract_id, sign_order)
  );
  CREATE INDEX IF NOT EXISTS idx_contract_signers_contract ON contract_signers(contract_id);
`);

// Migrate existing contracts table with new event-detail columns
for (const col of [
  'ALTER TABLE contracts ADD COLUMN wedding_date DATE',
  'ALTER TABLE contracts ADD COLUMN start_time TEXT',
  'ALTER TABLE contracts ADD COLUMN end_time TEXT',
  'ALTER TABLE contracts ADD COLUMN guest_count INTEGER',
  'ALTER TABLE contracts ADD COLUMN ceremony_location TEXT',
  'ALTER TABLE contracts ADD COLUMN reception_location TEXT',
  'ALTER TABLE contracts ADD COLUMN package_name TEXT',
  'ALTER TABLE contracts ADD COLUMN total_price REAL',
  // E-signature audit trail + link expiry
  'ALTER TABLE contracts ADD COLUMN signer_user_agent TEXT',
  'ALTER TABLE contracts ADD COLUMN consent_text TEXT',
  'ALTER TABLE contracts ADD COLUMN viewed_at DATETIME',
  'ALTER TABLE contracts ADD COLUMN signing_expires_at DATETIME',
  // Set the moment the venue signs. From then on the terms are fixed and the
  // contract cannot be edited — that is the whole point of signing first.
  'ALTER TABLE contracts ADD COLUMN locked_at DATETIME',
  'ALTER TABLE couples ADD COLUMN partner2_email TEXT',
  // Template-backed contracts. A NULL template_key means the old free-text
  // kind, which still renders from contracts.content — both forms coexist and
  // every already-executed agreement keeps rendering exactly as it did.
  'ALTER TABLE contracts ADD COLUMN template_key TEXT',
  'ALTER TABLE contracts ADD COLUMN template_version INTEGER',
  // Set when Client 1 submits. From then on the client-fill fields are fixed,
  // the same way locked_at fixes the terms when the venue signs.
  'ALTER TABLE contracts ADD COLUMN client_fields_locked_at DATETIME',
  // SMS. A couple is two people with two phones, and either of them will text
  // the venue — so a second number is stored for the same reason partner2_email
  // exists: an inbound message from the partner whose number we did not hold
  // would otherwise match no couple and arrive detached from their record.
  'ALTER TABLE couples ADD COLUMN partner2_phone TEXT',
  // Set when a number replies STOP. Carriers require honouring that, and it is
  // per-couple rather than global so one opt-out cannot silence everyone.
  'ALTER TABLE couples ADD COLUMN sms_opted_out_at DATETIME',
  // Which way a message travelled. Existing rows are portal messages, which is
  // what the default backfills them to; sender_type still says who wrote it.
  "ALTER TABLE messages ADD COLUMN channel TEXT DEFAULT 'portal'",
  // The provider's own id for the message, kept so a delivery receipt arriving
  // later can be matched back to the row it belongs to.
  'ALTER TABLE messages ADD COLUMN provider_sid TEXT',
  'ALTER TABLE messages ADD COLUMN delivery_status TEXT',
  // The E.164 number this came from or went to. Stored per message rather than
  // read from the couple, so the record still shows the number actually used
  // after someone changes their phone.
  'ALTER TABLE messages ADD COLUMN from_number TEXT',
]) { try { db.exec(col); } catch (_) {} }

// ── Contracts signed outside the CRM, and files attached to any contract ──────
// source is 'external' for a contract recorded after the fact (paper, another
// e-sign service); NULL means it was created and signed here. Files live in the
// database rather than on disk so they are on the Railway volume and in every
// backup, and they are only ever served to signed-in staff.
try { db.exec('ALTER TABLE contracts ADD COLUMN source TEXT'); } catch (_) {}
db.exec(`
  CREATE TABLE IF NOT EXISTS contract_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    data BLOB NOT NULL,
    uploaded_by TEXT,
    uploaded_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_contract_files_contract ON contract_files(contract_id);
`);

// ── Template-backed contract data ────────────────────────────────────────────
// Answers live one row per field rather than as a JSON blob on the contract, so
// a value can be traced to who typed it and when. The venue's answers and the
// couple's answers land in the same table and are told apart by filled_by —
// which is what makes "the venue filled this in before sending" provable rather
// than merely asserted.
db.exec(`
  CREATE TABLE IF NOT EXISTS contract_field_values (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
    field_key TEXT NOT NULL,
    value TEXT,
    -- 'venue' or 'client'. Mirrors the template's fill attribute; stored rather
    -- than looked up so the record still reads correctly if a later template
    -- version moves a field from one side to the other.
    filled_by TEXT NOT NULL CHECK(filled_by IN ('venue', 'client')),
    filled_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (contract_id, field_key)
  );
  CREATE INDEX IF NOT EXISTS idx_contract_field_values_contract
    ON contract_field_values(contract_id);

  -- One row per (signer, initials block). The contract has twelve blocks and
  -- two clients, so a fully executed agreement carries twenty-four rows. Each
  -- keeps its own timestamp, IP and user agent: the whole point of separate
  -- initials is that each clause was separately acknowledged by each person, so
  -- a single blanket timestamp would defeat the exercise.
  CREATE TABLE IF NOT EXISTS contract_initials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
    signer_id INTEGER NOT NULL REFERENCES contract_signers(id) ON DELETE CASCADE,
    block_key TEXT NOT NULL,
    -- The typed or drawn initials as they appeared to the signer.
    initials_text TEXT,
    initialled_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    signer_ip TEXT,
    signer_user_agent TEXT,
    UNIQUE (contract_id, signer_id, block_key)
  );
  CREATE INDEX IF NOT EXISTS idx_contract_initials_contract
    ON contract_initials(contract_id);
`);

// Backfill signer rows for contracts signed before multi-party signing existed.
// Without this an already-executed agreement would show an empty signer list and
// read as unsigned in the new UI, which is exactly the wrong thing to say about
// a contract someone is relying on. Runs once — the insert is skipped for any
// contract that already has signers.
//
// Called after seedDatabase() rather than here: on a brand-new database the seed
// inserts its signed contracts after this point in the file, so running inline
// would leave them without signer rows until the second boot.
function backfillContractSigners() {
try {
  const legacy = db.prepare(`
    SELECT c.id, c.signer_name, c.signer_email, c.signature_data, c.signed_at,
           c.signer_ip, c.signer_user_agent, c.consent_text, c.viewed_at,
           c.signing_token, co.partner1_name
    FROM contracts c JOIN couples co ON co.id = c.couple_id
    WHERE c.status = 'signed'
      AND NOT EXISTS (SELECT 1 FROM contract_signers s WHERE s.contract_id = c.id)
  `).all();

  const insertLegacy = db.prepare(`
    INSERT INTO contract_signers
      (contract_id, sign_order, role, name, email, signing_token, status,
       signed_at, signature_data, signer_ip, signer_user_agent, consent_text, viewed_at)
    VALUES (?, 2, 'partner1', ?, ?, ?, 'signed', ?, ?, ?, ?, ?, ?)
  `);
  for (const c of legacy) {
    insertLegacy.run(
      c.id, c.signer_name || c.partner1_name, c.signer_email, c.signing_token,
      c.signed_at, c.signature_data, c.signer_ip, c.signer_user_agent,
      c.consent_text, c.viewed_at,
    );
  }
  if (legacy.length) {
    console.log(`[migrate] Created signer records for ${legacy.length} previously signed contract(s).`);
  }
} catch (err) {
  console.warn('[migrate] Could not backfill contract signers:', err.message);
}
}

// Packages table
db.exec(`
  CREATE TABLE IF NOT EXISTS packages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    price REAL NOT NULL DEFAULT 0,
    max_guests INTEGER,
    includes TEXT,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// New column migrations
for (const col of [
  'ALTER TABLE couples ADD COLUMN referral_source TEXT',
  'ALTER TABLE invoices ADD COLUMN reminder_14d_sent INTEGER DEFAULT 0',
  'ALTER TABLE invoices ADD COLUMN reminder_7d_sent INTEGER DEFAULT 0',
  'ALTER TABLE invoices ADD COLUMN reminder_1d_sent INTEGER DEFAULT 0',
  'ALTER TABLE bookings ADD COLUMN add_ons TEXT',
  // Multi-day bookings: checkout / last day of the stay (event_date is check-in)
  'ALTER TABLE bookings ADD COLUMN end_date DATE',
  // Cold-lead nurture: track which automated follow-ups have gone out
  'ALTER TABLE couples ADD COLUMN nurture_3d_sent INTEGER DEFAULT 0',
  'ALTER TABLE couples ADD COLUMN nurture_7d_sent INTEGER DEFAULT 0',
  // Price by wedding year, JSON {"2028": 7500}; see services/packagePricing.js
  'ALTER TABLE packages ADD COLUMN season_prices TEXT',
  // When staff last marked an inquiry as personally followed up
  'ALTER TABLE couples ADD COLUMN contacted_at DATETIME',
  // The e-Transfer reference, cheque number or similar for a recorded payment
  'ALTER TABLE invoices ADD COLUMN payment_reference TEXT',
  // Archived couples are hidden from lists but keep all their records
  'ALTER TABLE couples ADD COLUMN archived_at DATETIME',
]) { try { db.exec(col); } catch (_) {} }

// Site tours — requested from the public inquiry form, scheduled by staff
db.exec(`
  CREATE TABLE IF NOT EXISTS tours (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER REFERENCES couples(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    preferred_date DATE,
    scheduled_at DATETIME,
    status TEXT NOT NULL DEFAULT 'requested' CHECK(status IN ('requested', 'scheduled', 'completed', 'cancelled')),
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// ── Add-on catalog: à-la-carte items staff can add to proposals ───────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS addons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    price REAL NOT NULL DEFAULT 0,
    unit TEXT NOT NULL DEFAULT 'flat' CHECK(unit IN ('flat', 'per_guest', 'per_night')),
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// ── Proposals (BEO): itemized quote a couple can accept online ────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS proposals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    package_name TEXT,
    event_date DATE,
    end_date DATE,
    guest_count INTEGER,
    subtotal REAL NOT NULL DEFAULT 0,
    tax_rate REAL NOT NULL DEFAULT 5,
    tax REAL NOT NULL DEFAULT 0,
    total REAL NOT NULL DEFAULT 0,
    deposit_pct REAL NOT NULL DEFAULT 25,
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'sent', 'accepted', 'declined', 'expired')),
    valid_until DATE,
    notes TEXT,
    public_token TEXT UNIQUE,
    sent_at DATETIME,
    accepted_at DATETIME,
    accepted_name TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS proposal_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    proposal_id INTEGER NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    description TEXT,
    quantity REAL NOT NULL DEFAULT 1,
    unit_price REAL NOT NULL DEFAULT 0,
    amount REAL NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT 'addon' CHECK(kind IN ('package', 'addon', 'custom', 'discount')),
    order_index INTEGER DEFAULT 0
  );
`);

// ── Custom forms / questionnaires ─────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS forms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS form_fields (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    form_id INTEGER NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    field_type TEXT NOT NULL DEFAULT 'text' CHECK(field_type IN ('text', 'textarea', 'number', 'date', 'select', 'checkbox')),
    options TEXT,
    required INTEGER DEFAULT 0,
    order_index INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS form_assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    form_id INTEGER NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'completed')),
    submitted_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS form_responses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    assignment_id INTEGER NOT NULL REFERENCES form_assignments(id) ON DELETE CASCADE,
    field_id INTEGER NOT NULL REFERENCES form_fields(id) ON DELETE CASCADE,
    value TEXT
  );
`);

// ── Forms: staff entry, private links, and website submissions ────────────────
// An assignment can now be filled in by staff, by the couple through a private
// link (access_token, like a contract signing link), or by the website. forms.
// system_key marks the forms the website fills; form_fields.field_key ties a
// question to the website's field name so its answers land in the right place.
for (const col of [
  'ALTER TABLE form_assignments ADD COLUMN access_token TEXT',
  'ALTER TABLE form_assignments ADD COLUMN token_expires_at DATETIME',
  'ALTER TABLE form_assignments ADD COLUMN link_sent_at DATETIME',
  'ALTER TABLE form_assignments ADD COLUMN filled_by TEXT',
  'ALTER TABLE form_assignments ADD COLUMN updated_by TEXT',
  'ALTER TABLE form_assignments ADD COLUMN updated_at DATETIME',
  'ALTER TABLE forms ADD COLUMN system_key TEXT',
  'ALTER TABLE form_fields ADD COLUMN field_key TEXT',
  // A heading, intro and help line shown with a question (the booking
  // questionnaire's sections), and the form's closing words and version.
  'ALTER TABLE form_fields ADD COLUMN section_title TEXT',
  'ALTER TABLE form_fields ADD COLUMN section_intro TEXT',
  'ALTER TABLE form_fields ADD COLUMN help_text TEXT',
  'ALTER TABLE forms ADD COLUMN closing_text TEXT',
  'ALTER TABLE forms ADD COLUMN system_version INTEGER DEFAULT 0',
]) { try { db.exec(col); } catch (_) {} }
db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_form_assignments_token ON form_assignments(access_token) WHERE access_token IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_forms_system_key ON forms(system_key) WHERE system_key IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_form_assignments_couple ON form_assignments(couple_id);
`);

// Pipeline stage for the visual sales board + Stripe payment columns on invoices
for (const col of [
  "ALTER TABLE couples ADD COLUMN pipeline_stage TEXT DEFAULT 'inquiry'",
  'ALTER TABLE couples ADD COLUMN stage_order INTEGER DEFAULT 0',
  'ALTER TABLE invoices ADD COLUMN stripe_session_id TEXT',
]) { try { db.exec(col); } catch (_) {} }

// Backfill sample referral sources for demo data
try {
  db.prepare(`UPDATE couples SET referral_source = 'Friend Referral' WHERE id = 1 AND referral_source IS NULL`).run();
  db.prepare(`UPDATE couples SET referral_source = 'Wedding Wire' WHERE id = 2 AND referral_source IS NULL`).run();
  db.prepare(`UPDATE couples SET referral_source = 'Google Search' WHERE id = 3 AND referral_source IS NULL`).run();
  db.prepare(`UPDATE couples SET referral_source = 'Instagram' WHERE id = 4 AND referral_source IS NULL`).run();
} catch (_) {}


// Seed the add-on catalog (real Rustic Retreat à-la-carte items)
try {
  const addonCount = db.prepare('SELECT COUNT(*) AS c FROM addons').get();
  if (addonCount.c === 0) {
    [
      ['Extra Night', 'Add an additional night of exclusive property access before or after your package.', 750, 'per_night'],
      ['Pet Cabin Stay', 'Bring your dog and have them stay in the cabin. One-time cleaning fee.', 50, 'flat'],
      ['Fireworks Display', 'Venue-coordinated fireworks display (must be booked through Rustic Retreat).', 250, 'flat'],
      ['Generator Rental', 'Diesel generator rental for caterers or extra power needs (off-grid property).', 200, 'flat'],
      ['Extra Guest (over 80)', 'Per-guest fee for each guest from 81 to 100 (80 are included; 100 is the most the reception holds).', 25, 'per_guest'],
      ['Rehearsal Dinner Setup', 'Tables, lighting, and firewood set up for a Friday rehearsal dinner.', 350, 'flat'],
      ['Day-of Coordination', 'On-site Rustic Retreat coordinator for your ceremony day.', 600, 'flat'],
      ['Late Checkout', 'Extend your final-day checkout to noon the following day.', 150, 'flat'],
    ].forEach(([name, description, price, unit]) =>
      db.prepare('INSERT INTO addons (name, description, price, unit) VALUES (?, ?, ?, ?)').run(name, description, price, unit));
  }
} catch (_) {}

// Seed a default intake questionnaire
try {
  const formCount = db.prepare('SELECT COUNT(*) AS c FROM forms').get();
  if (formCount.c === 0) {
    const formId = db.prepare('INSERT INTO forms (title, description) VALUES (?, ?)').run(
      'Event Details Questionnaire',
      'Help us prepare for your weekend. Please complete this at least 30 days before your event.'
    ).lastInsertRowid;
    const insertField = db.prepare('INSERT INTO form_fields (form_id, label, field_type, options, required, order_index) VALUES (?, ?, ?, ?, ?, ?)');
    [
      ['Final guest count', 'number', null, 1, 1],
      ['Number of overnight campers (tents)', 'number', null, 0, 2],
      ['Number of RVs', 'number', null, 0, 3],
      ['Ceremony location preference', 'select', JSON.stringify(['Forest Clearing', 'Poplar Grove', 'Meadow', 'Undecided']), 1, 4],
      ['AGLC Special Event Licence status', 'select', JSON.stringify(['Not started', 'Application submitted', 'Approved']), 1, 5],
      ['Caterer name & contact', 'text', null, 0, 6],
      ['Will you need a generator rental?', 'checkbox', null, 0, 7],
      ['Anything else we should know?', 'textarea', null, 0, 8],
    ].forEach(([label, type, options, required, order]) => insertField.run(formId, label, type, options, required, order));
  }
} catch (_) {}

// Replace generic packages with real Rustic Retreat packages
try {
  const needsReset = db.prepare("SELECT id FROM packages WHERE name IN ('Grand Estate', 'Intimate Garden', 'Elopement Package')").get();
  if (needsReset) {
    db.prepare('DELETE FROM packages').run();
    [
      ['2-Day Weekday Escape', 'A focused weekday elopement with complete exclusive property access. Perfect for intimate celebrations with your closest people.', 5000, 80, '65 acres exclusive use, Ceremony forest spaces, Clear-Top Gazebo, Newlywed cabin, Camping for guests, Sound system & wireless mics, Décor collection, Lawn games & activities, Firewood & propane BBQ'],
      ['3-Day Weekend', 'Our most popular package — Friday to Sunday. 60 hours together instead of 6. The complete Rustic Retreat experience.', 6500, 80, '65 acres exclusive use, Ceremony forest spaces, Clear-Top Gazebo, Newlywed cabin, Camping for guests, Sound system & wireless mics, Décor collection, Rehearsal dinner evening, Lawn games & activities, Firewood & propane BBQ'],
      ['5-Day Experience', 'Wednesday/Thursday through Sunday/Monday. The full immersive experience — guests arrive gradually, activities unfold naturally, no one is rushed.', 7500, 80, '65 acres exclusive use, Ceremony forest spaces, Clear-Top Gazebo, Newlywed cabin, Camping for guests, Sound system & wireless mics, Décor collection, Multiple evenings of campfire gatherings, Lawn games & activities, Firewood & propane BBQ'],
    ].forEach(p => db.prepare(`INSERT INTO packages (name, description, price, max_guests, includes) VALUES (?, ?, ?, ?, ?)`).run(...p));
  }
} catch (_) {}

// Seed data function
function seedDatabase() {
  const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get();
  if (userCount.count > 0) return;

  console.log('Seeding database...');

  // Staff users
  db.prepare(`INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)`)
    .run('Kris Wemet', 'admin@rusticretreat.com', bcrypt.hashSync('admin123', 10), 'admin');
  db.prepare(`INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)`)
    .run('Sarah Mitchell', 'sarah@rusticretreat.com', bcrypt.hashSync('staff123', 10), 'staff');

  const coupleHash = bcrypt.hashSync('couple123', 10);

  // Couple 1: Sarah & Jake — Booked, 3-Day Weekend, September 2026
  const couple1 = db.prepare(`
    INSERT INTO couples (partner1_name, partner2_name, email, phone, password_hash, wedding_date, venue_package, status, notes, budget_total, referral_source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('Sarah Larsson', 'Jake Novak', 'sarah.jake@example.com', '(780) 555-1234', coupleHash,
    '2026-09-19', '3-Day Weekend', 'booked',
    'Forest ceremony preferred. Dog (Maple) attending — $50 pet fee paid. AGLC licence in progress. Vegetarian options needed for ~10 guests.', 24000, 'Friend Referral');

  // Couple 2: Megan & Ryan — Booked, 5-Day Experience, August 2026
  const couple2 = db.prepare(`
    INSERT INTO couples (partner1_name, partner2_name, email, phone, password_hash, wedding_date, venue_package, status, notes, budget_total, referral_source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('Megan Sinclair', "Ryan O'Brien", 'megan.ryan@example.com', '(780) 555-2345', coupleHash,
    '2026-08-07', '5-Day Experience', 'booked',
    "Extended family gathering vibe. 12 tent campers, 6 RVs confirmed. Caterer: Okonkwo Catering (Edmonton). Generator rental needed. AGLC licence obtained.", 28000, 'Wedding Wire');

  // Couple 3: Kayla & Jordan — Inquiry, 3-Day Weekend Summer 2027
  const couple3 = db.prepare(`
    INSERT INTO couples (partner1_name, partner2_name, email, phone, password_hash, wedding_date, venue_package, status, notes, budget_total, referral_source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('Kayla Park', 'Jordan Walsh', 'kayla.jordan@example.com', '(780) 555-3456', coupleHash,
    '2027-07-09', '3-Day Weekend', 'inquiry',
    'Toured property June 10 — loved the Poplar Grove area. Comparing with one other venue. Following up mid-July.', 22000, 'Google Search');

  // Couple 4: Amanda & Cole — Lead, no portal account yet
  const couple4 = db.prepare(`
    INSERT INTO couples (partner1_name, partner2_name, email, phone, wedding_date, status, notes, budget_total, referral_source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('Amanda Tremblay', 'Cole Girard', 'amanda.cole@example.com', '(825) 555-4567',
    null, 'lead', 'Submitted website inquiry. Planning June 2027 wedding. About 55 guests. Asked about fireworks.', 0, 'Instagram');

  // Seed pipeline stages for the sales board
  const setStage = db.prepare('UPDATE couples SET pipeline_stage = ? WHERE id = ?');
  setStage.run('booked', couple1.lastInsertRowid);    // Sarah & Jake — booked
  setStage.run('booked', couple2.lastInsertRowid);    // Megan & Ryan — booked
  setStage.run('proposal', couple3.lastInsertRowid);  // Kayla & Jordan — proposal sent
  setStage.run('inquiry', couple4.lastInsertRowid);   // Amanda & Cole — new lead

  // Bookings (event_date = check-in / first day, end_date = checkout / last day)
  db.prepare(`
    INSERT INTO bookings (couple_id, event_date, end_date, start_time, end_time, package_name, guest_count,
      ceremony_location, reception_location, catering_type, special_requests, payment_status, deposit_paid, total_price, add_ons)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(couple1.lastInsertRowid, '2026-09-19', '2026-09-21', 'Fri 8:00 AM', 'Sun 8:00 PM', '3-Day Weekend', 62,
    'Forest Clearing', 'Clear-Top Gazebo',
    'Self-arranged: BBQ potluck Friday, food truck Saturday (The Wandering Fork YEG)',
    'Dog Maple attending ceremony. AGLC licence application submitted. 8 tent campers, 2 RVs.',
    'partial', 1625, 6500, 'Fireworks – $250, Pet cabin stay – $50');

  db.prepare(`
    INSERT INTO bookings (couple_id, event_date, end_date, start_time, end_time, package_name, guest_count,
      ceremony_location, reception_location, catering_type, special_requests, payment_status, deposit_paid, total_price, add_ons)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(couple2.lastInsertRowid, '2026-08-07', '2026-08-11', 'Fri 8:00 AM', 'Mon 8:00 PM', '5-Day Experience', 45,
    'Poplar Grove', 'Clear-Top Gazebo',
    'Okonkwo Catering Edmonton (self-contained unit, no venue kitchen needed)',
    '12 tent campers, 6 RVs. Generator rental needed for caterer. AGLC licence obtained June 2026.',
    'partial', 1875, 7500, 'Generator rental');

  // Messages
  const insertMsg = db.prepare(`INSERT INTO messages (couple_id, sender_type, sender_name, content) VALUES (?, ?, ?, ?)`);
  [
    [couple1.lastInsertRowid, 'staff', 'Kris Wemet', "Hi Sarah & Jake! Welcome to the Rustic Retreat family 🎉 We're so thrilled you chose us for your 3-Day Weekend in September. Please reach out any time with questions — we're here for you!"],
    [couple1.lastInsertRowid, 'couple', 'Sarah Larsson', "Thank you so much! We're so excited. Quick question — is there flexibility on when our vendors can arrive Friday to start setting up?"],
    [couple1.lastInsertRowid, 'staff', 'Kris Wemet', "Absolutely! Vendors can access the property from 8am on Friday (your check-in day). Just have them reach out so we can coordinate arrival times."],
    [couple2.lastInsertRowid, 'staff', 'Sarah Mitchell', "Hi Megan & Ryan! Congratulations on signing your 5-Day Experience contract — this is going to be such an amazing week at the property!"],
    [couple2.lastInsertRowid, 'couple', 'Megan Sinclair', "We're absolutely counting the days! Our caterer (Okonkwo Catering) would love to do a quick site visit before August 7 to plan their setup. Is that possible?"],
  ].forEach(m => insertMsg.run(...m));

  // Checklist for couple 1 (Sarah & Jake)
  const insertChecklist = db.prepare(`INSERT INTO checklist_items (couple_id, title, description, due_date, completed, category) VALUES (?, ?, ?, ?, ?, ?)`);
  [
    [couple1.lastInsertRowid, 'Obtain AGLC Special Event Licence', 'Required by Alberta law to serve alcohol. Apply at least 4 weeks before event at AGLC.ca.', '2026-08-22', 0, 'Legal'],
    [couple1.lastInsertRowid, 'Confirm food & catering plan', 'No kitchen on-site. Finalize food truck booking (Sat) and BBQ potluck plan (Fri).', '2026-07-15', 1, 'Catering'],
    [couple1.lastInsertRowid, 'Confirm guest camping & RV count', 'Max 60 overnight guests — share final tent/RV headcount with venue by Aug 1.', '2026-08-01', 0, 'Guests'],
    [couple1.lastInsertRowid, 'Review site rules with wedding party', 'Share quiet hours (11pm), generator shutoff (10pm), décor rules, and fire safety with all guests.', '2026-08-15', 0, 'Planning'],
    [couple1.lastInsertRowid, 'Book officiant', 'Confirm ceremony officiant and share weekend schedule.', '2026-06-30', 1, 'Ceremony'],
    [couple1.lastInsertRowid, 'Plan guest transportation', 'Rustic Retreat is 1 hr NW of Edmonton. Arrange carpools or nearby Airbnb shuttles for non-campers.', '2026-08-15', 0, 'Logistics'],
    [couple1.lastInsertRowid, 'Ceremony rehearsal evening', 'Walk-through in Forest Clearing with wedding party — Friday evening works perfectly.', '2026-09-18', 0, 'Ceremony'],
    [couple1.lastInsertRowid, 'Finalize weekend timeline', 'Share complete Fri–Sun schedule with venue and all vendors at least 2 weeks before.', '2026-09-05', 0, 'Planning'],
  ].forEach(item => insertChecklist.run(...item));

  // Guests for couple 1
  const insertGuest = db.prepare(`INSERT INTO guests (couple_id, first_name, last_name, email, phone, rsvp_status, meal_preference, plus_one, dietary_restrictions, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  [
    [couple1.lastInsertRowid, 'Linda', 'Larsson', 'linda.l@example.com', '(780) 555-0001', 'accepted', null, 0, null, 'Camping – tent'],
    [couple1.lastInsertRowid, 'Peter', 'Larsson', 'peter.l@example.com', '(780) 555-0002', 'accepted', null, 0, null, 'Camping – tent'],
    [couple1.lastInsertRowid, 'Dana', 'Novak', 'dana.n@example.com', '(780) 555-0003', 'accepted', null, 0, 'Gluten free', 'RV parking spot #1'],
    [couple1.lastInsertRowid, 'Greg', 'Novak', 'greg.n@example.com', '(780) 555-0004', 'accepted', null, 1, null, 'RV parking spot #1'],
    [couple1.lastInsertRowid, 'Emma', 'Clarke', 'emma.c@example.com', '(780) 555-0005', 'accepted', null, 0, 'Vegetarian', 'Off-site – Lac La Nonne Airbnb'],
    [couple1.lastInsertRowid, 'Tyler', 'Booth', 'tyler.b@example.com', '(587) 555-0006', 'pending', null, 1, null, null],
    [couple1.lastInsertRowid, 'Rachel', 'Kim', 'rachel.k@example.com', '(587) 555-0007', 'declined', null, 0, null, 'Travelling — unable to attend'],
    [couple1.lastInsertRowid, 'Marcus', 'Webb', 'marcus.w@example.com', '(780) 555-0008', 'accepted', null, 0, null, 'Camping – tent'],
  ].forEach(g => insertGuest.run(...g));

  // Budget items for couple 1
  const insertBudget = db.prepare(`INSERT INTO budget_items (couple_id, category, description, estimated_cost, actual_cost, paid, vendor_name, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  [
    [couple1.lastInsertRowid, 'Venue', '3-Day Weekend Package', 6500, 6500, 1, 'Rustic Retreat Weddings', 'Cabin, all amenities, sound system, décor collection included'],
    [couple1.lastInsertRowid, 'Photography', 'Full weekend photography coverage', 3200, 3200, 1, 'Northern Light Photography', 'Fri evening through Sun ceremony & reception'],
    [couple1.lastInsertRowid, 'Catering', 'Food truck — Saturday evening', 2800, 0, 0, 'The Wandering Fork YEG', 'Deposit due July 1 — self-contained unit, no kitchen needed'],
    [couple1.lastInsertRowid, 'Florals', 'Bridal bouquet & ceremony arch florals', 1400, 0, 0, 'Bloom & Co Barrhead', 'Local florist near venue — arch provided, florals only'],
    [couple1.lastInsertRowid, 'Music / DJ', 'DJ for Saturday reception', 1800, 900, 0, 'DJ Altitude Edmonton', 'Deposit paid. Venue sound system included in package.'],
    [couple1.lastInsertRowid, 'Officiant', 'Ceremony officiant fee', 500, 500, 1, 'Rev. Catherine Wong', 'Confirmed — script reviewed'],
    [couple1.lastInsertRowid, 'Attire', 'Wedding dress and suit', 3800, 2200, 0, 'Bridal Dreams Edmonton', 'Dress purchased, suit alterations pending'],
    [couple1.lastInsertRowid, 'Add-Ons', 'Fireworks (venue-coordinated) + pet cabin fee', 300, 300, 1, 'Rustic Retreat Weddings', 'Fireworks $250 + Maple pet fee $50'],
  ].forEach(b => insertBudget.run(...b));

  // Vendors for couple 1
  const insertVendor = db.prepare(`INSERT INTO vendors (couple_id, vendor_type, business_name, contact_name, phone, email, website, notes, booked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  [
    [couple1.lastInsertRowid, 'Photography', 'Northern Light Photography', 'Alex Drummond', '(780) 555-7001', 'alex@northernlightphoto.ca', 'northernlightphoto.ca', 'Has shot at Rustic Retreat before. Booked Fri–Sun.', 1],
    [couple1.lastInsertRowid, 'Catering', 'The Wandering Fork YEG', 'Maria Santos', '(780) 555-7002', 'maria@wanderingfork.ca', 'wanderingforkyeg.ca', 'Self-contained food truck. Deposit pending — confirm by July 1.', 0],
    [couple1.lastInsertRowid, 'Music / DJ', 'DJ Altitude Edmonton', 'Brennan Lake', '(780) 555-7003', 'brennan@djaltitude.ca', 'djaltitude.ca', 'Using venue sound system. Saturday 6pm–midnight.', 1],
    [couple1.lastInsertRowid, 'Florals', 'Bloom & Co Barrhead', 'Wendy Okafor', '(780) 555-7004', 'wendy@bloomco.ca', null, 'Local florist — bridal bouquet + arch draping only.', 0],
    [couple1.lastInsertRowid, 'Officiant', 'Independent', 'Rev. Catherine Wong', '(780) 555-7005', 'cat.wong@email.ca', null, 'Confirmed. Script reviewed with couple.', 1],
  ].forEach(v => insertVendor.run(...v));

  // Day-of timeline for couple 1 (Saturday is wedding ceremony day)
  const insertTimeline = db.prepare(`INSERT INTO timeline_events (couple_id, time, title, description, location, duration_minutes, order_index) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  [
    [couple1.lastInsertRowid, '10:00 AM', 'Getting Ready', 'Hair, makeup, and final prep in the Newlywed Cabin', 'Newlywed Cabin', 120, 1],
    [couple1.lastInsertRowid, '12:00 PM', 'Backyard Lunch', 'Casual lunch for early guests — BBQ and salads by the fire pit', 'Fire Pit Area', 90, 2],
    [couple1.lastInsertRowid, '3:00 PM', 'Guests Gather', 'Guests make their way to Forest Clearing', 'Forest Clearing', 30, 3],
    [couple1.lastInsertRowid, '3:30 PM', 'Ceremony', 'Wedding ceremony with Rev. Catherine Wong', 'Forest Clearing', 45, 4],
    [couple1.lastInsertRowid, '4:15 PM', 'Cocktail Hour & Photos', 'Drinks, lawn games, and couple portraits on the trails', 'Meadow & Trails', 75, 5],
    [couple1.lastInsertRowid, '5:30 PM', 'Dinner Opens', 'The Wandering Fork YEG food truck opens for dinner', 'Clear-Top Gazebo', 90, 6],
    [couple1.lastInsertRowid, '7:00 PM', 'Toasts & First Dance', 'Wedding party speeches and couple first dance', 'Clear-Top Gazebo', 45, 7],
    [couple1.lastInsertRowid, '7:45 PM', 'Open Dancing', 'DJ Altitude opens the dance floor', 'Clear-Top Gazebo', 165, 8],
    [couple1.lastInsertRowid, '10:30 PM', 'Fireworks', 'Venue-coordinated fireworks display', 'Back Field', 15, 9],
    [couple1.lastInsertRowid, '10:45 PM', 'Campfire Wind-Down', 'Music off by midnight — fire pit and conversation continue', 'Fire Pit Area', 75, 10],
    [couple1.lastInsertRowid, '12:00 AM', 'Quiet Hours Begin', 'Amplified music ends per property rules', 'Property-wide', 0, 11],
  ].forEach(t => insertTimeline.run(...t));

  // Tasks
  const insertTask = db.prepare(`INSERT INTO tasks (title, description, assigned_to, couple_id, due_date, priority, completed) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  [
    ['Follow up with Amanda & Cole', 'New website inquiry — reach out about a property tour and 2027 availability.', 'Kris Wemet', couple4.lastInsertRowid, '2026-06-28', 'high', 0],
    ['Chase AGLC licence — Sarah & Jake', "Confirm Sarah & Jake have submitted their AGLC Special Event Licence application.", 'Sarah Mitchell', couple1.lastInsertRowid, '2026-07-15', 'high', 0],
    ['Coordinate caterer site visit — Megan & Ryan', "Okonkwo Catering wants to visit before Aug 7. Arrange with Kris.", 'Sarah Mitchell', couple2.lastInsertRowid, '2026-07-01', 'medium', 0],
    ['Property prep — Megan & Ryan event Aug 7', 'Mow trails, test sound system, restock firewood, prep cabins. Event starts Aug 7.', 'Kris Wemet', couple2.lastInsertRowid, '2026-08-04', 'high', 0],
    ['Update 2027 pricing guide', 'Create updated one-pager with 2027 package prices and inclusions to send to inquiries.', 'Kris Wemet', null, '2026-07-15', 'medium', 0],
    ['Schedule Kayla & Jordan second visit', 'They toured June 10 and loved it. Following up to book or close.', 'Sarah Mitchell', couple3.lastInsertRowid, '2026-07-10', 'medium', 0],
  ].forEach(t => insertTask.run(...t));

  // Site tours
  const insertTour = db.prepare(`INSERT INTO tours (couple_id, name, email, phone, preferred_date, scheduled_at, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  [
    [couple3.lastInsertRowid, 'Kayla Park & Jordan Walsh', 'kayla.jordan@example.com', '(780) 555-3456', '2026-06-10', '2026-06-10', 'completed', 'Loved the Poplar Grove area. Comparing with one other venue.'],
    [couple4.lastInsertRowid, 'Amanda Tremblay & Cole Girard', 'amanda.cole@example.com', '(825) 555-4567', '2026-07-04', null, 'requested', 'Requested a tour from the website. Planning June 2027, ~55 guests, asked about fireworks.'],
  ].forEach(t => insertTour.run(...t));

  // Contracts (real Rustic Retreat Alberta terms)
  const sharedTerms = `1. EXCLUSIVE USE & DURATION
The entire Rustic Retreat property is reserved exclusively for the Clients during the full package period. Check-in is 8:00 AM on the first day; checkout is 8:00 PM on the final day. No other events will be hosted during this time.

2. PAYMENT TERMS
A non-refundable deposit of 25% of the total package price is required to secure the date. Remaining payments are scheduled per this agreement. The venue accepts e-transfer, credit card, or cheque.

3. CANCELLATION POLICY
Cancellations more than 90 days before the event forfeit the deposit only. Cancellations within 60–90 days incur a charge of 50% of the total. Cancellations within 60 days incur 100% of the total balance.

4. ALCOHOL & AGLC LICENSING
Clients are responsible for obtaining an AGLC (Alberta Gaming, Liquor & Cannabis) Special Event Licence. All bar service must comply with Alberta liquor laws. Rustic Retreat staff may hold vehicle keys to prevent impaired driving. ID checks are required for anyone appearing under 25.

5. QUIET HOURS
Amplified music must be reduced to a minimal level at the property line by 11:00 PM Sunday through Thursday, and by midnight on Friday, Saturday, and the wedding night. All guest generators must be turned off by 10:00 PM, no exceptions.

6. OFF-GRID PROPERTY & POWER
The property runs entirely on solar power. Clients must disclose all electrical requirements in advance. Generator rentals are available for additional power needs and must be arranged before the event.

7. VENDORS & CATERING
Clients may bring any licensed and insured vendors. There is no kitchen on-site — all food service must be self-contained. Vendors must carry their own liability insurance. All fireworks must be purchased and coordinated through Rustic Retreat.

8. DÉCOR & PROPERTY CARE
Nothing may be nailed, screwed, or stapled to any structure, tree, arch, or table. Loose glitter and confetti are prohibited. All borrowed décor items must be cleaned and returned to the décor shed before checkout.

9. PETS
Well-behaved, pre-approved pets are welcome. Pets staying in the cabin incur a $50 cleaning fee. No pets in the Bridal Suite or Décor Shed.

10. DAMAGE & LIABILITY
Clients are responsible for all damage caused by Clients, their guests, or their vendors.

11. GOVERNING LAW
This Agreement is governed by the laws of the Province of Alberta, Canada.

IN WITNESS WHEREOF, the Clients confirm they have read and agree to be legally bound by the terms of this Agreement.`;

  const contract1Content = `RUSTIC RETREAT WEDDINGS\nEVENT SERVICES AGREEMENT — Alberta, Canada\n\nThis Event Services Agreement is entered into between Rustic Retreat Weddings ("Venue") and the clients identified below ("Clients").\n\nEVENT DETAILS\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\nClients:              Sarah Larsson & Jake Novak\nPackage:              3-Day Weekend (Fri–Sun)\nEvent Dates:          September 19–21, 2026\nCheck-In / Out:       Fri 8:00 AM / Sun 8:00 PM\nGuest Count:          62 guests\nCeremony Location:    Forest Clearing\nReception / Dancing:  Clear-Top Gazebo\nTotal Price:          $6,500.00 CAD + GST\n\nADD-ONS: Fireworks – $250.00 · Pet cabin stay – $50.00\n\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n` + sharedTerms;

  const contract2Content = `RUSTIC RETREAT WEDDINGS\nEVENT SERVICES AGREEMENT — Alberta, Canada\n\nThis Event Services Agreement is entered into between Rustic Retreat Weddings ("Venue") and the clients identified below ("Clients").\n\nEVENT DETAILS\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\nClients:              Megan Sinclair & Ryan O'Brien\nPackage:              5-Day Experience (Fri–Mon)\nEvent Dates:          August 7–11, 2026\nCheck-In / Out:       Fri 8:00 AM / Mon 8:00 PM\nGuest Count:          45 guests\nCeremony Location:    Poplar Grove\nReception / Dancing:  Clear-Top Gazebo\nTotal Price:          $7,500.00 CAD + GST\n\nADD-ONS: Generator rental (caterer power)\n\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n` + sharedTerms;

  db.prepare(`
    INSERT INTO contracts (couple_id, title, content, status, signed_at, signer_name,
      wedding_date, start_time, end_time, guest_count, ceremony_location, reception_location,
      package_name, total_price, portal_credentials_sent)
    VALUES (?, ?, ?, 'signed', datetime('now', '-45 days'), ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(couple1.lastInsertRowid, '3-Day Weekend Event Services Agreement', contract1Content,
    'Sarah Larsson', '2026-09-19', 'Fri 8:00 AM', 'Sun 8:00 PM', 62,
    'Forest Clearing', 'Clear-Top Gazebo', '3-Day Weekend', 6500);

  db.prepare(`
    INSERT INTO contracts (couple_id, title, content, status, signed_at, signer_name,
      wedding_date, start_time, end_time, guest_count, ceremony_location, reception_location,
      package_name, total_price, portal_credentials_sent)
    VALUES (?, ?, ?, 'signed', datetime('now', '-60 days'), ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(couple2.lastInsertRowid, '5-Day Experience Event Services Agreement', contract2Content,
    'Megan Sinclair', '2026-08-07', 'Fri 8:00 AM', 'Mon 8:00 PM', 45,
    'Poplar Grove', 'Clear-Top Gazebo', '5-Day Experience', 7500);

  // Invoices — realistic Rustic Retreat CAD pricing
  const insertInvoice = db.prepare(`
    INSERT INTO invoices (couple_id, booking_id, description, amount, due_date, paid, paid_at, payment_method)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // Sarah & Jake ($6,500): deposit paid, 2nd payment due today, final due Aug
  insertInvoice.run(couple1.lastInsertRowid, 1, 'Booking Deposit (25%)', 1625, '2026-04-15', 1, '2026-04-15T11:00:00Z', 'E-Transfer');
  insertInvoice.run(couple1.lastInsertRowid, 1, 'Second Payment (25%) — 90 days before event', 1625, '2026-06-21', 0, null, null);
  insertInvoice.run(couple1.lastInsertRowid, 1, 'Final Balance (50%) — 30 days before event', 3250, '2026-08-21', 0, null, null);

  // Megan & Ryan ($7,500): deposit paid, 2nd payment overdue, final due July
  insertInvoice.run(couple2.lastInsertRowid, 2, 'Booking Deposit (25%)', 1875, '2026-03-20', 1, '2026-03-22T09:00:00Z', 'E-Transfer');
  insertInvoice.run(couple2.lastInsertRowid, 2, 'Second Payment (25%) — 90 days before event', 1875, '2026-05-09', 0, null, null);
  insertInvoice.run(couple2.lastInsertRowid, 2, 'Final Balance (50%) — 30 days before event', 3750, '2026-07-08', 0, null, null);

  // Seed packages
  const pkgCount = db.prepare('SELECT COUNT(*) as count FROM packages').get();
  if (pkgCount.count === 0) {
    [
      ['2-Day Weekday Escape', 'A focused weekday elopement with complete exclusive property access. Perfect for intimate celebrations with your closest people.', 5000, 80, '65 acres exclusive use, Ceremony forest spaces, Clear-Top Gazebo, Newlywed cabin, Camping for guests, Sound system & wireless mics, Décor collection, Lawn games & activities, Firewood & propane BBQ'],
      ['3-Day Weekend', 'Our most popular package — Friday to Sunday. 60 hours together instead of 6. The complete Rustic Retreat experience.', 6500, 80, '65 acres exclusive use, Ceremony forest spaces, Clear-Top Gazebo, Newlywed cabin, Camping for guests, Sound system & wireless mics, Décor collection, Rehearsal dinner evening, Lawn games & activities, Firewood & propane BBQ'],
      ['5-Day Experience', 'Wednesday/Thursday through Sunday/Monday. The full immersive experience — guests arrive gradually, activities unfold naturally, no one is rushed.', 7500, 80, '65 acres exclusive use, Ceremony forest spaces, Clear-Top Gazebo, Newlywed cabin, Camping for guests, Sound system & wireless mics, Décor collection, Multiple evenings of campfire gatherings, Lawn games & activities, Firewood & propane BBQ'],
    ].forEach(p => db.prepare(`INSERT INTO packages (name, description, price, max_guests, includes) VALUES (?, ?, ?, ?, ?)`).run(...p));
  }

  // Sample proposal for Kayla & Jordan (inquiry — toured, deciding)
  const propTotal = db.prepare(`
    INSERT INTO proposals (couple_id, title, package_name, event_date, end_date, guest_count,
      subtotal, tax_rate, tax, total, deposit_pct, status, valid_until, notes, public_token, sent_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?, ?, datetime('now', '-3 days'))
  `).run(couple3.lastInsertRowid, '3-Day Weekend Proposal — July 2027', '3-Day Weekend',
    '2027-07-09', '2027-07-11', 64, 7000, 5, 350, 7350, 25, '2026-08-15',
    'Includes the Poplar Grove ceremony spot you loved. Pricing held through Aug 15.',
    'prop_kayla_jordan_demo');
  const propId = propTotal.lastInsertRowid;
  const insertPropItem = db.prepare(`INSERT INTO proposal_items (proposal_id, label, description, quantity, unit_price, amount, kind, order_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  insertPropItem.run(propId, '3-Day Weekend Package', 'Fri–Sun exclusive property access', 1, 6500, 6500, 'package', 0);
  insertPropItem.run(propId, 'Extra Guest (over 80)', '4 guests over 80 @ $25', 4, 25, 100, 'addon', 1);
  insertPropItem.run(propId, 'Pet Cabin Stay', 'Dog staying in the cabin', 1, 50, 50, 'addon', 2);
  insertPropItem.run(propId, 'Rehearsal Dinner Setup', 'Friday evening rehearsal dinner', 1, 350, 350, 'addon', 3);

  // Assign the intake questionnaire to the two booked couples
  try {
    const form = db.prepare('SELECT id FROM forms LIMIT 1').get();
    if (form) {
      db.prepare('INSERT INTO form_assignments (form_id, couple_id, status) VALUES (?, ?, ?)').run(form.id, couple1.lastInsertRowid, 'pending');
      db.prepare('INSERT INTO form_assignments (form_id, couple_id, status, submitted_at) VALUES (?, ?, ?, datetime(\'now\', \'-10 days\'))').run(form.id, couple2.lastInsertRowid, 'completed');
    }
  } catch (_) {}

  console.log('Database seeded successfully!');
}

seedDatabase();
backfillContractSigners();

// ── Credential bootstrap ─────────────────────────────────────────────────────
// The seeded staff logins (admin123 / staff123) are published in this repo's
// history, and there is no in-app password-change endpoint for staff — only
// couples can rotate their own. So rotation has to be possible from the
// environment, or a hosted deployment is stuck with a known admin password.
//
// Set ADMIN_BOOTSTRAP_PASSWORD to reset the admin account on the next boot.
// It applies every boot while set, so unset it once you are in.
// Portal logins created by seedDatabase(), all sharing the published password.
const SEEDED_COUPLE_EMAILS = [
  'sarah.jake@example.com',
  'megan.ryan@example.com',
  'kayla.jordan@example.com',
  'amanda.cole@example.com',
];

function applyCredentialBootstrap() {
  const pw = process.env.ADMIN_BOOTSTRAP_PASSWORD;
  if (!pw) return;
  if (pw.length < 12) {
    throw new Error('ADMIN_BOOTSTRAP_PASSWORD must be at least 12 characters');
  }
  const email = process.env.ADMIN_EMAIL_LOGIN || 'admin@rusticretreat.com';

  // Applied once per value. Staff can now change their password in the CRM
  // (Settings), and a variable left set must not quietly undo that on every
  // deploy. Setting a different value applies again.
  db.exec('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT)');
  const fingerprint = crypto.createHash('sha256').update(`${email}\n${pw}`).digest('hex');
  const applied = db.prepare("SELECT value FROM app_settings WHERE key = 'bootstrap_applied'").get();
  if (applied && applied.value === fingerprint) {
    console.log('[bootstrap] ADMIN_BOOTSTRAP_PASSWORD was already applied; it is safe to unset it.');
    return;
  }
  db.prepare("INSERT INTO app_settings (key, value) VALUES ('bootstrap_applied', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(fingerprint);
  const hash = bcrypt.hashSync(pw, 10);
  const result = db.prepare('UPDATE users SET password_hash = ? WHERE email = ?')
    .run(hash, email);
  if (result.changes > 0) {
    console.log(`[bootstrap] Reset password for ${email}. Unset ADMIN_BOOTSTRAP_PASSWORD now.`);
  } else {
    // Nothing at that address. The ordinary reason is that ADMIN_EMAIL_LOGIN has
    // just been pointed at the company's real address while the account still
    // carries the seeded demo one — and no screen in the app can rename a staff
    // login, so the operator is locked out of the address they just configured
    // with no way to correct it from inside the app.
    //
    // Rename the existing admin instead, but only when there is exactly one.
    // With several admins, which one was meant is a guess, and silently moving
    // the wrong person's login is worse than changing nothing and saying so.
    const admins = db.prepare("SELECT id, email FROM users WHERE role = 'admin'").all();
    if (admins.length === 1) {
      db.prepare('UPDATE users SET email = ?, password_hash = ? WHERE id = ?')
        .run(email, hash, admins[0].id);
      console.log(`[bootstrap] Renamed admin ${admins[0].email} to ${email} and reset its password. Unset ADMIN_BOOTSTRAP_PASSWORD now.`);
    } else {
      console.warn(`[bootstrap] No user matched ${email}, and ${admins.length} admin accounts exist so none was renamed — password NOT changed.`);
    }
  }

  // The other seeded staff account and the seeded couple portal logins share
  // published passwords too. users.password_hash is NOT NULL, so that account is
  // disabled by overwriting it with a hash of random bytes nobody holds;
  // couples.password_hash is nullable and auth.js already rejects a null there.
  const unusable = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 10);
  const staff = db.prepare(
    `UPDATE users SET password_hash = ? WHERE email = 'sarah@rusticretreat.com' AND email != ?`
  ).run(unusable, email);
  if (staff.changes > 0) console.log('[bootstrap] Disabled seeded staff login sarah@rusticretreat.com.');

  // Only the seeded demo couples share the published password. This runs on
  // every boot while the variable is set, so clearing every couple here wiped
  // real couples' portal logins on each deploy.
  const couples = db.prepare(
    `UPDATE couples SET password_hash = NULL
     WHERE password_hash IS NOT NULL AND email IN (${SEEDED_COUPLE_EMAILS.map(() => '?').join(', ')})`
  ).run(...SEEDED_COUPLE_EMAILS);
  if (couples.changes > 0) {
    console.log(`[bootstrap] Disabled ${couples.changes} seeded portal login(s).`);
  }
}
applyCredentialBootstrap();

// ── Email log ────────────────────────────────────────────────────────────────
// Every email the CRM sends (or tries to), so staff can see what a couple was
// sent and whether it went out. Written by send() in services/email.js.
db.exec(`
  CREATE TABLE IF NOT EXISTS email_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at DATETIME DEFAULT CURRENT_TIMESTAMP,
    couple_id INTEGER,
    kind TEXT,
    to_addr TEXT,
    subject TEXT,
    delivered INTEGER NOT NULL DEFAULT 0,
    error TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_email_log_couple ON email_log(couple_id, at);
`);

// ── Staff sign-up invites ────────────────────────────────────────────────────
// The admin creates an invite; the person opens the private link and picks
// their own password, so nobody has to pass a password around. Only a hash of
// the token is stored, so a copy of the database (or a backup) cannot be used
// to sign up. There is deliberately no open sign-up: the CRM is publicly
// reachable, and anyone could otherwise give themselves a login.
db.exec(`
  CREATE TABLE IF NOT EXISTS user_invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'staff' CHECK(role IN ('admin', 'staff')),
    created_by INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME NOT NULL,
    used_at DATETIME
  );
`);
// user_id set means the link is for an existing login to choose a new
// password, rather than a new login.
try { db.exec('ALTER TABLE user_invites ADD COLUMN user_id INTEGER'); } catch (_) {}

// ── Activity log ─────────────────────────────────────────────────────────────
// Who did what, and when, for the changes that matter afterwards: deletes,
// archives, payments recorded, prices changed. detail holds a JSON snapshot of
// what was removed or changed, so a deleted record can still be looked up.
db.exec(`
  CREATE TABLE IF NOT EXISTS activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at DATETIME DEFAULT CURRENT_TIMESTAMP,
    user_id INTEGER,
    user_name TEXT,
    action TEXT NOT NULL,
    entity TEXT,
    entity_id INTEGER,
    couple_id INTEGER,
    summary TEXT,
    detail TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_activity_couple ON activity_log(couple_id, at);
`);

// ── One-time data changes ────────────────────────────────────────────────────
// Recorded in app_migrations so each runs exactly once per database, however
// many times the server restarts. Unlike an environment variable, nothing has
// to be remembered and unset afterwards.
db.exec(`CREATE TABLE IF NOT EXISTS app_migrations (name TEXT PRIMARY KEY, applied_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);

// Before the first data migration of a boot touches a database that holds
// real records, snapshot it, so a migration that goes wrong can be undone.
// VACUUM INTO writes a consistent copy (WAL included) and runs synchronously,
// which is what boot-time migrations need.
let preMigrationSnapshotTaken = false;
function preMigrationSnapshot(name) {
  if (preMigrationSnapshotTaken) return;
  preMigrationSnapshotTaken = true;
  try {
    if (!db.prepare('SELECT 1 FROM couples LIMIT 1').get()) return;
    const dir = process.env.BACKUP_DIR || path.join(path.dirname(DB_PATH), 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
    const dest = path.join(dir, `pre-migration-${stamp}-${slug}.db`);
    db.prepare('VACUUM INTO ?').run(dest);
    console.log(`[migrate] Snapshot before "${name}": ${path.basename(dest)}`);
  } catch (err) {
    console.error(`[migrate] Could not snapshot before "${name}": ${err.message}`);
  }
}

function runOnce(name, fn) {
  if (db.prepare('SELECT 1 FROM app_migrations WHERE name = ?').get(name)) return;
  preMigrationSnapshot(name);
  try {
    db.transaction(() => {
      fn();
      db.prepare('INSERT INTO app_migrations (name) VALUES (?)').run(name);
    })();
  } catch (err) {
    // Rolled back and not recorded, so it retries on the next boot. A failed
    // clean-up must not keep the CRM from starting.
    console.error(`[migrate] ${name} failed and was rolled back: ${err.message}`);
  }
}

// 2028 package prices, confirmed by the owner. The existing price stays the
// default for other years. Only fills a package that has no season prices yet.
// Backfill each couple's pipeline stage from their status. This used to run on
// every boot, which kept moving couples staff had put back in the Inquiry
// column; it is now recorded as done and never repeats.
runOnce('pipeline-backfill-v1', () => {
  const stageFor = { booked: 'booked', completed: 'booked', cancelled: 'lost', inquiry: 'tour', lead: 'inquiry' };
  for (const c of db.prepare('SELECT id, status, pipeline_stage FROM couples').all()) {
    if (!c.pipeline_stage || c.pipeline_stage === 'inquiry') {
      const stage = stageFor[c.status] || 'inquiry';
      db.prepare('UPDATE couples SET pipeline_stage = ? WHERE id = ?').run(stage, c.id);
    }
  }
});

// The rental agreement includes 80 guests and charges $25 for each guest from
// 81 to 100. The add-on catalog was seeded as "over 60", which contradicted it.
runOnce('extra-guest-over-80', () => {
  const r = db.prepare(`UPDATE addons SET name = 'Extra Guest (over 80)',
      description = 'Per-guest fee for each guest from 81 to 100 (80 are included; 100 is the most the reception holds).'
    WHERE name = 'Extra Guest (over 60)'`).run();
  if (r.changes) console.log(`[migrate] Extra-guest add-on now counts guests over 80.`);
});

runOnce('package-season-prices-2028', () => {
  const set = db.prepare(`UPDATE packages SET season_prices = ? WHERE season_prices IS NULL AND name LIKE ?`);
  const n = set.run(JSON.stringify({ 2028: 7500 }), '%3-Day%').changes
          + set.run(JSON.stringify({ 2028: 8500 }), '%5-Day%').changes;
  if (n) console.log(`[migrate] Set 2028 prices on ${n} package(s).`);
});

// The owner retired the 2-Day Weekday Escape. Switched off once; it can be
// re-activated from the Packages page, and this will not undo that.
runOnce('retire-2-day-package', () => {
  const n = db.prepare(`UPDATE packages SET is_active = 0 WHERE is_active = 1 AND name LIKE '%2-Day%'`).run().changes;
  if (n) console.log(`[migrate] Deactivated ${n} 2-Day package(s).`);
});

// Remove the demo couples seedDatabase() created, on the live database only —
// local development keeps them to click through. A couple is removed only if
// both its seeded email and seeded names are unchanged, so a demo record that
// was reused for a real couple survives. Their bookings, invoices, contracts,
// proposals, messages, guests, budget, vendors, timeline, checklist, tours and
// forms cascade; tasks only lose the couple, so theirs are deleted explicitly.
// The nightly backup on the volume holds the previous state.
const DEMO_COUPLES = [
  ['sarah.jake@example.com', 'Sarah Larsson', 'Jake Novak'],
  ['megan.ryan@example.com', 'Megan Sinclair', "Ryan O'Brien"],
  ['kayla.jordan@example.com', 'Kayla Park', 'Jordan Walsh'],
  ['amanda.cole@example.com', 'Amanda Tremblay', 'Cole Girard'],
];
if (process.env.NODE_ENV === 'production') {
  runOnce('remove-demo-couples-2026-09', () => {
    const find = db.prepare('SELECT id FROM couples WHERE email = ? AND partner1_name = ? AND partner2_name = ?');
    const ids = DEMO_COUPLES.map(c => find.get(...c)?.id).filter(Boolean);
    let tasks = 0;
    for (const id of ids) tasks += db.prepare('DELETE FROM tasks WHERE couple_id = ?').run(id).changes;
    tasks += db.prepare(`DELETE FROM tasks WHERE couple_id IS NULL AND title = 'Update 2027 pricing guide'
      AND description = 'Create updated one-pager with 2027 package prices and inclusions to send to inquiries.'`).run().changes;
    for (const id of ids) db.prepare('DELETE FROM couples WHERE id = ?').run(id);
    console.log(`[migrate] Removed ${ids.length} demo couple(s) and ${tasks} demo task(s).`);
  });
}

// ── Event planning, staff side ───────────────────────────────────────────────
// The timeline, guest list and vendor tables were built for the couple portal,
// which is switched off — so until now nobody could use them. Staff now plan
// each wedding with them directly. A wedding here runs over three or five days,
// so a run-of-show item needs its own day, not just a time.
for (const col of [
  'ALTER TABLE timeline_events ADD COLUMN day_date DATE',
  'ALTER TABLE timeline_events ADD COLUMN assigned_to TEXT',
  'ALTER TABLE timeline_events ADD COLUMN category TEXT',
  // Household or group, so a family can be found and seated together.
  'ALTER TABLE guests ADD COLUMN party TEXT',
  // Seat assignment: which floor plan, and which table element on it.
  'ALTER TABLE guests ADD COLUMN seat_plan_id INTEGER',
  'ALTER TABLE guests ADD COLUMN seat_table TEXT',
  // A couple's vendor copied from the venue's directory keeps a link back to it.
  'ALTER TABLE vendors ADD COLUMN directory_id INTEGER',
  'ALTER TABLE vendors ADD COLUMN arrival_time TEXT',
  // Venue-only notes for the day, printed on the event order.
  'ALTER TABLE couples ADD COLUMN event_notes TEXT',
  // The checklist-template item a task came from, so applying twice adds nothing.
  'ALTER TABLE tasks ADD COLUMN template_item_id INTEGER',
]) { try { db.exec(col); } catch (_) {} }

db.exec(`
  -- Small venue-wide settings (e.g. the calendar feed's private token). The
  -- bootstrap above only creates this when it runs, so make sure it exists.
  CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT);

  -- couple_id NULL is a venue layout saved as a template for future weddings.
  CREATE TABLE IF NOT EXISTS floor_plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER REFERENCES couples(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    width_ft REAL NOT NULL DEFAULT 80,
    height_ft REAL NOT NULL DEFAULT 50,
    items TEXT NOT NULL DEFAULT '[]',
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_floor_plans_couple ON floor_plans(couple_id);

  -- Day offsets from the first day, so a schedule can be reused for any dates.
  CREATE TABLE IF NOT EXISTS timeline_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    items TEXT NOT NULL DEFAULT '[]',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  -- Files kept in the database like contract_files: on the volume, in every
  -- backup, and served only to signed-in staff.
  CREATE TABLE IF NOT EXISTS couple_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    category TEXT,
    data BLOB NOT NULL,
    uploaded_by TEXT,
    uploaded_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_couple_files_couple ON couple_files(couple_id);

  -- Dated notes with an author: calls, meetings and anything worth remembering.
  CREATE TABLE IF NOT EXISTS couple_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'note' CHECK(kind IN ('note', 'call', 'email', 'meeting', 'visit')),
    body TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    author TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME
  );
  CREATE INDEX IF NOT EXISTS idx_couple_notes_couple ON couple_notes(couple_id, created_at);

  -- The venue's own list of vendors it knows and recommends. A couple's vendor
  -- list (vendors) holds copies, so editing the directory never rewrites what a
  -- past wedding recorded.
  CREATE TABLE IF NOT EXISTS vendor_directory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL,
    business_name TEXT NOT NULL,
    contact_name TEXT,
    phone TEXT,
    email TEXT,
    website TEXT,
    notes TEXT,
    preferred INTEGER NOT NULL DEFAULT 1,
    insurance_expires DATE,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME
  );

  -- Reusable emails with {placeholders} filled from the couple's record.
  CREATE TABLE IF NOT EXISTS email_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    subject TEXT,
    body TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME
  );

  -- Staff checklists: each item falls due a number of days before or after a
  -- date on the couple's record. These are reminders for the venue, never
  -- emails to the couple (the owner's rule: remind me, not them).
  CREATE TABLE IF NOT EXISTS task_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    auto_apply TEXT NOT NULL DEFAULT 'none' CHECK(auto_apply IN ('none', 'on_enquiry', 'on_booking')),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS task_template_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    template_id INTEGER NOT NULL REFERENCES task_templates(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT,
    anchor TEXT NOT NULL DEFAULT 'checkin' CHECK(anchor IN ('checkin', 'checkout', 'booked', 'enquiry')),
    offset_days INTEGER NOT NULL DEFAULT 0,
    priority TEXT NOT NULL DEFAULT 'medium' CHECK(priority IN ('low', 'medium', 'high')),
    assigned_to TEXT,
    order_index INTEGER DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_task_template_items_tpl ON task_template_items(template_id);
`);

// ── Final Details Form (rental agreement Section 2.3) ────────────────────────
// One per couple. The couple's counts and extras are locked at submission;
// quote holds the priced lines frozen at that moment, so a later change to the
// rates or the add-on list never rewrites what the couple agreed to.
try { db.exec('ALTER TABLE addons ADD COLUMN on_final_form INTEGER DEFAULT 1'); } catch (_) {}
db.exec(`
  CREATE TABLE IF NOT EXISTS final_details (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL UNIQUE REFERENCES couples(id) ON DELETE CASCADE,
    access_token TEXT UNIQUE,
    token_expires_at DATETIME,
    link_sent_at DATETIME,
    nights INTEGER,
    guests INTEGER,
    campers INTEGER,
    tents INTEGER,
    rvs INTEGER,
    rv_over_30ft INTEGER NOT NULL DEFAULT 0,
    extras TEXT NOT NULL DEFAULT '[]',
    notes TEXT,
    quote TEXT,
    submitted_at DATETIME,
    submitted_name TEXT,
    submitted_by TEXT,
    submitted_ip TEXT,
    submitted_user_agent TEXT,
    reviewed_at DATETIME,
    reviewed_by TEXT,
    invoice_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME
  );
`);
// The refundable damage deposit (rental agreement Section 4.2): collected at
// check-in by e-Transfer, inspected within 48 hours of check-out, then sent
// back less any deductions. Held money, not income — so not an invoice, and
// never in the payment or GST reports. One per couple.
db.exec(`
  CREATE TABLE IF NOT EXISTS damage_deposits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL UNIQUE REFERENCES couples(id) ON DELETE CASCADE,
    amount REAL NOT NULL,
    received_at DATE,
    received_amount REAL,
    received_method TEXT,
    received_reference TEXT,
    received_by TEXT,
    inspected_at DATE,
    inspected_by TEXT,
    inspection_notes TEXT,
    deductions TEXT NOT NULL DEFAULT '[]',
    refund_amount REAL,
    refunded_at DATE,
    refund_method TEXT,
    refund_reference TEXT,
    refunded_by TEXT,
    excess_invoice_id INTEGER,
    statement_sent_at DATETIME,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// Guest overages are worked out from the head count, so the per-guest add-on
// is not offered as a separate extra on the form.
runOnce('final-form-skip-extra-guest', () => {
  db.prepare("UPDATE addons SET on_final_form = 0 WHERE name LIKE 'Extra Guest%'").run();
});

// Extras (the agreement's Section 5 list): a unit shown after the price
// ("per 20 lb tank"), prices by wedding year like packages, and a flag for a
// placeholder price the owner has not set yet. A placeholder is never offered
// to a couple or put on an invoice without staff typing the real price.
for (const sql of [
  'ALTER TABLE addons ADD COLUMN unit_label TEXT',
  'ALTER TABLE addons ADD COLUMN season_prices TEXT',
  'ALTER TABLE addons ADD COLUMN price_placeholder INTEGER DEFAULT 0',
]) { try { db.exec(sql); } catch (_) {} }

// Invoice lines. An invoice made from extras or a form keeps what it was for:
// each item with its quantity and price, and the GST line. `amount` on the
// invoice stays the total, so everything that reads invoices still works.
db.exec(`
  CREATE TABLE IF NOT EXISTS invoice_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    addon_id INTEGER,
    label TEXT NOT NULL,
    quantity REAL NOT NULL DEFAULT 1,
    unit_price REAL NOT NULL DEFAULT 0,
    amount REAL NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT 'item' CHECK(kind IN ('item', 'gst', 'credit')),
    order_index INTEGER DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id);
`);

// Two kinds of add-on price the plain "price before GST" rule doesn't cover
// (Nov 2026, the owner's fireworks):
//  - price_includes_gst: the price is the final price, GST included. A $250
//    service charge is billed as $238.10 + $11.90 GST, exactly $250.00.
//  - plus_budget: the couple also gives a budget (the fireworks themselves),
//    billed as its own line with no GST added, because the supplier's GST is
//    already inside it. invoice_items.gst_free marks that line.
//  - price_from: a starting price ("from $600"). Staff type the price agreed
//    with the couple when they bill it, so it is never on the Final Details
//    Form, where a couple would be charged the starting price.
for (const sql of [
  'ALTER TABLE addons ADD COLUMN price_from INTEGER DEFAULT 0',
  'ALTER TABLE addons ADD COLUMN plus_budget INTEGER DEFAULT 0',
  'ALTER TABLE addons ADD COLUMN price_includes_gst INTEGER DEFAULT 0',
  'ALTER TABLE invoice_items ADD COLUMN gst_free INTEGER DEFAULT 0',
]) { try { db.exec(sql); } catch (_) { /* already there */ } }

// The owner's extras that were missing (Nov 2026), added with placeholder
// prices because the 2027 prices are not decided. Skipped if one by that name
// already exists, so nothing the owner made is touched.
runOnce('extras-list-2027', () => {
  const exists = db.prepare('SELECT 1 FROM addons WHERE LOWER(name) = LOWER(?)');
  const add = db.prepare(`INSERT INTO addons (name, description, price, unit, unit_label, on_final_form, price_placeholder, is_active)
    VALUES (?, ?, ?, 'flat', ?, ?, 1, 1)`);
  [
    ['Propane tank', 'A full propane tank for heaters or cooking, beyond the propane BBQ included with your package.', 40, 'per 20 lb tank', 1],
    ['Extra firewood', 'Firewood beyond the self-serve firewood shed, which is included.', 15, 'per bundle', 1],
    ['Signage', 'Directional or welcome signs set out for your guests.', 25, 'per sign', 1],
    ['Linen laundry fee', 'For use of the venue linens.', 50, 'per event', 1],
    ['Décor consumables', 'Batteries, candles, zip ties and other décor-shed supplies used up during your stay. Counted at check-out.', 5, 'per item', 0],
  ].forEach(([name, description, price, unitLabel, onForm]) => {
    if (!exists.get(name)) add.run(name, description, price, unitLabel, onForm);
  });
  // Day-of coordination is in the agreement (Section 5.4) with its price "not
  // fixed": it depends on the support asked for. Added only if the venue has
  // no coordination add-on under any name; staff type the agreed price.
  if (!db.prepare("SELECT 1 FROM addons WHERE LOWER(name) LIKE '%coordinat%'").get()) {
    add.run('Day-of Coordination', 'On-site Rustic Retreat coordinator for your ceremony day. The price depends on the level of support (rental agreement, Section 5.4).', 600, 'priced per couple', 0);
  }
});

// Midweek elopements and vow renewals (owner, Nov 2026): day use on a
// Tuesday, Wednesday or Thursday, up to 20 guests, paid 50/50. Still being
// planned, so it is added switched off with no price; the owner sets the price
// and makes it Active in Packages when ready. Skipped if one already exists.
// Card payments with the fee passed on: each invoice can have a private pay
// link, and a card payment records the fee charged on top, apart from the
// invoice amount (which stays what was owed, GST included).
for (const sql of [
  'ALTER TABLE invoices ADD COLUMN pay_token TEXT',
  'ALTER TABLE invoices ADD COLUMN card_fee REAL',
]) { try { db.exec(sql); } catch (_) {} }
try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_pay_token ON invoices(pay_token)'); } catch (_) {}

// Couple portal: one-time setup links (only a hash of the token is stored),
// the last time a couple signed in, and files staff choose to share.
db.exec(`
  CREATE TABLE IF NOT EXISTS portal_invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    couple_id INTEGER NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME NOT NULL,
    used_at DATETIME
  );
`);
// The weekend schedule is one plan shared with the couple: who added each item,
// and whether the venue has locked it (check-in, quiet hours, check-out). The
// couple's own plans and notes sit on their record, editable by both sides.
for (const sql of [
  'ALTER TABLE timeline_events ADD COLUMN added_by TEXT',
  'ALTER TABLE timeline_events ADD COLUMN locked INTEGER DEFAULT 0',
  // The guest count a couple gave when they inquired (it used to be dropped).
  'ALTER TABLE couples ADD COLUMN guest_count INTEGER',
  // The stay a couple asked for on the website booking request.
  'ALTER TABLE couples ADD COLUMN checkin_date DATE',
  'ALTER TABLE couples ADD COLUMN checkout_date DATE',
  'ALTER TABLE couples ADD COLUMN couple_plan_notes TEXT',
  'ALTER TABLE couples ADD COLUMN couple_plan_notes_updated_at DATETIME',
  'ALTER TABLE couples ADD COLUMN couple_plan_notes_updated_by TEXT',
  'ALTER TABLE couples ADD COLUMN portal_last_login_at DATETIME',
  'ALTER TABLE couple_files ADD COLUMN shared_with_couple INTEGER DEFAULT 0',
]) { try { db.exec(sql); } catch (_) {} }

runOnce('midweek-package-v1', () => {
  if (db.prepare("SELECT 1 FROM packages WHERE LOWER(name) LIKE '%midweek%'").get()) return;
  db.prepare('INSERT INTO packages (name, description, price, max_guests, includes, is_active) VALUES (?, ?, ?, ?, ?, 0)').run(
    'Midweek Elopement & Vow Renewal',
    'Day use only, on a Tuesday, Wednesday or Thursday, for elopements and vow renewals. Price to be set before offering.',
    0, 20, 'Day use (no overnight stay), Up to 20 guests');
});

// Starting points the owner can edit or delete. Seeded once, so a deleted
// template stays deleted.
// Until Nov 2026, the couple's final signature on the venue agreement set the
// booking's check-in to the agreement's wedding day instead of its setup/access
// date, and stored the package as the agreement's table row ("3-Day Weekend ·
// $6,500 · 3 days / 2 nights"). Put both right. Only a booking still holding
// exactly the wedding day the agreement gives is moved, so a check-in staff
// have corrected by hand is left alone.
runOnce('fix-signed-agreement-checkin-v1', () => {
  const val = db.prepare('SELECT value FROM contract_field_values WHERE contract_id = ? AND field_key = ?');
  const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
  let moved = 0;
  for (const c of db.prepare("SELECT id, couple_id FROM contracts WHERE status = 'signed' AND template_key IS NOT NULL").all()) {
    const wedding = val.get(c.id, 'event_date')?.value;
    const setup = val.get(c.id, 'setup_date')?.value;
    const teardown = val.get(c.id, 'teardown_date')?.value;
    if (!isDay(wedding) || !isDay(setup) || setup >= wedding) continue;
    const b = db.prepare('SELECT id, event_date, end_date FROM bookings WHERE couple_id = ? ORDER BY id LIMIT 1').get(c.couple_id);
    if (!b || b.event_date !== wedding) continue;
    const end = isDay(teardown) && teardown >= setup ? teardown : b.end_date;
    db.prepare('UPDATE bookings SET event_date = ?, end_date = ? WHERE id = ?').run(setup, end, b.id);
    moved++;
  }
  const name = (col) => `CASE WHEN ${col} LIKE '% · $%' THEN substr(${col}, 1, instr(${col}, ' · ') - 1) ELSE ${col} END`;
  const pk1 = db.prepare(`UPDATE bookings SET package_name = ${name('package_name')} WHERE package_name LIKE '% · $%'`).run().changes;
  const pk2 = db.prepare(`UPDATE couples SET venue_package = ${name('venue_package')} WHERE venue_package LIKE '% · $%'`).run().changes;
  const pk3 = db.prepare(`UPDATE contracts SET package_name = ${name('package_name')} WHERE package_name LIKE '% · $%'`).run().changes;
  console.log(`[migrate] signed-agreement check-in: ${moved} booking(s) moved back to the setup date; package names cleaned: ${pk1 + pk2 + pk3}`);
});

// Fireworks: a $250 service charge, GST included, plus the couple's own
// fireworks budget (the owner, Nov 2026). The price itself is left as it is.
runOnce('fireworks-service-plus-budget-v1', () => {
  db.prepare(`UPDATE addons SET plus_budget = 1, price_includes_gst = 1,
      unit_label = COALESCE(unit_label, 'service charge incl. GST, plus your budget')
    WHERE LOWER(name) LIKE '%firework%'`).run();
});

// Day-of Coordination starts at $600 and is priced with each couple (the
// owner, Nov 2026).
runOnce('day-of-coordination-from-price-v1', () => {
  db.prepare("UPDATE addons SET price_from = 1 WHERE LOWER(name) LIKE '%coordinat%'").run();
});

// Couples whose details were only ever entered on their booking get them on
// their own record too (wedding date, package, guest count). Only empty
// fields are filled.
runOnce('couple-details-from-bookings-v1', () => {
  const { weddingDayOf } = require('./services/bookingSync');
  const latest = db.prepare('SELECT * FROM bookings WHERE couple_id = ? ORDER BY event_date DESC, id DESC');
  const set = db.prepare(`UPDATE couples SET wedding_date = COALESCE(wedding_date, ?), venue_package = COALESCE(venue_package, ?),
    guest_count = COALESCE(guest_count, ?) WHERE id = ?`);
  let n = 0;
  for (const c of db.prepare("SELECT id FROM couples WHERE wedding_date IS NULL OR venue_package IS NULL OR venue_package = '' OR guest_count IS NULL").all()) {
    const b = latest.get(c.id);
    if (!b) continue;
    set.run(weddingDayOf(b), b.package_name || null, b.guest_count || null, c.id);
    n++;
  }
  console.log(`[migrate] couple details filled from bookings: ${n}`);
});

// Website inquiries used to keep the guest count and requested stay only in
// the notes. Read them back from there (the latest answer wins), filling only
// empty fields.
runOnce('couple-details-from-website-notes-v1', () => {
  const last = (notes, label) => {
    const hits = [...notes.matchAll(new RegExp(`^${label}: (.+)$`, 'gm'))];
    return hits.length ? hits[hits.length - 1][1].trim() : '';
  };
  const count = (t) => { const n = (t.match(/\d+/g) || []).map(Number).filter(x => x > 0 && x <= 1000); return n.length ? Math.max(...n) : null; };
  const day = (t) => {
    let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!m) { m = t.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/); if (m) m = [m[0], m[3], m[2], m[1]]; }
    if (!m) return null;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCDate() === +m[3] && d.getUTCMonth() === +m[2] - 1 ? d.toISOString().slice(0, 10) : null;
  };
  const set = db.prepare(`UPDATE couples SET guest_count = COALESCE(guest_count, ?), checkin_date = COALESCE(checkin_date, ?),
    checkout_date = COALESCE(checkout_date, ?) WHERE id = ?`);
  let n = 0;
  for (const c of db.prepare("SELECT id, notes FROM couples WHERE notes LIKE '%Website %'").all()) {
    const guests = Math.max(count(last(c.notes, 'Ceremony & reception guests')) || 0, count(last(c.notes, 'Approximate total if over 80')) || 0)
      || count(last(c.notes, 'Total guests')) || count(last(c.notes, 'Guests'));
    const inDay = day(last(c.notes, 'Check-in date'));
    let outDay = day(last(c.notes, 'Check-out date'));
    if (inDay && outDay && outDay < inDay) outDay = null;
    if (!guests && !inDay) continue;
    set.run(guests || null, inDay, outDay, c.id);
    n++;
  }
  console.log(`[migrate] guest counts and requested stays read from website notes: ${n}`);
});

runOnce('seed-email-templates-v1', () => {
  const add = db.prepare('INSERT INTO email_templates (name, subject, body) VALUES (?, ?, ?)');
  [
    ['Check in', 'Checking in from Rustic Retreat', 'Hi {first_names}!\n\nJust checking in. Do you have any questions we can help with?\n\n{staff_name}\nRustic Retreat'],
    ['After a tour', 'Thank you for visiting Rustic Retreat', 'Hi {first_names},\n\nThanks so much for visiting Rustic Retreat! Let us know if you would like us to put together a proposal for your dates.\n\n{staff_name}'],
    ['Proposal ready', 'Your Rustic Retreat proposal', 'Hi {first_names},\n\nYour proposal is ready. Take a look when you have a moment and let us know if you have any questions.\n\n{staff_name}'],
    ['Contract ready to sign', 'Your rental agreement is ready to sign', 'Hi {first_names},\n\nYour rental agreement is ready to sign. Let us know if you have any questions before you do.\n\n{staff_name}'],
    ['Payment reminder', 'Your next payment for {wedding_date}', 'Hi {first_names},\n\nA friendly reminder that your next payment of {next_payment_amount} is due {next_payment_due}. You can send it by Interac e-Transfer to {etransfer_email}.\n\nThank you!\n{staff_name}'],
    ['Payment received', 'Payment received, thank you', 'Hi {first_names},\n\nWe have received your payment. Your remaining balance is {balance_owing}.\n\nThank you!\n{staff_name}'],
    ['Day-of timeline and Final Details Form', 'Your day-of timeline and Final Details Form', 'Hi {first_names},\n\nYour check-in on {check_in} is coming up. Please send us your day-of timeline together with the Final Details Form no later than 7 days before check-in.\n\n{staff_name}'],
    ['Final guest count', 'Final guest count for {wedding_date}', 'Hi {first_names},\n\nCould you confirm your final guest count for us?\n\n{staff_name}'],
  ].forEach(t => add.run(...t));
});

// Drawn from the rental agreement's own deadlines (Final Details Form and
// timeline 7 days before check-in, structures notice 5 days before, damage
// deposit at check-in, inspection within 48 hours of check-out). Applied by
// hand until the owner switches on automatic use.
runOnce('seed-task-template-v1', () => {
  const tpl = db.prepare(`INSERT INTO task_templates (name, description, auto_apply) VALUES (?, ?, 'none')`)
    .run('Booked wedding: venue checklist', 'The venue’s own to-dos for each booked wedding, timed from the rental agreement’s deadlines.').lastInsertRowid;
  const add = db.prepare(`INSERT INTO task_template_items (template_id, title, description, anchor, offset_days, priority, order_index) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  [
    ['Confirm the deposit arrived', 'Record it on Payments when it does.', 'booked', 7, 'high'],
    ['Send the Final Details Form and Power Requirements Form', 'Both are due back 7 days before check-in.', 'checkin', -30, 'high'],
    ['Collect Final Details Form, day-of timeline and power requirements', 'Due 7 days before check-in. Issue an overage invoice if guest, tent or RV counts went up.', 'checkin', -7, 'high'],
    ['Confirm temporary structures and their placement', 'Written notice of tents and other structures is due 5 days before check-in.', 'checkin', -5, 'medium'],
    ['Prepare the property', 'Trails, sound system, firewood and propane, cabins.', 'checkin', -2, 'high'],
    ['Collect the $1,000 damage deposit at check-in', null, 'checkin', 0, 'high'],
    ['Post-event inspection and damage deposit decision', 'Within 48 hours of check-out.', 'checkout', 1, 'high'],
    ['Send a thank-you and review request', null, 'checkout', 7, 'low'],
  ].forEach(([title, description, anchor, offset, priority], i) => add.run(tpl, title, description, anchor, offset, priority, i));
});

module.exports = db;
