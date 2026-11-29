import { useEffect, useRef, useState, useCallback, useMemo } from 'react'
import toast from 'react-hot-toast'
import { PrinterIcon, ClockIcon, MapPinIcon, UserIcon, LockClosedIcon, EyeIcon } from '@heroicons/react/24/outline'
import { useAuth } from '../../contexts/AuthContext'
import { Select } from '../ui/Input'
import { dayLabel, printHtml, esc } from '../../utils/files'

// The wedding weekend hour by hour, as the couple builds it in their portal:
// every item on its own day, with where it happens and who is responsible.
// Staff view and print it (whole, or one vendor's part only) but do not change
// it: the portal is the couple's (owner, Nov 2026). Items the venue locked
// earlier stay locked for the couple.

const CATEGORY_STYLE = {
  Setup: 'bg-slate-100 text-slate-700', Arrivals: 'bg-sky-100 text-sky-700', Ceremony: 'bg-rose-100 text-rose-700',
  Photos: 'bg-violet-100 text-violet-700', Reception: 'bg-amber-100 text-amber-800', 'Food & drink': 'bg-orange-100 text-orange-700',
  Vendor: 'bg-teal-100 text-teal-700', Venue: 'bg-emerald-100 text-emerald-700', Teardown: 'bg-slate-100 text-slate-700', Other: 'bg-slate-100 text-slate-600',
}

export default function RunOfShow({ coupleId, couple }) {
  const { getAdminAxios } = useAuth()
  const api = useRef(getAdminAxios()).current
  const [items, setItems] = useState(null)
  const [filter, setFilter] = useState('')

  const load = useCallback(async () => {
    const it = await api.get(`/api/timeline/couple/${coupleId}`)
    setItems(it.data)
  }, [api, coupleId])

  useEffect(() => {
    load().catch(() => toast.error('Could not load the run of show'))
  }, [api, coupleId, load])

  const groups = useMemo(() => {
    const out = []
    for (const it of items || []) {
      if (filter && it.assigned_to !== filter) continue
      const key = it.day_date || ''
      let g = out.find(x => x.day === key)
      if (!g) out.push(g = { day: key, items: [] })
      g.items.push(it)
    }
    return out
  }, [items, filter])
  const assignees = useMemo(() => [...new Set((items || []).map(i => i.assigned_to).filter(Boolean))].sort(), [items])

  const print = () => {
    const names = `${couple?.partner1_name || ''} & ${couple?.partner2_name || ''}`
    const body = `<h1>Run of show: ${esc(names)}</h1><p class="muted">${filter ? `For ${esc(filter)} · ` : ''}Printed ${esc(new Date().toLocaleString('en-CA'))}</p>`
      + groups.map(g => `<h2>${g.day ? esc(dayLabel(g.day)) : 'Day not set'}</h2><table><thead><tr><th>Time</th><th>What</th><th>Where</th><th>Who</th></tr></thead><tbody>${g.items.map(it =>
        `<tr><td class="t">${esc(it.time)}</td><td><strong>${esc(it.title)}</strong>${it.description ? `<div class="muted">${esc(it.description)}</div>` : ''}</td><td>${esc(it.location || '')}</td><td>${esc(it.assigned_to || '')}</td></tr>`).join('')}</tbody></table>`).join('')
    try { printHtml(`Run of show — ${names}`, body) } catch (err) { toast.error(err.message) }
  }

  if (!items) return <div className="card p-6 text-sm text-slate-400">Loading the run of show…</div>

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex items-start gap-2 text-sm text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-4 py-3">
          <EyeIcon className="w-5 h-5 text-slate-400 flex-shrink-0" />
          The couple builds their weekend schedule in their wedding portal. You can view and print it here; changes are theirs to make.
        </p>
        <div className="flex-1" />
        {assignees.length > 0 && (
          <Select aria-label="Show items for" value={filter} onChange={e => setFilter(e.target.value)} className="w-auto">
            <option value="">Everyone</option>
            {assignees.map(a => <option key={a} value={a}>{a}</option>)}
          </Select>
        )}
        {items.length > 0 && <button className="btn-secondary" onClick={print}><PrinterIcon className="w-4 h-4" /> Print{filter ? ` for ${filter}` : ''}</button>}
      </div>

      {items.length === 0 ? (
        <div className="card py-14 text-center">
          <ClockIcon className="w-12 h-12 text-slate-200 mx-auto mb-3" />
          <p className="text-slate-500 font-medium">No run of show yet</p>
          <p className="text-sm text-slate-400 mt-1 max-w-md mx-auto">The couple's schedule appears here as they add to it in their portal.</p>
        </div>
      ) : groups.map(g => (
        <div key={g.day || 'none'} className="card overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3 bg-slate-50 border-b border-slate-100">
            <h3 className="font-semibold text-slate-800">{g.day ? dayLabel(g.day) : 'Day not set'}</h3>
          </div>
          <ul className="divide-y divide-slate-100">
            {g.items.map(it => (
              <li key={it.id} className="flex gap-4 px-5 py-3">
                <div className="w-20 flex-shrink-0 text-sm font-semibold text-rose-600 pt-0.5">{it.time}</div>
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-slate-900">{it.title}</span>
                    {it.category && <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${CATEGORY_STYLE[it.category] || CATEGORY_STYLE.Other}`}>{it.category}</span>}
                    {it.added_by === 'couple' && <span className="text-[11px] px-2 py-0.5 rounded-full font-medium bg-pink-100 text-pink-700">Added by couple</span>}
                    {!!it.locked && <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full font-medium bg-slate-800 text-white" title="The couple can see this but not change it"><LockClosedIcon className="w-3 h-3" />Locked</span>}
                  </div>
                  {it.description && <p className="text-sm text-slate-500 mt-0.5 whitespace-pre-wrap">{it.description}</p>}
                  <div className="flex flex-wrap gap-x-4 gap-y-1 mt-1 text-xs text-slate-500">
                    {it.location && <span className="inline-flex items-center gap-1"><MapPinIcon className="w-3.5 h-3.5" />{it.location}</span>}
                    {it.assigned_to && <span className="inline-flex items-center gap-1"><UserIcon className="w-3.5 h-3.5" />{it.assigned_to}</span>}
                    {!!it.duration_minutes && <span className="inline-flex items-center gap-1"><ClockIcon className="w-3.5 h-3.5" />{it.duration_minutes} min</span>}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}

      <p className="text-xs text-slate-400">Times between midnight and 5 AM are listed at the end of their day, so a 12:30 AM sparkler exit stays with Saturday night.</p>
    </div>
  )
}
