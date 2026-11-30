# Project state — Rustic Retreat CRM

Running handoff document. **Update it when you change something structural, hit
a trap worth recording, or change the deployment.** It exists so a new session
does not rediscover the same landmines.

Last updated: 2026-11-27 · branch `main` (Railway deploys from it).
The owner-facing handoff (business rules, what was built when, open items) is
`HANDOFF.md` at the root of this repo; this file is the technical one.

---

## What this is

A wedding-venue CRM for Rustic Retreat (Alberta) with **contract e-signing built
in** — one app, one deploy, no third-party signing service.

Two repos exist. **`KrisWemet/e-sign` is empty** — one commit, a README. It never
held code. All signing lives in this repo; there is nothing to merge or
integrate. Its README now says so.

The public website's contact and booking-request forms post to the CRM
(`/api/inquire/website`, `/api/inquire/booking-request`); the CRM emails the
venue, and the site falls back to Formspree if the CRM is unreachable.

**The booking questionnaire is also sent from the CRM** ("Send booking
questionnaire" on a couple's page, Forms card). It is the same system form as
the website's booking-request page (`forms.system_key = 'booking-request'`,
questions in `BOOKING_QUESTIONS` in `services/forms.js`). Its wording, ten sections
and notes are the venue's own 2027 Booking Questionnaire (Word/PDF, 20 Aug
2026); the website page's extra questions are kept at the end, hidden from
couples on the CRM link. Change the wording there and bump `BOOKING_VERSION`:
the live form is then rewritten on boot, answers kept. Questions can carry a
section heading, intro and help line (`form_fields.section_title`,
`section_intro`, `help_text`); the staff form editor does not edit those.
The 2027 contract and Schedule A in `contract-templates/` were compared word
for word with the owner's .docx templates (19 Aug 2026) on 28 Nov 2026 and
match.

**The owner's flow skips the proposal:** tour → booking questionnaire →
contract. A new venue agreement fills in from the couple's latest
questionnaire (`services/bookingToContract.js`): address, partner 2's phone
and email, event type, check-in/check-out (`couples.checkin_date`/
`checkout_date` when there is no booking), and, filed as the couple's own,
on-site contacts, fireworks and planning interest and preferred contact (they
see and can change these when signing). The questionnaire's choice wording
differs from the agreement's; the mapping is in that file. When the last
partner signs, a couple with no booking or invoices gets a booking and the
standard payment schedule (`routes/contracts.js`). Proposals still work for
anyone who wants them. The agreement's setup/teardown times start at the
standard 8:00 AM / 8:00 PM (owner: how couples use their window is up to
them). On the questionnaire, check-in + package fills
check-out (`FormFields.jsx`, `utils/packageDates.js`). When a couple submits
it on their private link, `applyBookingQuestionnaire` (services/websiteInquiry.js)
fills their record: before they are booked their answers replace the date,
package, guests and requested stay (`couples.checkin_date`/`checkout_date`);
after that they only fill gaps. Website dates arrive day first (DD/MM/YYYY) and
are filed as ISO so the date boxes can show them.

**Live:** `https://crm.rusticretreatalberta.ca` (signing links on `sign.`), on Railway,
project `refreshing-analysis` (auto-generated name), service `rusticretreat-crm`.

---

## Where things stand

Working and verified end to end on the live deploy:

- Venue signs → partner 1 emailed → they sign → partner 2 emailed → they sign
  → contract marked signed, couple booked, booking created
- Email delivery through Resend (domain `rusticretreatalberta.ca`)
- Nightly database backups onto the Railway volume, downloadable from the UI
- Contracts list shows every signer, each opening their signature + audit trail

Not done / deliberately off:

