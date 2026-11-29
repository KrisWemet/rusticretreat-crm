import { useState, useEffect } from 'react'
import { useParams, useNavigate, Link, useSearchParams } from 'react-router-dom'
import EventPlan from '../../components/planning/EventPlan'
import PortalAccessCard from '../../components/PortalAccessCard'
import RunOfShow from '../../components/planning/RunOfShow'
import GuestManager from '../../components/planning/GuestManager'
import FloorPlans from '../../components/planning/FloorPlans'
import CoupleVendors from '../../components/planning/CoupleVendors'
import FilesAndNotes from '../../components/planning/FilesAndNotes'
import { useAuth } from '../../contexts/AuthContext'
import Badge from '../../components/ui/Badge'
import Button from '../../components/ui/Button'
import Modal from '../../components/ui/Modal'
import Input, { Select, Textarea } from '../../components/ui/Input'
import {
  ArrowLeftIcon, PencilIcon, TrashIcon, PlusIcon, DocumentDuplicateIcon,
  PrinterIcon, DocumentCheckIcon, EnvelopeIcon,
} from '@heroicons/react/24/outline'
import toast from 'react-hot-toast'
import CoupleForms from '../../components/CoupleForms'
import CoupleOverview from '../../components/CoupleOverview'
import CouplePlanning from '../../components/planning/CouplePlanning'
import CoupleEmails from '../../components/CoupleEmails'
import axios from 'axios'
import { format, parseISO } from 'date-fns'
import { REFERRAL_SOURCES, withCurrent } from '../../utils/options'

const PROPOSAL_STATUS = {
  draft:    'bg-slate-100 text-slate-600',
  sent:     'bg-blue-100 text-blue-700',
  accepted: 'bg-emerald-100 text-emerald-700',
  declined: 'bg-rose-100 text-rose-700',
  expired:  'bg-amber-100 text-amber-700',
}

const STAGE_LABEL = {
  inquiry: 'Inquiry', tour: 'Tour', proposal: 'Proposal', booked: 'Booked', lost: 'Lost',
}

// The couple's record on the first tab; planning the wedding on the rest.
// The tab lives in the address (?tab=guests) so it survives a refresh and
// can be linked to.
const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'event', label: 'Event plan' },
  { key: 'schedule', label: 'Run of show' },
  { key: 'guests', label: 'Guests' },
  { key: 'floorplans', label: 'Floor plans' },
  { key: 'vendors', label: 'Vendors' },
  { key: 'planning', label: 'Budget & checklist' },
  { key: 'emails', label: 'Emails' },
  { key: 'files', label: 'Files & notes' },
]

function ContactPhone({ phone, recipient }) {
  if (!phone?.trim()) return 'Not provided'

  const number = phone.replace(/[\s().-]/g, '')
  const canText = /^\+?\d{7,15}$/.test(number)

  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
      <a href={`tel:${phone}`} className="hover:underline">{phone}</a>
      {canText && (
        <a
          href={`sms:${number}`}
          aria-label={`Text ${recipient}`}
          className="inline-flex min-h-9 items-center rounded-lg border border-rose-200 px-2.5 text-rose-700 hover:bg-rose-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600"
        >
          Text
        </a>
      )}
    </span>
  )
}

