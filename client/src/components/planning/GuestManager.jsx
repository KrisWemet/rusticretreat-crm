import { useEffect, useRef, useState, useCallback, useMemo } from 'react'
import toast from 'react-hot-toast'
import { ArrowDownTrayIcon, UserGroupIcon, MagnifyingGlassIcon, EyeIcon } from '@heroicons/react/24/outline'
import { useAuth } from '../../contexts/AuthContext'
import { Select } from '../ui/Input'
import { downloadFile } from '../../utils/files'

// The couple's guest list, as they keep it in their portal. Staff view and
// export it (RSVPs, meals and dietary needs feed the event order; tables come
// from the floor plan's seating) but do not change it: the portal is the
// couple's (owner, Nov 2026).

const RSVP_STYLE = { accepted: 'bg-emerald-100 text-emerald-700', pending: 'bg-amber-100 text-amber-700', declined: 'bg-slate-100 text-slate-500' }
const RSVP_LABEL = { accepted: 'Attending', pending: 'Awaiting reply', declined: 'Declined' }

export default function GuestManager({ coupleId, couple }) {
  const { getAdminAxios } = useAuth()
  const api = useRef(getAdminAxios()).current
  const [guests, setGuests] = useState(null)
  const [tables, setTables] = useState({})
  const [search, setSearch] = useState('')
  const [rsvp, setRsvp] = useState('')

  const load = useCallback(async () => {
    const [g, p] = await Promise.all([api.get(`/api/guests/couple/${coupleId}`), api.get(`/api/floorplans/couple/${coupleId}`)])
    setGuests(g.data)
    const t = {}
    for (const plan of p.data) for (const it of plan.items) t[`${plan.id}:${it.id}`] = it.label || 'Unnamed table'
    setTables(t)
  }, [api, coupleId])
  useEffect(() => { load().catch(() => toast.error('Could not load the guest list')) }, [load])

  const stats = useMemo(() => {
    const g = guests || []
    const accepted = g.filter(x => x.rsvp_status === 'accepted')
    const meals = {}
    for (const x of accepted) if (x.meal_preference) meals[x.meal_preference] = (meals[x.meal_preference] || 0) + 1
    return {
      total: g.length, accepted: accepted.length, plusOnes: accepted.filter(x => x.plus_one).length,
      pending: g.filter(x => x.rsvp_status === 'pending').length, declined: g.filter(x => x.rsvp_status === 'declined').length,
      dietary: g.filter(x => x.rsvp_status !== 'declined' && x.dietary_restrictions).length,
      seated: g.filter(x => x.seat_plan_id).length, meals: Object.entries(meals),
    }
  }, [guests])

  const shown = (guests || []).filter(g => (!rsvp || g.rsvp_status === rsvp) && (!search ||
    `${g.first_name} ${g.last_name} ${g.party || ''} ${g.email || ''}`.toLowerCase().includes(search.toLowerCase())))

  const exportCsv = async () => {
    try { await downloadFile(api, `/api/guests/couple/${coupleId}/export`, `guest-list-${couple?.partner1_name || 'couple'}.csv`) }
    catch { toast.error('Could not export the guest list') }
  }

  if (!guests) return <div className="card p-6 text-sm text-slate-400">Loading the guest list…</div>

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          ['Expected', stats.accepted + stats.plusOnes, stats.plusOnes ? `${stats.accepted} attending + ${stats.plusOnes} plus-ones` : `${stats.accepted} attending`],
          ['Awaiting reply', stats.pending, `${stats.total} on the list`],
          ['Declined', stats.declined, ''],
          ['Dietary needs', stats.dietary, stats.seated ? `${stats.seated} seated` : 'No one seated yet'],
        ].map(([k, v, sub]) => (
          <div key={k} className="card p-4"><div className="text-2xl font-bold text-slate-900">{v}</div><div className="text-sm text-slate-600">{k}</div>{sub && <div className="text-xs text-slate-400 mt-0.5">{sub}</div>}</div>
        ))}
      </div>
      <p className="flex items-start gap-2 text-sm text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-4 py-3">
        <EyeIcon className="w-5 h-5 text-slate-400 flex-shrink-0" />
        The couple keeps their guest list in their wedding portal. You can view and export it here; changes are theirs to make.
      </p>
      {stats.meals.length > 0 && <p className="text-sm text-slate-600"><strong>Meals:</strong> {stats.meals.map(([m, n]) => `${m} ${n}`).join(' · ')}</p>}

      <div className="flex flex-wrap items-center gap-2">
        {guests.length > 0 && <button className="btn-secondary" onClick={exportCsv}><ArrowDownTrayIcon className="w-4 h-4" /> Export CSV</button>}
        <div className="flex-1" />
        <div className="relative">
          <MagnifyingGlassIcon className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input id="guest-search" name="guest-search" aria-label="Search guests" className="input-field pl-9 w-56" placeholder="Search guests" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <Select aria-label="Filter by RSVP" value={rsvp} onChange={e => setRsvp(e.target.value)} className="w-auto">
          <option value="">All replies</option>
          {Object.entries(RSVP_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
      </div>

      {guests.length === 0 ? (
        <div className="card py-14 text-center">
          <UserGroupIcon className="w-12 h-12 text-slate-200 mx-auto mb-3" />
          <p className="text-slate-500 font-medium">No guests yet</p>
          <p className="text-sm text-slate-400 mt-1 max-w-md mx-auto">Guests the couple adds in their portal appear here.</p>
        </div>
      ) : (
        <div className="card overflow-x-auto relative">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs uppercase tracking-wide text-slate-500 bg-slate-50">
              <th className="px-4 py-2.5">Guest</th><th className="px-4 py-2.5">RSVP</th><th className="px-4 py-2.5">Meal</th>
              <th className="px-4 py-2.5">Dietary</th><th className="px-4 py-2.5">Table</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {shown.map(g => (
                <tr key={g.id}>
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-slate-900">{g.first_name} {g.last_name}{g.plus_one ? <span className="text-xs text-slate-500 font-normal"> +1</span> : null}</div>
                    {(g.party || g.email) && <div className="text-xs text-slate-400">{[g.party, g.email].filter(Boolean).join(' · ')}</div>}
                  </td>
                  <td className="px-4 py-2.5">
                    <span className={`text-xs font-medium rounded-full px-2.5 py-1 ${RSVP_STYLE[g.rsvp_status]}`}>{RSVP_LABEL[g.rsvp_status]}</span>
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{g.meal_preference || '—'}</td>
                  <td className="px-4 py-2.5 text-slate-600">{g.dietary_restrictions || '—'}</td>
                  <td className="px-4 py-2.5 text-slate-600">{g.seat_plan_id ? tables[`${g.seat_plan_id}:${g.seat_table}`] || '—' : '—'}</td>
                </tr>
              ))}
              {shown.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-400">No guests match.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

    </div>
  )
}