- **Couple portal is ON in production** since 28 Nov 2026 (`ENABLE_COUPLE_PORTAL=1`,
  set at the owner's request). Couples who sign from now on get a setup link in
  the welcome email; already-booked couples get one when staff click Send portal
  link. Unset the variable to close it for everyone at once.
- **Demo couples are removed from the live database** by the one-time
  `remove-demo-couples-2026-09` migration in `db.js` (production only, matched
  by seeded email *and* names, so real records are untouched). Do **not** run
  `reset-data.js` on live: real couples and bookings are in there now and it
  deletes them all.

One-time data changes run through `runOnce(name, fn)` in `db.js`, recorded in
the `app_migrations` table so they apply exactly once per database. Prefer it
to a boot-time environment variable, which has to be remembered and unset.

**Payment schedule** — one source, `services/paymentSchedule.js`, matching
Section 4 of the signed agreement: 25% deposit, 25% at 180 days before
check-in, 50% balance at 90 days. Invoices, proposal acceptance, the proposal
printout and the proposal-derived contract all use it. A milestone that has
already passed at booking is due with the deposit.

**Prices by season** — `packages.season_prices` (JSON `{"2028": 7500}`) overrides
the default price for weddings in that year; `services/packagePricing.js` and
`client/src/utils/packagePrice.js`. Contract packets carry a `season` and a
contract for a wedding in another year is refused. The 2028 agreement is derived
from the 2027 one and differs only in its price table.
**Event planning, staff side (Nov 2026, built to match Planning Pod).** The
timeline, guest and vendor tables were portal-only, and the portal is off, so
nobody could use them. Each couple's page now has tabs (`?tab=` in the URL):

| Tab | What | Code |
| --- | --- | --- |
| Event plan | readiness list, venue notes, checklist apply, printable event order (BEO) | `services/eventOrder.js`, `routes/eventOrder.js` |
| Run of show | multi-day items (`timeline_events.day_date`), who/where/category, templates | `routes/timeline.js` |
| Guests | RSVP/meals/dietary/party, CSV import + export | `routes/guests.js` |
| Floor plans | drag-and-drop plan, seating on `guests.seat_plan_id/seat_table`, venue layouts | `routes/floorplans.js`, `services/floorPlan.js` |
| Vendors | couple's vendors with arrival time, add from the directory | `routes/vendors.js`, `routes/vendorDirectory.js` |
| Files & notes | files in `couple_files` (DB, like contract files), dated `couple_notes` | `routes/coupleFiles.js`, `routes/notes.js` |

Venue-wide: vendor directory (Vendors page), checklist templates timed from
check-in/check-out/booked/inquiry (`services/taskTemplates.js`; Tasks →
Checklists), email templates with `{placeholders}` (`services/mergeFields.js`;
Settings, used in Messages), a private iCal feed (`services/icsFeed.js`;
Settings → Calendar sync) and a Reports page with CSVs (`routes/reports.js`).
The research behind it is `docs/planning-pod-features.md` (public sources
only: planningpod.com is blocked from the sandbox); the gap list is in HANDOFF.md.

**Final Details Form (Nov 2026, agreement Section 2.3).** Table `final_details`
(one row per couple), pricing in `services/finalDetails.js`, routes in
`routes/finalDetails.js` (`/api/final-details`), couple page
`client/src/pages/FinalDetails.jsx` at `/final-details/:token`, staff card
`components/planning/FinalDetailsCard.jsx` on the Event plan tab, shared fields
`components/FinalDetailsFields.jsx`, rates editor in Settings. Rules: 80 guests
included, $25 each over, cap 100; 60 campers, no per-person fee; 12 tents and 8
RVs included, $25 / $35 per extra per night, RV cap 15; every 3 unused tent
slots add one included RV; due 7 days before check-in; locked at submission;
venue approves → one overage invoice due on the deadline (today if past).
Rates live in `app_settings.final_details_rates` and default to the agreement.
**GST 5% on overages is an assumption**, not in the agreement; it is a setting.
Extras are add-ons with `addons.on_final_form = 1` (default; the seeded
"Extra Guest" add-on is turned off by a `runOnce`). Prices are computed only on
the server; a submitted form stores its quote, rates included, so later rate
changes never reprice it. Only an admin can reopen, never once the overage
invoice is paid; reopening deletes the unpaid invoice and logs the old record.
The link token is 48 hex chars, lasts 120 days, and a new link retires the old.

**Damage deposit (Nov 2026, agreement Section 4.2).** Table `damage_deposits`
(one per couple), rules in `services/damageDeposit.js`, routes
`routes/damageDeposits.js` (`/api/damage-deposits`), card
`components/planning/DamageDepositCard.jsx` on the Event plan tab, panel
`components/DamageDepositsPanel.jsx` on Payments. Steps: received (amount
defaults to the signed agreement's `damage_deposit` field, else $1,000) →
inspection with deductions (agreement categories only, a description each, tree
≥ $500 each) → refund (worked out, never typed) or kept. **It is deliberately
not an invoice**: a refundable deposit is not income, and every invoice is
counted as GST-included revenue in Reports. Only charges *beyond* the deposit
become an invoice, by a staff click, once. Admin "undo last step" is logged
with the old record and refuses to delete a paid excess invoice. Reminders
(`actionList`) feed the dashboard and the 7 am email: collect at check-in this
week, inspect after check-out (overdue after 48 hours), refund to send. A stay
with nothing recorded is only chased for 14 days after check-out, so weddings
from before this existed do not flood the list; a deposit actually received is
chased until it is closed.

**Add-on price kinds (Nov 2026, the owner's fireworks and coordination).**
Three add-on flags, all on the Packages page:
- `price_includes_gst`: the price is the final price. It is split with
  `extras.splitGstIncluded` (net rounded, GST = the rest), so $250 bills as
  $238.10 + $11.90 and always adds back exactly. A plain-price × 1.05 would
  give $250.01.
- `plus_budget`: the couple also gives a budget, billed as its own line with
  `invoice_items.gst_free = 1` and no GST, because the supplier's GST is already
  inside it. `withGstLine` and `finalDetails.compute` charge GST only on ordinary
  lines, plus the GST inside GST-included lines.
- `price_from`: a starting price (Day-of Coordination, from $600). It is kept off
  the Final Details Form, so nobody is charged the starting price automatically;
  staff type the agreed price on Extras or the proposal.

The runOnce `fireworks-service-plus-budget-v1` flagged fireworks, and
`day-of-coordination-from-price-v1` flagged coordination. Fireworks are
hidden from the proposal quick-add buttons: one GST on the proposal subtotal
cannot make a GST-included $250 come out exact, and the budget isn't known
then. The payments report takes an itemised invoice's GST from its GST line
(5/105 only for invoices without lines), so a fireworks budget isn't counted
as GST. **Trap:** the public Final Details route maps `offered` and `values`
to a short list of fields. A new add-on field must be added there too, or the
couple's page silently loses it; staff screens and API tests won't notice.

**Extras and itemised invoices (Nov 2026).** Add-ons gained `unit_label`,
`season_prices` (same shape and validation as packages, `services/packagePricing.js`)
and `price_placeholder`. The runOnce `extras-list-2027` added Propane tank,
Extra firewood, Signage, Linen laundry fee and Décor consumables with
**placeholder prices** (the owner has not set 2027 prices). It also re-adds
Day-of Coordination (agreement 5.4: price "not fixed") only when no add-on name
contains "coordinat", so an owner's renamed or edited one is never duplicated. A placeholder add-on
is never offered on the Final Details Form and cannot be billed unless staff type
the line's price; saving a new price clears the flag (the client unticks it as
soon as a price is typed). New table `invoice_items`: an invoice's `amount` stays
the total (GST included), lines are the breakdown, and `PUT /api/invoices/:id`
refuses an amount change on an itemised invoice. `services/extras.js` owns
`createItemisedInvoice`, pricing and line validation; `routes/extras.js`
(`/api/extras/couple/:id`) bills extras as a **separate** invoice (lines + GST),
never touching the signed schedule. The Final Details overage invoice and the
damage-deposit excess invoice are itemised too. Lines show on Payments, in
receipts and reminders, on the printed statement, and (catalog extras only, no
prices on the vendor copy) on the event order. Add-on prices are before GST.

**Forgot password (Nov 2026).** `/forgot-password` → `POST /api/auth/forgot-password`
(5 per 15 min per IP). Same reply whether or not the address has a login; the
email is not awaited, so a real address does not answer more slowly. It reuses
the invite machinery: a `user_invites` row with `user_id` set, `created_by`
NULL, expiring in 2 hours, opened at `/signup/:token`. Asking again replaces
the previous unused reset link for that login.

- **SMS / unified inbox** — code exists (`services/sms.js`, `routes/sms.js`) but is off: no provider keys are set. See below.
- **Vercel** — the original target, deferred. See below.

---

## The traps — read this before changing anything

These all cost real debugging time. Most were invisible in testing because the
API was fine and only the browser told the truth.

### Anything a couple touches must be publicly reachable — twice over

A signing link goes to someone with no login and no cookie. Two separate layers
blocked that, and each one looked fine to staff because *their* browser was
already authenticated:

1. **The React route guard** (`client/src/contexts/AuthContext.jsx`) redirected
   anything that was not a portal route or the login page. `/sign/:token` hit it
   and bounced couples to the staff login. Fixed with an explicit
   `PUBLIC_ROUTES` list. A new public page must be added there.
2. **The preview gate** (`server/index.js`) 404s every path without the
   `crm_gate` cookie. It exempted only the healthcheck and the Stripe webhook,
   so signing links answered `"Not found"`. Fixed with `PUBLIC_PATHS`. **This
   must include `/assets/` too** — these pages are served by the SPA shell, so
   blocking the bundle gives a blank screen rather than an error.

**Test any couple-facing change in a browser with no cookie and no session.**
Curling the API proves nothing; the API was correct throughout both bugs.

The same applies to **staff sign-up links** (`/signup/:token`, API
`/api/auth/invite/:token`): the person opening one has no login and no gate
cookie yet, so both paths are on both lists. Likewise `/forgot-password` (+ its
API) and the **Final Details Form** (`/final-details/`, API
`/api/final-details/public/`). Verified 2026-11-27 with the gate on, in a
browser with no cookie.

### The venue Gmail is read by the CRM (services/gmail.js)

Owner, Nov 2026: track rusticretreatalberta@gmail.com so the CRM knows
correspondence happened. An admin connects it from Settings → Venue Gmail
(Google OAuth, scope `gmail.readonly`, refresh token in `gmail_account` on the
volume DB). Needs `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` in Railway and
the redirect URI `https://crm.rusticretreatalberta.ca/api/gmail/callback`
registered in Google Cloud. The return address is built from the address staff
clicked Connect on, **not BASE_URL**, which is the signing address (`sign.`):
using BASE_URL gave Google's redirect_uri_mismatch on the first live try.
`GMAIL_REDIRECT_BASE` overrides it.
Requests are spaced ~60 ms apart and a Google "slow down" (429, or 403
naming a rate/quota limit) waits 5 s, 20 s, 60 s and retries: the first live
check read 60 days flat out and got "Quota exceeded … Units per minute per
user". Every finished check logs `[gmail] checked: …`, so the Railway log
shows whether checks are working.
An email's `sent_at` is Gmail's internalDate but never later than when the CRM
saved it: the owner's first test (sent 8:15 AM) came back stamped 9:15, most
likely from a device still on Alberta's old daylight-saving rules (Alberta
is UTC-6 all year from 2026). The boot step clamps old rows the same way.
The OAuth app must be **In production** (unverified is fine for the venue's
own account): in Testing, Google expires the refresh token after 7 days and
the checks start failing with invalid_grant.

Every 5 minutes (`startPolling`, not in tests) it lists mail `after:` the last
check less an hour (first check: 60 days), reads headers only, and fetches in
full only mail to/from a couple's `email` or `partner2_email`. Saved to
`couple_emails` (full text, owner chose that). The CRM's own notifications
(from SMTP_FROM, Reply-To the couple) are skipped; forwards named
"X via Rustic Retreat" count as the couple's. A venue email to a couple, sent
after they became a couple in the CRM, sets `contacted_at` and completes open
tasks titled `Follow up on%`. A couple's latest email unanswered for 24h shows
in `awaitingReply` (dashboard Needs Attention, morning email) until a reply or
"No reply needed" (`couples.email_handled_at`). `/api/gmail/callback` is in
PUBLIC_PATHS (Google redirects with no token; the one-time state protects it).

### Spelling: "inquiry", never "enquiry" (Canadian English)

Owner, Nov 2026. All visible text says inquiry/inquired. A few stored codes
still spell it the old way on purpose, because live rows and the website use
them: the form key `website-enquiry`, the checklist value `on_enquiry`, the
checklist date anchor `enquiry` (all in SQLite CHECKs or saved rows), and the
website's `VITE_CRM_ENQUIRY_BASE`. Don't rename those without a migration.
Text already saved before the change (old notes, task titles, checklist
names) keeps its wording.

### The couple portal is the couple's: staff can look, not change

Owner, Nov 2026: "The venue doesn't need control over anything. The couples
portal is for the couple to have a place they can easily set up their
wedding." So the couple's **budget (items and total), planning checklist,
guest list, vendors, weekend schedule and plans & notes** are written only
with a couple login. Staff GET routes still work (the couple's page shows them
read-only, the event order prints them), but staff writes get
`403 { view_only: true }` from `coupleOnly` / `staffViewOnly` in
`middleware/auth.js`. That includes applying a run-of-show template, the
vendor directory's "assign to couple", staff guest import (now
`POST /api/guests/portal/import` for the couple) and `budget_total` on the
staff couple Edit form (ignored). Schedule items the venue locked before this
stay locked for the couple. What staff still own: the couple's contact record,
venue notes, floor plans and seating, forms the venue sends, the Final Details
Form, contracts, payments, messages. Do not reintroduce a staff edit path to
portal content without the owner asking.

