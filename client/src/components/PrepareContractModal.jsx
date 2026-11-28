import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useAuth } from '../contexts/AuthContext'
import Modal from './ui/Modal'
import ContractDocument from './ContractDocument'
import { datedDue } from '../utils/contractDue'
import toast from 'react-hot-toast'
import { CheckCircleIcon, ExclamationTriangleIcon } from '@heroicons/react/24/solid'

/**
 * The venue's prep pass over a template contract: fill in the details that have
 * to be settled before the couple sees it — dates, package, price, notes.
 *
 * This exists because signing is one-way. The venue's fields are frozen the
 * moment the contract is signed, so anything left blank here is blank forever on
 * a document the couple is about to be legally bound by. The server refuses to
 * sign an incomplete one; this screen is how the venue sees what is outstanding
 * before it gets that far.
 */
export default function PrepareContractModal({ contract, onClose, onSaved, onSignNow }) {
  // The axios client is taken from context and read through a ref, never
  // received as a prop. getAdminAxios() builds a NEW instance on every call, so
  // passing api={getAdminAxios()} handed this component a different object on
  // every render of the parent — and with `api` in the effect's dependency list
  // that re-ran the load, which called setValues() and wiped whatever was being
  // typed. The parent re-renders on a 60-second timer and on every window
  // focus, so filling this form in was close to impossible.
  const { getAdminAxios } = useAuth()
  const apiRef = useRef(null)
  if (!apiRef.current) apiRef.current = getAdminAxios()
  const api = apiRef.current

  const [data, setData] = useState(null)
  const [values, setValues] = useState({})
  const [invalid, setInvalid] = useState({})
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)
  const [dirty, setDirty] = useState(false)

  // Mirrors `values` so an in-flight save can tell whether anything was typed
  // while it was away, without putting `values` in any dependency list.
  const valuesRef = useRef(values)
  useEffect(() => { valuesRef.current = values }, [values])
  const [syncWarnings, setSyncWarnings] = useState([])

  // Keyed on the contract id alone. Anything broader re-runs while the modal is
  // open, and this effect resets `values` — so a re-run means losing work.
  const contractId = contract?.id ?? null
  useEffect(() => {
    // Closing sets contract to null while `data` is still populated. The body
    // below reads contract.title, and Modal cannot save us — React evaluates a
    // component's children before Modal ever decides whether to render them, so
    // the stale data alone was enough to blank the whole Contracts page.
    if (contractId == null) { setData(null); setValues({}); setInvalid({}); setDirty(false); return }
    let cancelled = false
    setLoading(true)
    api.get(`/api/contracts/${contractId}/template`)
      .then(r => {
        if (cancelled) return
        setData(r.data)
        setValues(r.data.values || {})
        setDirty(false)
      })
      .catch(e => { if (!cancelled) toast.error(e.response?.data?.error || 'Could not load this contract') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [contractId, api])

  // Some choices carry a value into another field — picking a package fills in
  // the package fee in Section 4. The link is declared in the template (`sets`
  // on the choice, `price` on each option), not hardcoded here, so the price in
  // the table the couple reads and the fee they are charged cannot disagree.
  const gstRate = useMemo(
    () => data?.packet?.documents?.find(d => d.gstRate != null)?.gstRate ?? 0,
    [data?.packet],
  )

  const linkedChoices = useMemo(() => {
    const out = {}
    for (const doc of data?.packet?.documents || [])
      for (const s of doc.sections)
        for (const b of s.blocks)
          if (b.t === 'choice' && b.sets) out[b.key] = b
    return out
  }, [data?.packet])

  const setField = useCallback((key, value) => {
    setValues(v => {
      const next = { ...v, [key]: value }
      const link = linkedChoices[key]
      // Only when the choice actually changes. Re-clicking the package already
      // selected must not wipe a fee the venue has since adjusted for a
      // discount — they can always edit the amount after choosing.
      if (link && v[key] !== value) {
        const opt = link.options.find(o => o.value === value)
        // Section 3 quotes the price before tax; Section 4 wants it including
        // GST. The rate comes from the template so it is stated once.
        if (opt?.price != null) {
          const withTax = Math.round(opt.price * (1 + gstRate) * 100) / 100
          next[link.sets] = String(withTax)
        }
      }
      return next
    })
    setInvalid(f => (f[key] ? { ...f, [key]: false } : f))
    setDirty(true)
  }, [linkedChoices])

  const save = async ({ quiet } = {}) => {
    setSaving(true)
    try {
      const sent = valuesRef.current
      const r = await api.put(`/api/contracts/${contract.id}/fields`, { fields: sent })
      setData(d => ({ ...d, ...r.data }))
      // Clear the dirty flag only if nothing was typed while the save was in
      // flight. Otherwise the newest keystrokes would be reported as saved when
      // they are still only in the browser.
      if (valuesRef.current === sent) setDirty(false)
      // A sync conflict means the contract and the client record now disagree
      // about an email address — which decides where the signing link goes. It
      // has to be said out loud, not buried in a response body.
      if (r.data.sync_warnings?.length) {
        r.data.sync_warnings.forEach(w => toast.error(w, { duration: 8000 }))
        setSyncWarnings(r.data.sync_warnings)
      } else {
        setSyncWarnings([])
        if (!quiet) toast.success('Venue details saved')
      }
      onSaved?.()
      return r.data
    } catch (e) {
      toast.error(e.response?.data?.error || 'Could not save')
      return null
    } finally {
      setSaving(false)
    }
  }

  const missing = (data?.missing_venue || []).filter(m => !String(values[m.key] ?? '').trim())
  const ready = missing.length === 0

  // The server computes the schedule too, but only on save. Recomputing here off
  // the values being typed means the venue sees what the couple will owe as they
  // set the fee, rather than after committing it. The shape mirrors
  // services/contractTemplate.paymentSchedule: a percentage row is a share of the
  // package fee, a TBD row has no amount, and the remaining flat row is the
  // damage deposit.
  const num = v => parseFloat(String(v ?? '').replace(/[^0-9.]/g, '')) || 0
  const liveFeeBreakdown = useMemo(() => {
    const total = num(values.total_package_fee)
    const subtotal = gstRate ? total / (1 + gstRate) : total
    return {
      rate: gstRate,
      subtotal: Math.round(subtotal * 100) / 100,
      gst: Math.round((total - subtotal) * 100) / 100,
      total: Math.round(total * 100) / 100,
    }
  }, [values.total_package_fee, gstRate])

  const livePaymentSchedule = useMemo(() => {
    const rows = data?.payment_schedule || []
    const total = num(values.total_package_fee)
    return rows.map(r => ({
      ...r,
      due: datedDue(r.due_text ?? r.due, values),
      amount: r.tbd ? null
            : r.pct != null ? total * (r.pct / 100)
            : num(values.damage_deposit),
    }))
  }, [data?.payment_schedule, values.total_package_fee, values.damage_deposit, values.setup_date, values.agreement_date])

  const jumpTo = (key) => {
    const el = document.getElementById(`f-${key}`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el?.focus?.()
    setInvalid(f => ({ ...f, [key]: true }))
  }

  // Both the × and the Close button ask before throwing away unsaved answers.
  const closeGuarded = () => {
    if (dirty && !window.confirm('You have unsaved changes. Close anyway?')) return
    onClose()
  }

  return (
    <Modal
      isOpen={!!contract}
      onClose={closeGuarded}
      title="Prepare contract"
      size="xl"
    >
      {loading && <p className="text-sm text-slate-400 py-8 text-center">Loading contract…</p>}

      {!loading && data && contract && (
        <div className="space-y-4">
          <div className="bg-slate-50 rounded-xl px-4 py-3">
            <p className="font-semibold text-slate-900 text-sm">{contract.title}</p>
            <p className="text-xs text-slate-500 mt-0.5">
              {contract.partner1_name} &amp; {contract.partner2_name} ·{' '}
              {data.packet.documents.length} documents · {data.initials_blocks.length} clauses the couple must initial
            </p>
          </div>

          {data.locked ? (
            <div className="flex items-start gap-2 bg-slate-100 border border-slate-200 rounded-xl px-4 py-3">
              <CheckCircleIcon className="w-5 h-5 text-slate-500 flex-shrink-0 mt-0.5" />
              <p className="text-sm text-slate-600">
                This contract was locked when the venue signed it. These details can no longer be changed.
              </p>
            </div>
          ) : ready ? (
            <div className="flex items-start gap-2 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3">
              <CheckCircleIcon className="w-5 h-5 text-emerald-600 flex-shrink-0 mt-0.5" />
              <p className="text-sm text-emerald-800">
                All venue details are filled in. {onSignNow ? 'Next: Sign & Lock, which sends partner 1 their signing link.' : 'You can sign and send this to the couple.'}
              </p>
            </div>
          ) : (
            <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
              <div className="flex items-start gap-2">
                <ExclamationTriangleIcon className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-amber-900">
                    {missing.length} venue {missing.length === 1 ? 'detail' : 'details'} still to fill in
                  </p>
                  <p className="text-xs text-amber-700 mt-0.5 mb-2">
                    You cannot sign until these are complete — signing locks them permanently.
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {missing.map(m => (
                      <button key={m.key} type="button" onClick={() => jumpTo(m.key)}
                        className="text-[11px] font-medium bg-white border border-amber-300 text-amber-800
                                   hover:bg-amber-100 px-2 py-1 rounded-md transition-colors">
                        {m.label || m.key}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {syncWarnings.length > 0 && (
            <div className="flex items-start gap-2 bg-rose-50 border border-rose-300 rounded-xl px-4 py-3">
              <ExclamationTriangleIcon className="w-5 h-5 text-rose-600 flex-shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-rose-900">
                  The client record could not be updated to match
                </p>
                <ul className="text-xs text-rose-700 mt-1 list-disc pl-4 space-y-0.5">
                  {syncWarnings.map((w, i) => <li key={i}>{w}</li>)}
                </ul>
                <p className="text-xs text-rose-700 mt-1.5">
                  Signing links are sent to the address on the client record, so fix this before
                  signing or the contract will name one address and the email will go to another.
                </p>
              </div>
            </div>
          )}

          <div className="max-h-[58vh] overflow-y-auto rounded-xl bg-slate-50 p-3">
            <ContractDocument
              packet={data.packet}
              values={values}
              onChange={setField}
              editableFill={data.locked ? null : 'venue'}
              paymentSchedule={livePaymentSchedule}
              feeBreakdown={liveFeeBreakdown}
              invalidFields={invalid}
            />
          </div>

          {!data.locked && (
            <div className="flex items-center justify-between gap-3 pt-1">
              <p className="text-xs text-slate-400">
                {dirty ? 'Unsaved changes' : 'All changes saved'}
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={closeGuarded}
                  className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-xl transition-colors">
                  Close
                </button>
                <button type="button" onClick={() => save()} disabled={saving}
                  className="inline-flex items-center gap-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-40
                             text-white text-sm font-semibold px-5 py-2 rounded-xl transition-colors">
                  {saving ? 'Saving…' : 'Save venue details'}
                </button>
                {/* Saving only stores the details; signing is the next step. Offer
                    it here once everything is filled in and saved. */}
                {ready && !dirty && onSignNow && (
                  <button type="button" onClick={onSignNow}
                    className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700
                               text-white text-sm font-semibold px-5 py-2 rounded-xl transition-colors">
                    Next: Sign &amp; Lock →
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