export default function ClientDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { getAdminAxios, user } = useAuth()
  const [couple, setCouple] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [proposals, setProposals] = useState([])
  const [loading, setLoading] = useState(true)
  const [showEdit, setShowEdit] = useState(false)
  const [form, setForm] = useState({})
  const [packages, setPackages] = useState([])
  const [searchParams, setSearchParams] = useSearchParams()
  const tab = TABS.some(t => t.key === searchParams.get('tab')) ? searchParams.get('tab') : 'overview'
  const setTab = (key) => setSearchParams(key === 'overview' ? {} : { tab: key }, { replace: true })

  const fetchData = async () => {
    const api = getAdminAxios()
    const [coupleRes, proposalsRes] = await Promise.all([
      api.get(`/api/couples/${id}`),
      api.get('/api/proposals'),
    ])
    setCouple(coupleRes.data)
    setProposals(proposalsRes.data.filter(p => p.couple_id === Number(id)))
    setForm(coupleRes.data)
  }

  useEffect(() => {
    fetchData()
      .then(() => setLoadError(null))
      .catch(err => setLoadError(err.response?.status === 404 ? 'not-found' : (err.response?.data?.error || 'Could not load this couple. Check your connection and try again.')))
      .finally(() => setLoading(false))
  }, [id])

  useEffect(() => { getAdminAxios().get('/api/packages').then(r => setPackages(r.data)).catch(() => {}) }, [])

  // Marks an inquiry as personally followed up, which takes it off the
  // dashboard's "Needs a follow-up" list.
  const toggleContacted = async (contacted) => {
    try {
      const { data } = await getAdminAxios().patch(`/api/couples/${id}/contacted`, { contacted })
      setCouple(data)
      toast.success(contacted ? 'Marked as contacted' : 'Contacted mark removed')
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not update')
    }
  }

  const handleEdit = async (e) => {
    e.preventDefault()
    try {
      const api = getAdminAxios()
      await api.put(`/api/couples/${id}`, form)
      toast.success('Couple updated!')
      setShowEdit(false)
      fetchData()
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to update')
    }
  }

  // Via axios, not a bare <a href> — a navigation sends cookies but not the
  // Authorization header, so linking directly would 401 in a blank tab.
  const printProposal = async (proposalId) => {
    try {
      const r = await getAdminAxios().get(`/api/proposals/${proposalId}/print`, { responseType: 'text' })
      const w = window.open('', '_blank')
      if (!w) { toast.error('Allow pop-ups to download the PDF'); return }
      w.document.write(r.data)
      w.document.close()
    } catch {
      toast.error('Failed to open proposal')
    }
  }

  const generateContract = async (proposalId) => {
    try {
      const api = getAdminAxios()
      await api.post(`/api/contracts/from-proposal/${proposalId}`)
      toast.success('Contract created — go to Contracts to send for signing')
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to generate contract')
    }
  }

  // Archiving hides a couple from every list but keeps all their records, so
  // it can always be undone. Permanent deletion is admin-only and refused by
  // the server while they have a signed contract or a paid invoice.
  const handleArchive = async () => {
    if (!confirm('Archive this couple? They will be hidden from your lists, but their bookings, contracts, payments and forms are kept, and you can restore them any time.')) return
    try {
      await getAdminAxios().delete(`/api/couples/${id}`)
      toast.success('Couple archived')
      navigate('/clients')
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to archive')
    }
  }

  const handleRestore = async () => {
    try {
      const { data } = await getAdminAxios().patch(`/api/couples/${id}/restore`)
      setCouple(data)
      toast.success('Couple restored')
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to restore')
    }
  }

  const handleDeletePermanently = async () => {
    if (!confirm('Delete this couple permanently? Everything on their record is removed and this cannot be undone.')) return
    try {
      await getAdminAxios().delete(`/api/couples/${id}?permanent=1`)
      toast.success('Couple deleted permanently')
      navigate('/clients')
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to delete', { duration: 7000 })
    }
  }

  if (loading) return (
    <div className="flex items-center justify-center h-64">
      <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-rose-600" />
    </div>
  )

  if (!couple) return (
    <div className="text-center py-12 text-gray-500 space-y-3">
      <p>{loadError && loadError !== 'not-found' ? loadError : 'This couple could not be found. They may have been deleted.'}</p>
      <button onClick={() => navigate('/clients')} className="btn-secondary">Back to Clients</button>
    </div>
  )

  const statusColor = {
    lead: 'lead', inquiry: 'inquiry', booked: 'booked',
    completed: 'completed', cancelled: 'cancelled'
  }

  return (
    <div className="p-6 space-y-6 max-w-7xl">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3">
        <button onClick={() => navigate('/clients')} aria-label="Back to clients" className="p-2 hover:bg-gray-100 rounded-lg transition-colors">
          <ArrowLeftIcon className="w-5 h-5 text-gray-600" />
        </button>
        <div className="flex-1 min-w-[12rem]">
          <h1 className="text-2xl font-bold text-gray-900">
            {couple.partner1_name} & {couple.partner2_name}
          </h1>
          <p className="text-gray-500 text-sm">{couple.email}</p>
        </div>
        {couple.pipeline_stage && (
          <span className="text-xs px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 font-medium">
            {STAGE_LABEL[couple.pipeline_stage] || couple.pipeline_stage}
          </span>
        )}
        <Badge variant={statusColor[couple.status]} className="text-sm px-3 py-1">
          {couple.status?.charAt(0).toUpperCase() + couple.status?.slice(1)}
        </Badge>
        {['lead', 'inquiry'].includes(couple.status) && (
          couple.contacted_at ? (
            <button onClick={() => toggleContacted(false)} title="Click to undo"
              className="text-xs px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 font-medium hover:bg-emerald-100">
              ✓ Contacted {format(new Date(couple.contacted_at.replace(' ', 'T') + 'Z'), 'MMM d')}
            </button>
          ) : (
            <Button variant="secondary" size="sm" onClick={() => toggleContacted(true)}>
              Mark contacted
            </Button>
          )
        )}
        {(couple.email || couple.partner2_email) && (
          <Link to={`/messages?couple=${couple.id}`} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-lg border border-gray-200 text-gray-700 hover:bg-gray-50">
            <EnvelopeIcon className="w-4 h-4" /> Email
          </Link>
        )}
        <Button variant="secondary" size="sm" onClick={() => setShowEdit(true)}>
          <PencilIcon className="w-4 h-4" /> Edit
        </Button>
        {!couple.archived_at && (
          <Button variant="danger" size="sm" onClick={handleArchive}>
            <TrashIcon className="w-4 h-4" /> Archive
          </Button>
        )}
      </div>

      {couple.archived_at && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
          <span className="flex-1 min-w-[12rem]">
            Archived on {format(new Date(couple.archived_at.replace(' ', 'T') + 'Z'), 'MMM d, yyyy')}. This couple is hidden from your lists; all their records are kept.
          </span>
          <Button variant="secondary" size="sm" onClick={handleRestore}>Restore</Button>
          {user?.role === 'admin' && (
            <Button variant="danger" size="sm" onClick={handleDeletePermanently}>Delete permanently</Button>
          )}
        </div>
      )}

      <div role="tablist" aria-label="Couple sections" className="flex gap-1 overflow-x-auto border-b border-slate-200 -mx-1 px-1">
        {TABS.map(t => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
            className={`whitespace-nowrap px-3.5 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${tab === t.key ? 'border-rose-600 text-rose-700' : 'border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'event' && <EventPlan coupleId={id} onTab={setTab} />}
      {tab === 'schedule' && <RunOfShow coupleId={id} couple={couple} />}
      {tab === 'guests' && <GuestManager coupleId={id} couple={couple} />}
      {tab === 'floorplans' && <FloorPlans coupleId={id} />}
      {tab === 'vendors' && <CoupleVendors coupleId={id} />}
      {tab === 'planning' && <CouplePlanning coupleId={id} />}
      {tab === 'emails' && <CoupleEmails coupleId={id} />}
      {tab === 'files' && <FilesAndNotes coupleId={id} />}

      {tab === 'overview' && <>
      <PortalAccessCard coupleId={id} />
      {/* Main info cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Contact Info */}
        <div className="bg-white rounded-xl border border-gray-100 p-6">
          <h2 className="font-semibold text-gray-900 mb-4">Contact Information</h2>
          <dl className="space-y-3">
            {[
              { label: couple.partner1_name ? `${couple.partner1_name}'s email` : 'Email', value: couple.email ? <a href={`mailto:${couple.email}`} className="text-rose-600 hover:underline">{couple.email}</a> : 'Not provided' },
              { label: couple.partner1_name ? `${couple.partner1_name}'s phone` : 'Phone', value: <ContactPhone phone={couple.phone} recipient={couple.partner1_name || 'partner 1'} /> },
              { label: couple.partner2_name ? `${couple.partner2_name}'s email` : 'Partner 2 email', value: couple.partner2_email ? <a href={`mailto:${couple.partner2_email}`} className="text-rose-600 hover:underline">{couple.partner2_email}</a> : 'Not provided' },
              { label: couple.partner2_name ? `${couple.partner2_name}'s phone` : 'Partner 2 phone', value: <ContactPhone phone={couple.partner2_phone} recipient={couple.partner2_name || 'partner 2'} /> },
              { label: 'Created', value: couple.created_at ? format(parseISO(couple.created_at), 'MMM d, yyyy') : '—' },
            ].map(({ label, value }) => (
              <div key={label} className="flex justify-between gap-4 text-sm">
                <dt className="text-gray-500 flex-shrink-0">{label}</dt>
                <dd className="font-medium text-gray-900 text-right min-w-0 break-words">{value}</dd>
              </div>
            ))}
          </dl>
        </div>

        {/* Wedding Info */}
        <div className="bg-white rounded-xl border border-gray-100 p-6">
          <h2 className="font-semibold text-gray-900 mb-4">Wedding Details</h2>
          <dl className="space-y-3">
            {[
              { label: 'Wedding Date', value: couple.wedding_date ? new Date(couple.wedding_date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }) : 'TBD' },
              { label: 'Package', value: couple.venue_package || 'Not selected' },
              { label: 'Estimated guests', value: couple.guest_count || 'Not given' },
              ...(couple.checkin_date ? [{ label: 'Stay they asked for', value: [couple.checkin_date, couple.checkout_date].filter(Boolean).map(d => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })).join(' to ') }] : []),
              { label: 'Heard about us', value: couple.referral_source || 'Not specified' },
              { label: 'Budget (set by the couple)', value: couple.budget_total > 0 ? `$${couple.budget_total.toLocaleString()}` : 'Not set' },
            ].map(({ label, value }) => (
              <div key={label} className="flex justify-between text-sm">
                <dt className="text-gray-500">{label}</dt>
                <dd className="font-medium text-gray-900">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>

      <CoupleOverview coupleId={id} api={getAdminAxios()} refreshKey={couple.updated_at || couple.contacted_at || couple.archived_at} />

      {/* Proposals */}
      <div className="bg-white rounded-xl border border-gray-100 p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-semibold text-gray-900">Proposals</h2>
          <Link
            to={`/proposals?couple=${id}&new=1`}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-rose-600 hover:text-rose-700"
          >
            <PlusIcon className="w-4 h-4" /> New Proposal
          </Link>
        </div>
        {proposals.length === 0 ? (
          <div className="text-center py-8">
            <DocumentDuplicateIcon className="w-10 h-10 text-slate-200 mx-auto mb-2" />
            <p className="text-sm text-slate-400">No proposals yet</p>
            <p className="text-xs text-slate-300 mt-0.5">Build a quote from a package + add-ons and send it for online acceptance.</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-50">
            {proposals.map(p => (
              <div key={p.id} className="flex items-center justify-between gap-3 py-3">
                <Link
                  to={`/proposals?open=${p.id}`}
                  className="flex-1 min-w-0 hover:bg-slate-50 -mx-2 px-2 py-1 rounded-lg transition-colors"
                >
                  <div className="text-sm font-medium text-slate-800 truncate">{p.title}</div>
                  <div className="text-xs text-slate-400">
                    {p.event_date ? format(parseISO(p.event_date), 'MMM d, yyyy') : 'No date'}
                    {p.sent_at ? ` · sent ${format(parseISO(p.sent_at), 'MMM d')}` : ''}
                  </div>
                </Link>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className="text-sm font-semibold text-slate-800">${Number(p.total).toLocaleString()}</span>
                  <span className={`text-xs px-2.5 py-1 rounded-full font-medium capitalize ${PROPOSAL_STATUS[p.status]}`}>{p.status}</span>
                  <button
                    onClick={() => printProposal(p.id)}
                    className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg"
                    title="Print / PDF"
                  >
                    <PrinterIcon className="w-4 h-4" />
                  </button>
                  {p.status === 'accepted' && (
                    <button
                      onClick={() => generateContract(p.id)}
                      className="p-1.5 text-emerald-600 hover:bg-emerald-50 rounded-lg"
                      title="Generate Contract"
                    >
                      <DocumentCheckIcon className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <CoupleForms coupleId={id} api={getAdminAxios()} />

      {/* Notes */}
      {couple.notes && (
        <div className="bg-white rounded-xl border border-gray-100 p-6">
          <h2 className="font-semibold text-gray-900 mb-3">Notes</h2>
          <p className="text-sm text-gray-600 leading-relaxed whitespace-pre-wrap">{couple.notes}</p>
        </div>
      )}
      </>}

      {/* Edit Modal */}
      <Modal isOpen={showEdit} onClose={() => setShowEdit(false)} title="Edit Couple" size="lg">
        <form onSubmit={handleEdit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input label="Partner 1 Name" value={form.partner1_name || ''} onChange={e => setForm(f => ({...f, partner1_name: e.target.value}))} required />
            <Input label="Partner 2 Name" value={form.partner2_name || ''} onChange={e => setForm(f => ({...f, partner2_name: e.target.value}))} required />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input label="Partner 1 Email" type="email" value={form.email || ''} onChange={e => setForm(f => ({...f, email: e.target.value}))} required />
            {/* Without this field a couple who arrived through the website form
                could never be given a contract: signing requires partner 2's own
                address, the public form does not ask for one, and there was
                nowhere else in the app to add it. */}
            <Input label="Partner 2 Email" type="email" value={form.partner2_email || ''} onChange={e => setForm(f => ({...f, partner2_email: e.target.value}))} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input label="Phone" value={form.phone || ''} onChange={e => setForm(f => ({...f, phone: e.target.value}))} />
            <Input label="Wedding Date" type="date" value={form.wedding_date || ''} onChange={e => setForm(f => ({...f, wedding_date: e.target.value}))} />
            <Input label="Estimated guests" type="number" min="1" value={form.guest_count || ''} onChange={e => setForm(f => ({...f, guest_count: e.target.value}))} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Select label="Venue Package" value={form.venue_package || ''} onChange={e => setForm(f => ({...f, venue_package: e.target.value}))}>
              <option value="">Not selected</option>
              {withCurrent(packages.filter(p => p.is_active).map(p => p.name), form.venue_package).map(n => <option key={n} value={n}>{n}</option>)}
            </Select>
            <Select label="How they heard about us" value={form.referral_source || ''} onChange={e => setForm(f => ({...f, referral_source: e.target.value}))}>
              <option value="">Not specified</option>
              {withCurrent(REFERRAL_SOURCES, form.referral_source).map(s => <option key={s} value={s}>{s}</option>)}
            </Select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Select label="Status" value={form.status || 'lead'} onChange={e => setForm(f => ({...f, status: e.target.value}))}>
              {['lead', 'inquiry', 'booked', 'completed', 'cancelled'].map(s => (
                <option key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)}</option>
              ))}
            </Select>
          </div>
          <Textarea label="Notes" value={form.notes || ''} onChange={e => setForm(f => ({...f, notes: e.target.value}))} />
          <div className="flex justify-end gap-3 pt-2">
            <Button variant="secondary" type="button" onClick={() => setShowEdit(false)}>Cancel</Button>
            <Button type="submit">Save Changes</Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