### Staff sign-up is invite-only, on purpose

There is no open "create an account" page. The CRM is publicly reachable, so one
would let anyone give themselves a login. Instead the admin uses **Settings →
Invite to sign up**: it creates a one-time link (7 days, `user_invites` table,
only a SHA-256 of the token stored) and optionally emails it. The person picks
their own password and is signed straight in. The link is built from
`BASE_URL`, like signing links.

### The CRM issues two different contracts, and they contradict each other

**Unresolved — the owner is supplying the real contract text.** Until then, do
not treat either document as authoritative.

Staff can produce a contract two ways, and the two produce materially different
agreements for the same venue:

| | New Contract button | Generate from a proposal |
| --- | --- | --- |
| Where | `client/src/pages/admin/Contracts.jsx` `DEFAULT_TERMS` | `server/routes/contracts.js` `from-proposal` |
| Cancel 120 days out | deposit only | 50% of total |
| GST | not mentioned | itemised, 5% |
| Payment schedule | referred to, absent | real dates |
| Force majeure | absent | present |
| Guest cap | none | 80 |
| Fire bans | fireworks promised outright | subject to Alberta restrictions |
| Generators off 10 PM | present | absent |

On a $7,350 booking the cancellation row alone is a $3,675 difference decided by
which button staff happened to click. Neither matches how the venue actually
invoices (25% / 25% at 90 days / 50% at 30 days). `DEFAULT_TERMS` also has an
overlap at exactly 60 days between its 50% and 100% cancellation bands, which
reads against the venue as the drafter.

`contracts` has **no end-date column**, so a manually written contract cannot
state which days a multi-day package covers — while its clause 1 refers to "the
first day" and "the final day". `proposals` does have `end_date`; the
proposal-derived contract prints it into the body but the contract row drops it.

**When the real contract text arrives, both paths must render the same document.**

### Anything printed into a signed document is a promise

The contract told couples to e-transfer to `info@rusticretreat.com` and the
portal payment page said `payments@rusticretreat.com` — two different addresses,
both on a domain the venue does not send email from. Either one sends a couple's
deposit to a mailbox nobody reads.

The address now lives in `server/venue.js` and is served to the portal through
`GET /api/payments/config`, so the contract and the portal cannot drift apart.
Override with `ETRANSFER_EMAIL`.

The confirmed recipient is **`rusticretreatalberta@gmail.com`** — a Gmail
address, deliberately *not* on `rusticretreatalberta.ca`. That domain sends the
venue's email; the e-Transfer account is registered to the Gmail. Do not
"tidy" it to match the sending domain.

The same contract also directed payment "online through the client portal" while
the portal is switched off. It now only says that when `ENABLE_COUPLE_PORTAL` is
set. Check any couple-facing sentence against what is actually turned on.

### SQLite integers are not booleans in JSX

`inv.paid` comes back as `0`, and React renders `{inv.paid && <x/>}` as a literal
"0" on the page. A stray zero sat under every unpaid invoice on the couple's
payment page and the admin one. Guard integer flags with `!!`. Three more sites
still do this with `guest_count`, harmless only because a guest count of zero
does not occur in practice.

### Persistence: everything must live on the volume

Railway replaces the application directory on every deploy. Two things were
being written there:

- **The database.** `server/db.js` now refuses to boot in production if
  `DB_PATH` is inside the app directory, *or* if it is not inside
  `RAILWAY_VOLUME_MOUNT_PATH` when running on Railway. A failed deploy is
  recoverable; an erased ledger is not.
- **The JWT secret.** It was written to `server/.jwt-secret`, so every deploy
  generated a new key and logged out every user, staff and couple alike. It now
  lives beside the database (`server/middleware/auth.js`), and adopts a secret
  from the old location once so upgrading does not log everyone out.

If you add anything else that persists, put it next to `DB_PATH`.

### Backups must use the SQLite backup API, never a file copy

The database runs in WAL mode. A `cp` of the `.db` file while the app is running
produced a database that **could not be opened at all** — verified. `db.backup()`
is used instead (`server/services/backup.js`). If you ever wire external backup
tooling, have it call `POST /api/backup`, not copy the file.

Backups sit on the same volume as the database, so they cover a bad import or an
accidental delete but **not** losing the volume. Off-site means downloading one.

### Email must report whether it actually sent

`server/services/email.js` `send()` returns `{ delivered, error }` and never
throws. It used to swallow failures, so the CRM told staff a couple had been
emailed their signing link when nothing had left the server.

- Signing-link sends **must** check the result and surface failure.
- Incidental notifications may ignore it — a failed courtesy email must not roll
  back a signature already recorded.

Resend's HTTP API is preferred over SMTP because hosted platforms block SMTP
ports. `RESEND_API_URL` is overridable so the send path can be tested against a
local stub.

### 401 vs 403 is load-bearing

`server/middleware/auth.js` returns **401** for an unusable token and **403** for
a valid session lacking permission. The client ends the session on 401 only.
Conflating them either strands a signed-out user on a dashboard whose every
request fails, or logs out a staff member who merely hit an admin-only route.

### The UI must not trust data it fetched once

Couples sign from their own phones. The contracts list fetched on mount and
never again, so a fully executed contract kept showing "Sent" — and a stale
status is indistinguishable from a current one. It now refreshes on tab focus,
visibility change, and a slow interval. Apply the same thinking to any screen
showing state that changes off-screen.

### Requiring a field means providing somewhere to enter it

Partner 2's email became required for signing, but the public inquiry form never
collects one and the client detail page had no field — so every couple arriving
through the website could never be given a contract, with nowhere to fix it.
When you make something required, check every path that creates the record.

### Template-backed contracts (the real venue agreement)

The venue's actual contract is a 15-page rental agreement plus a mandatory
6-page Schedule A. Both are transcribed into `server/contract-templates/` as
structured block lists — wording verbatim from the owner's PDFs, structure ours.
`schema.md` in that folder is the block reference.

```
contract-templates/rental-agreement-2027.js   13 sections, 12 initials blocks,
                                              11 venue fields, 22 client fields
contract-templates/schedule-a-2027.js         14 sections, rules only, no fields
services/contractTemplate.js                  packets, values, initials, schedule
services/contractRender.js                    → static HTML for the printed record
client/src/components/ContractDocument.jsx    → React for prep + signing
```

**A packet is what gets signed.** Section 12.1 of the rental agreement makes the
booking incomplete until Schedule A is signed too, so the two never travel
separately: one link, one ceremony, both documents, and a consent statement that
names both by title. Sending them apart would recreate by hand the half-executed
booking that clause exists to prevent.

**Who fills in what.** The venue supplies Section 1's Client Details — both
names, both emails, phone and postal address — because the contract cannot be
sent without knowing where to send it, and `sign-venue` already refuses to lock
one until both partners' addresses are on file. Asking the couple for them was
circular. Names and emails are required; phone and address are not, so a missing
postal code can never block a booking. The couple fills in their on-site
contacts and their five choices, and initials.

Those fields are **prefilled from the couple record** at creation and **written
back to it** on save, so the contract is the place staff edit and the couple
record follows. They must not drift: signing links go to the couple record while
the contract prints its own copy, so a disagreement means the document names one
address and the email goes to another. `couples.email` is UNIQUE (it is the
portal login), so a collision is surfaced as a warning on the prep screen rather
than silently dropped.

**Two locks, not one.** `locked_at` freezes the terms and the venue's fields when
the venue signs. `client_fields_locked_at` freezes the couple's answers when
Client 1 submits, so Client 2 initials and signs the same document rather than
one still moving. Client 2 gets a read-only view; if something is wrong the
contract has to be reissued, which is the correct outcome.

**The venue cannot sign an incomplete contract.** Signing is one-way, so a blank
required field would be blank forever on a document the couple is then bound by.
`POST /:id/sign-venue` refuses and names what is missing.

**No bulk initials.** Twelve clauses, each initialled by its own click, each row
carrying its own timestamp, IP and user agent. The point of separate initials is
separate acknowledgment; an "initial everything" button would defeat it. The
signing page compensates with a progress counter and a jump-to-next control
instead.

**Two renderers, one vocabulary.** `contractRender.js` produces the static
printed record; `ContractDocument.jsx` produces the interactive one. They are
deliberately separate — the printed record must not depend on a bundle running —
but **adding a block type means editing both**. That is the one place in this
feature where a change has to be made twice.

Free-text contracts still work unchanged: `template_key IS NULL` keeps the old
renderer and the old flow, so already-executed agreements print as they always
did.

### Print stylesheets: `@media print` goes last, with `!important`

The printable contract and proposal both carry a red toolbar marked `.noprint`.
It **printed onto the page anyway** — the venue's signed business record came out
with a "Save as PDF / Print" button on it. Neither rule was wrong: `.noprint`
inside `@media print` and `.bar { display:flex }` have identical specificity
(0,1,0), and `.bar` was written *later* in the stylesheet, so source order gave
it the win. A media query grants no extra weight.

Both files now put the `@media print` block at the **end** of the stylesheet and
use `display: none !important`. Verify with Playwright's `emulateMedia({media:
'print'})` and read the *computed* style — `isVisible()` on a screen-media page
tells you nothing about what lands on paper.

### The Railway build silently skips devDependencies

`NODE_ENV=production` is set as a Railway variable, so Nixpacks passes
`NPM_CONFIG_PRODUCTION=true` into the build and `npm install` installs **only
production dependencies**. `vite` is a devDependency, so the client build dies
with `sh: 1: vite: not found` and the whole deploy fails. It happened twice on
2026-08-20 (14:16 and 14:21).

The dangerous part is what a failed build looks like from outside: **nothing**.
Railway keeps serving the previous deployment, so the site stays up and the
commit simply never ships. If a change seems not to have taken effect, check
the deploy status before re-reading the code.

`railway.json` now pins `npm install --include=dev --prefix client`, which
overrides the inherited setting. Reproduced and verified locally:

```bash
NODE_ENV=production NPM_CONFIG_PRODUCTION=true npm install --prefix client
#   → added 40 packages, no vite            (matches the failed build exactly)
NODE_ENV=production NPM_CONFIG_PRODUCTION=true npm install --include=dev --prefix client
#   → added 160 packages, vite present, build succeeds
```

### Deploys have a real outage window, because of the volume

A Railway volume attaches to one container at a time, so the old container must
stop before the new one starts — every deploy is a brief total outage where the
edge answers **502**. The logs show it as `Stopping Container` on the old
deployment one second before `Starting Container` on the new one.

Do not read a 502 during a deploy as a crash. Check the deploy log first: a
crash shows the process exiting and restarting, whereas a switchover shows a
clean `SIGTERM` and a single handover.

### An async route handler without try/catch kills the whole server

Express 4 does not catch a rejected `async` handler. The rejection escapes to
the process and Node treats an unhandled rejection as fatal, so **one failed
email inside one request takes the entire CRM offline** and every page answers
502 until the platform restarts it. `POST /api/proposals/:id/send` did exactly
this.

Proven, not assumed: a minimal Express app with one rejecting async route
answers 200, then 000 — process gone — after a single request to it.

`index.js` now installs `unhandledRejection` and `uncaughtException` guards that
log under `[FATAL-GUARD]` and keep serving. They are a net, not a licence:
**every async handler still needs its own try/catch.** Audit with

```bash
grep -n "async (req, res)" server/routes/*.js   # then check each has try {
```

**Reading a 502:** it is never a route or auth problem — those are 404 and
401/403. 502 means nothing was listening. `GET /api/health` reports
`uptime_seconds`; if it keeps resetting to a few seconds, the process is
crash-looping.

### Form controls: the shared components own the ids

`components/ui/Input.jsx` (Input, Textarea, Select) generates an id per instance
with `useId` and points its `<label>` at it. Nearly every admin form is built
from these, so the missing `htmlFor`/`id` there was on its own responsible for
most of the browser's form issues across the app.

**Use the shared components.** A raw `<input className="input">` under a bare
`<label className="label">` is the pattern that caused this, and it is still
easy to reintroduce. If a control genuinely has no visible label — a search box,
a filter dropdown — give it an explicit `id`, `name` and `aria-label`.

Audit the whole app with `scratchpad/a11yfull.js`: it visits all 16 admin pages,
opens each one's create modal, and counts controls with no id/name, controls
with no accessible name, and labels pointing at nothing. It should report 0.
`pub-a11y.js` does the same for /login, /inquire and /portal/login.

### Never load a webfont with a CSS `@import`

`client/src/index.css` opened with
`@import url('https://fonts.googleapis.com/css2?family=Inter…')`. That is the
worst possible place for it: the browser fetches the bundled stylesheet, parses
it, *then* discovers the import and fetches Google Fonts — and paints nothing
until that finishes. With Google Fonts unreachable, **every page in the CRM took
12.7 seconds to appear**, uniformly, because it was a network timeout rather
than work.

Measured before and after over twelve pages: **12,700 ms → ~22 ms** to
navigation, ~60 ms to visible content.

The font now loads from `index.html` with `media="print"` and an `onload` that
promotes it, so it never blocks first paint. If Google Fonts is slow, blocked by
an extension, or down, the app renders instantly in the fallback stack and
simply keeps the system font. Do not move it back into the CSS.

### Network failures are handled centrally, not per page

`getAdminAxios`/`getCoupleAxios` set a **20-second timeout** and an interceptor
that toasts once (deduplicated by id) when a request comes back with no response
at all — timed out, DNS failed, server down. A 4xx/5xx still belongs to the
calling page.

Before this, every page fetched on mount with `.finally()` and no `.catch()`, so
an unreachable server produced one uncaught rejection per page and a loading
spinner that never resolved. Seventeen pages had it.

**Reading a hang:** if a *static* file such as `/favicon.svg` also times out, the
problem is not any endpoint — the server or the network path is at fault, not a
query. This app's tables are tiny (single-digit couples and contracts), so a
slow query is never the explanation.

### Do not `SELECT c.*` for a list endpoint

`GET /api/contracts` returned whole rows, which meant every contract's
`signature_data` — a base64 PNG each — plus the full contract text and audit
trail, none of which the table renders. 27 KB of signature images per request,
re-fetched every sixty seconds by the page's refresh timer, growing with every
contract signed. **44 KB → 6.6 KB** by naming the columns. The detail modals
fetch the full row when they open.

### Never pass `getAdminAxios()` as a prop

`getAdminAxios()` builds a **new axios instance on every call**. Passing
`api={getAdminAxios()}` therefore hands the child a different object on every
render of the parent, and any effect listing `api` in its dependencies re-runs
constantly.

That destroyed the venue's work on the contract prep form: the effect reloaded
the template and called `setValues()`, wiping whatever was being typed. The
Contracts page re-renders on a 60-second timer and on every window focus, so
filling the form in was close to impossible — and each reload added more console
errors, which is what the "issue count keeps climbing" report was.

Components take the client from `useAuth()` and hold it in a `useRef`, and
effects key on a **primitive** (`contract?.id`), never on an object. The
contracts page also suspends its background refresh entirely while the prep
modal is open.

### A modal closing is not the same as its children not rendering

Closing the prep screen set `prepContract` to null while the modal still held the
loaded contract data, and its body read `contract.title`. The whole Contracts
page went white. `Modal` returns null when closed, which feels like protection
and is not: React evaluates a component's children before Modal ever decides
whether to render them. Clear the loaded data when the subject goes away, and
guard the body on the subject as well as on the data.

This was the third change in this project that was correct at the API and broken
in the browser. Curl proves nothing here.

### Never put a backtick inside HTML that lives in a template literal

While fixing the above I wrote a CSS comment containing `` `.noprint` ``. Those
backticks closed the surrounding JS template literal, and both print routes
started returning 500 (`esc(...).noprint is not a function`). The file still
*parsed* — `node -e "require('./routes/contracts.js')"` passed happily — because
the result was syntactically valid JavaScript, just nonsense. A parse check is
not a smoke test; fetch the route.

### `better-sqlite3` and Node 22

Version 9 has no Node 22 prebuilt binary and falls back to compiling with
node-gyp, which needs Python that the build image lacks. Pinned to **12.11.1**.
Do not blindly upgrade: **13.x also has no Node 22 binary** and reintroduces the
identical build failure. Verify the release asset exists before bumping.

### Alberta's clock comes from the tz database, and it changed in 2026

tzdata **2026c** (bundled from Node 22.23) keeps `America/Edmonton` on UTC-6
all year; older releases still switch to MST (UTC-7) in winter. The scheduler
asks Intl for Alberta time, so it follows whatever the running Node ships.
Never hard-code an Alberta offset, in code or in tests. A test that did broke CI
on 2 Oct 2026.

### Staff emails are case-insensitive, passwords are not

Logins are stored lowercased; sign-in matches `LOWER(email)` after trimming.
Before 2 Oct 2026 it matched exactly, so the owner's login was rejected for
a capital letter.

### Every path that books a date goes through `services/bookingRules.js`

Bookings are created in three places: staff saving a booking
(`routes/bookings.js`), a couple accepting a proposal online
(`routes/proposals.js`), and the final contract signature
(`routes/contracts.js`). Before the rules module, none of them checked
availability, so two couples holding proposals for the same weekend could both
click Accept and both be booked, each with a deposit invoice.

`assertBookable()` enforces the one-wedding-at-a-time calendar (dates plus the
following reset day, owner-blocked dates, cancelled couples ignored), the
package windows (3-Day Friday–Sunday; 5-Day Wed–Sun, Thu–Mon or Fri–Tue), the
retired 2-Day package and the 100-guest reception cap. Call it **inside the same
`db.transaction()` as the insert** — better-sqlite3 serialises transactions, so
that is what makes two simultaneous accepts safe. A new booking path must call it
too, and `server/test/bookingRules.test.js` should gain a case for it.

Edits only re-check what they change, so bookings made before a rule existed
stay editable. The public accept message never names the couple holding the
date; staff messages do. Contracts are checked when the venue countersigns,
excluding the couple's own booking, because the final signature is too late to
refuse. Run the tests with `npm test --prefix server`.

### Proposal validity is an Alberta calendar day

`valid_until` means "valid through that day". The public proposal page used to
compare `new Date(valid_until)` — UTC midnight at the *start* of the day, 6 pm
Alberta time the evening before — and wrote `status='expired'`, so links died
about 30 hours early while the accept handler and the 3 am job disagreed.
Compare the string with `albertaToday()` (`services/schedule.js`), everywhere.

### Floor plans have two renderers, like contracts

The editor (`client/.../planning/FloorPlanEditor.jsx`) draws in React; the
printed plan and the event order use the server's SVG (`services/floorPlan.js`)
so a printout never depends on a bundle. Element sizes, labels and shapes come
from the server (`GET /api/floorplans/element-types`), but the drawing code and
the layer order (areas → floors → tables → labels, so a table on the dance
floor stays clickable) exist in both. **A new element type means editing both.**
Seats live on the guest; saving a plan without a table unseats its guests.

### Checklists apply from every inquiry and booking path

`autoApply(coupleId, 'on_booking' | 'on_enquiry')` is called after proposal
acceptance, the final contract signature (not on a date clash), staff saving a
booking, the website forms, `/inquire`, and staff Add Couple. It never throws.
A new path that books or creates an inquiry must call it too. Tasks remember
`template_item_id`, which is how applying twice adds nothing. Checklists remind
staff only — the owner's rule is "remind me, not them".

### A hidden label inside a scrolling table can scroll the whole page

`sr-only` is `position: absolute`. Inside an `overflow-x-auto` card with no
positioned ancestor it escapes the card and widened the page by 104 px on a
phone. Give such a card `relative`. The phone check in the verification script
compares `scrollWidth` with `clientWidth` on every page.

### CSV exports: formula guard and BOM

`services/planning.js` `csvCell` prefixes `'` to anything starting with `= + - @`
(a guest named `=HYPERLINK(...)` must stay text) and `sendCsv` adds a UTF-8 BOM
so Excel keeps accents. `fetch().text()` strips the BOM, so tests check bytes.

### Public pages under /portal/ need the guard exemption too

The React route guard sends any `/portal/...` path without a couple session to
`/portal/login`. The portal setup link (`/portal/setup/:token`) lives under
`/portal/` but is opened by someone with no login, so the guard now skips
`PUBLIC_ROUTES` for portal paths as well. Found only by opening the emailed link
in a fresh browser: the API answered 200 throughout.

### The couple portal is one switch

`ENABLE_COUPLE_PORTAL=1` turns it on. With it off, couple sign-in returns 403,
`authenticateCouple` rejects every couple token (even one issued earlier), and
staff can't send portal links. Each couple request also checks that the couple
still has a password, so "Withdraw access" signs them out immediately. Couples
get in only through a one-time setup link (`portal_invites`, SHA-256 of the
token stored, 14 days; 1 day for a reset). Signing no longer generates or shows
a password; when the portal is on and the couple has no login, the signed-
contract email carries the setup link. Files
reach the portal only when staff tick "Couple can see" (`couple_files.shared_with_couple`).
Portal payments go through the invoice pay links, so the card fee is applied the
same way everywhere. The portal needs `CRM_PUBLIC=1` (live today): its API
calls are not on `PUBLIC_PATHS`, so a preview gate would block couples.

### The run of show is one plan, shared with the couple

Couples edit the same `timeline_events` rows staff see (`POST /api/timeline/portal`,
`PUT`/`DELETE /api/timeline/:id` with a couple token, own couple only). Two
columns carry the rules: `added_by` ('couple', a staff name, or null for older
rows) and `locked`. A locked item is refused to a couple (403, "Rustic Retreat
has set this one"), and only staff can set or clear `locked` (a couple's
`locked` in a body is ignored). Every couple add, change or removal is logged to
`activity_log` (`schedule.couple_change`), which shows in the Overview tab's
History. Save as template skips `added_by = 'couple'` and keeps locks; Apply
template with Replace deletes only rows not added by the couple. If you add a
new way to bulk-delete a schedule, keep the couple's rows.

The couple's plans and notes are `couples.couple_plan_notes` (+ `_updated_at`,
`_updated_by`), edited from `/portal/weekend` and the Event plan tab through one
component (`components/PlanNotes.jsx`). Saves send `base_updated_at`; if the
other side saved since, the server returns 409 with their version and nothing
is overwritten. They print on the event order. `/api/portal/weekend` is the
couple's snapshot (stay, guests: Final Details counts once submitted, else the
booking estimate; schedule; vendors; extras ordered from `invoice_items`).

### Couples contact the venue directly

Couples can email Rustic Retreat or text their coordinator. Old portal Messages
links return to the dashboard, and the API refuses new portal posts from both
sides. Staff can email clients from the client record, and their replies go to
the venue inbox. Historical portal posts remain in the staff thread. The 7 AM
summary flags unread SMS when available and unanswered Gmail correspondence.

### Final Details prices come from the server only

The couple's page and the staff "fill it in" panel never price anything
themselves: they call `/quote`, which runs `services/finalDetails.js compute()`.
Keep it that way, or the couple and the venue can see different totals. The
event order prints the submitted counts (vendor copy without prices).

### The calendar feed is public by token

`/api/calendar/feed/<token>.ics` is on `PUBLIC_PATHS` (calendar apps send no
cookies). The token is in `app_settings` (now created unconditionally in
`db.js`); off until an admin turns it on; "Make a new address" retires the old.

---

## Architecture notes

```
client/    React 18 + Vite + Tailwind SPA (admin, couple portal, public signing)
server/    Express 4 + better-sqlite3 (synchronous)
  routes/    one module per resource; contracts.js holds the signing chain
  services/  email, backup, paymentReminder, leadNurture
  db.js      schema, additive migrations, seed data
```

### The signing chain

`contract_signers` — one row per signer, `sign_order` 1 venue → 2 partner1 →
3 partner2. Each row has its own token, status and audit fields.

- A token is **only issued when it is that person's turn**, so a later signer's
  link does not exist yet rather than existing and being refused.
- Order is enforced on read *and* write, so a replayed POST cannot jump ahead.
- **The venue signing sets `contracts.locked_at`** and the edit endpoint refuses
  all changes from then on. This is the point of signing first — the couple must
  be signing the document the venue committed to.
- A contract becomes `signed` only when nobody is left. Until then no booking is
  created and the couple is not marked booked — none of that should fire off a
  half-signed agreement.
- **The agreement's dates are not the booking's dates.** The template's
  `event_date` is the wedding day (mirrored to `contracts.wedding_date`);
  check-in and check-out are `setup_date` and `teardown_date`. A booking's
  `event_date` is check-in. Until Nov 2026 the final signature copied the
  wedding day into the booking, moving every weekend check-in from Friday to
  Saturday (one night short, Friday shown as free, Final Details due a day
  late). Use `stayFromContract()` in `routes/contracts.js` for anything that
  turns a contract into a booking. Packages are stored by name
  (`tpl.packageName`, "3-Day Weekend"), never the table row
  (`tpl.packageLabel`, "3-Day Weekend · $6,500 · 3 days / 2 nights").
  The runOnce `fix-signed-agreement-checkin-v1` repaired existing rows.
- A new template contract is seeded from the couple **and their booking**:
  wedding date, check-in/out, package, its fee incl. GST, today's agreement
  date. Staff fill in event type and times. The wrong year's agreement is
  refused using the couple's own wedding date when none is posted.
- `contracts.signer_name` / `signature_data` are **legacy single-signer columns**,
  kept for contracts signed before this existed. They hold whoever signed *last*.
  Never use them to describe who signed — read `contract_signers`.

### Conventions worth matching

- Migrations are additive `ALTER TABLE` in `try/catch` blocks in `db.js`.
- Schedulers: run once at boot, `setInterval`, `.unref()`, `.catch()` per run.
- Routes: `res.status(N).json({ error })`, auth middleware per-route.
- The rate limiter is a factory: `rateLimit({ windowMs, max, name })`.

---

## Deployment

Railway, `refreshing-analysis` / `rusticretreat-crm`. Volume mounted at `/data`.

Variables currently set (verified 2026-08-20):

| Variable | Value / note |
| --- | --- |
| `NODE_ENV` | `production` |
| `DB_PATH` | `/data/rusticretreat.db` — must be on the volume |
| `CRM_GATE_KEY` | set — gate cookie, everything else 404s |
| `BASE_URL` | the Railway URL; used to build signing links |
| `RESEND_API_KEY` | set — sending key scoped to the domain |
| `SMTP_FROM` | `Rustic Retreat <noreply@rusticretreatalberta.ca>` |
| `ADMIN_EMAIL` | `ouimettest@gmail.com` |
| `ADMIN_BOOTSTRAP_PASSWORD` | **empty on purpose** — see below |
| `ENABLE_COUPLE_PORTAL` | `1`, portal on (since 28 Nov 2026, owner's request) |
| `JWT_SECRET` | not set; the secret persists on the volume instead |

`ADMIN_BOOTSTRAP_PASSWORD` resets the admin password on *every* boot while it
has a value. It is set to empty rather than deleted because the Railway MCP has
no delete-variable tool; `if (!pw) return` short-circuits it. Deleting the row in
the dashboard is tidier and equivalent.

**Admin login:** `admin@rusticretreat.com` — password was set via the bootstrap.
The seeded `admin123` and the second staff login are disabled.

**Access gate:** off. `CRM_PUBLIC=1` is set and the owner chose to keep it that
way (the admin login protects the CRM). With a `CRM_GATE_KEY` instead,
`https://<host>/?gate=<key>` would set a 30-day cookie and every non-public path
would 404 without it.

**Resend:** domain `rusticretreatalberta.ca` sends with DKIM and SPF verified.
Since 2 Oct 2026 it also **receives**: the root MX record (in **Vercel DNS**,
which hosts the domain's nameservers) points at Resend's
`inbound-smtp.us-east-1.amazonaws.com`. Resend posts each message to
`/api/email/inbound` (webhook `email.received`, signed; secret in
`RESEND_WEBHOOK_SECRET`). Reading the message needs a **full-access** key in
`RESEND_INBOUND_API_KEY`; `RESEND_API_KEY` is send-only and gets a 401 there, and `routes/inboundEmail.js` forwards it to
`INBOUND_FORWARD_TO` → `REPLY_TO_EMAIL` → `ADMIN_EMAIL` (the venue Gmail),
Reply-To the original sender. Resend keeps every received message, so a
failed forward is retried rather than lost. Do not click "verify" on the
Resend domain casually: while it re-checks, Resend refuses to send at all
(this stopped outgoing mail for about three minutes on 2 Oct 2026). Sender is
`SMTP_FROM=Shannon at Rustic Retreat <hello@rusticretreatalberta.ca>`; the
domain has no other mailbox, so do not add another MX without moving this.

### Known deployment wrinkle

Nixpacks promotes environment variables to Docker build args, so secrets appear
in image layers (the build log warns about it). Deleting a variable does not
remove it from images already built. Low impact — only the account owner can pull
those images — but do not reuse those secret values elsewhere.

---

## Deferred work

### SMS / unified inbox (researched, not built)

The owner asked whether SMS, Facebook Messenger and email could land in one
inbox. Today's **Messages is an internal portal inbox only** — `messages` has
`sender_type CHECK IN ('staff','couple')`, `couple_id NOT NULL`, no channel
column, no external id, and no inbound route. There is no telephony dependency.

Decisions already taken by the owner:

- **Port the existing business number** to Twilio (not a new number).
- Unknown senders land in an **unassigned inbox** to be linked by hand — no
  auto-created leads.
- **Email notification** per inbound message (Resend already works).

Not yet resolved: whether that number takes voice calls. Porting it to Twilio
without configuring voice forwarding would stop calls working — check before
starting.

Schema work it implies: a channel column, contact identities (a phone number is
not an email address), threads that survive one person messaging from several
places, and inbound messages from people who are not yet a couple — which
`couple_id NOT NULL` cannot represent.

Phone numbers are stored as free text, `(780) 555-1234` style, with no
normalisation anywhere. Twilio needs E.164 (`+17805551234`).

Facebook Messenger was assessed as poor value: Meta app review takes weeks and
replies are limited to 24 hours after the customer's last message.

### Vercel (original target, deferred)

Deferred because it needs Postgres first: every route uses `better-sqlite3`'s
**synchronous** API across roughly **325 call sites in 25 files**, all of which
become `async`, plus two `db.transaction()` blocks and three `setInterval`
schedulers that need a live process. A Supabase project `Rustic-Retreat-CRM`
exists (`aztaffrywreshzyzraiz`, Postgres 17) holding an unrelated empty schema.
**13 of its tables have RLS disabled** — fix before storing anything real.

See `DEPLOY.md` for the full write-up.

### Smaller open items

- Demo couples were removed from the live database by the one-time migration
  `remove-demo-couples-2026-09`. **Never run `reset-data` on the live database.**
- Backups: nightly at 2 am Alberta time, 30 kept on the volume, plus a snapshot
  before any data migration, plus an off-site copy in a Railway storage bucket
  when the `BACKUP_BUCKET*` variables are set (see `.env.example`). A failed
  backup or upload is emailed to `ADMIN_EMAIL`.
- Daily jobs run in Alberta time from one runner (`services/schedule.js`,
  recorded in `job_runs`); the Backups page shows each job's last run.
- The printable executed contract has never been eyeballed by the owner in
  production (verified locally: toolbar hidden, three signature blocks, all
  three parties labelled).
- `ETRANSFER_EMAIL` is **not set on Railway**. Not urgent: the built-in default
  is the confirmed address, so the live app is already correct.
- The two contract templates still disagree; see the trap above.

---

## Testing

`npm test --prefix server` runs the server tests (`server/test/*.test.js`, Node's
built-in runner; `planning`, `venueTools` and `feedAndReports` cover the Nov 2026 work), and CI runs them plus a client build on every push and PR
(`.github/workflows/server-tests.yml`). For screens, run the production build
locally and drive it with Playwright + Chromium (`/opt/pw-browsers/chromium`,
`PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers`; do not run `playwright install`).

```bash
npm run build --prefix client
NODE_ENV=production DB_PATH=/tmp/x/test.db PORT=3060 CRM_PUBLIC=1 \
  RESEND_API_KEY=re_test RESEND_API_URL=http://localhost:3099/emails \
  node server/index.js
```

`CRM_PUBLIC=1` runs without the gate. A tiny stub on `:3099` accepting
`POST /emails` lets the send path be exercised without touching Resend.

Two environment limits worth knowing: this sandbox's egress proxy **blocks
`*.railway.app` and `api.resend.com`**, so the live app cannot be reached from
here and email can only be tested against the stub. Google Fonts is blocked too,
which produces a harmless `ERR_CONNECTION_RESET` in every browser test.

### SMS

Three scripts cover the SMS feature and run with no provider account, no
network and no money spent. They live in the scratchpad rather than the repo,
matching how the accessibility audits were handled:

- `sms-test.js` — phone normalisation, Telnyx Ed25519 and Twilio HMAC signature
  verification (valid, tampered, replayed), payload parsing, and the real
  outbound HTTP path against a local stub. 30 assertions.
- `sms-int-test.js` — the inbound webhook against a real SQLite database:
  a text from either partner's number in a different stored format, an unknown
  number, a forged signature, STOP/START, and a delivery receipt. 18 assertions.
- `sms-out-test.js` — staff sending through the real `/api/messages` route with
  real auth: text vs portal message, no number on file, a couple who replied
  STOP, and a provider failure being reported rather than hidden. 18 assertions.

The stub trick is the same one email uses — `SMS_API_URL` overrides the provider
endpoint, so the genuine send path runs against `localhost`.

Railway and Resend are reachable through their MCP connectors — deploy status,
logs, variables, and Resend's delivery log are all readable, which is how the
live configuration above was verified. The Railway connector drops and needs
re-authorising periodically.
