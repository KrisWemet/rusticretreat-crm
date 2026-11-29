import { useEffect, useRef, useState } from 'react'
import { format, parseISO } from 'date-fns'
import { CheckCircleIcon, EyeIcon } from '@heroicons/react/24/outline'
import { CheckCircleIcon as CheckCircleSolid } from '@heroicons/react/24/solid'
import { useAuth } from '../../contexts/AuthContext'

// The couple's own budget and planning checklist, as they keep them in their
// portal. Staff can look (to know where the couple is up to) but not change
// anything: the portal is the couple's (owner, Nov 2026).

const money = (n) => `$${Number(n || 0).toLocaleString('en-CA', { maximumFractionDigits: 2 })}`

export default function CouplePlanning({ coupleId }) {
  const { getAdminAxios } = useAuth()
  const api = useRef(getAdminAxios()).current
  const [budget, setBudget] = useState(null)
  const [checklist, setChecklist] = useState(null)

  useEffect(() => {
    api.get(`/api/budget/couple/${coupleId}`).then(r => setBudget(r.data)).catch(() => setBudget({ items: [], budget_total: 0 }))
    api.get(`/api/checklist/couple/${coupleId}`).then(r => setChecklist(r.data)).catch(() => setChecklist([]))
  }, [api, coupleId])

  if (!budget || !checklist) return <div className="card p-6 text-sm text-slate-400">Loading…</div>

  const est = budget.items.reduce((s, i) => s + (i.estimated_cost || 0), 0)
  const actual = budget.items.reduce((s, i) => s + (i.actual_cost || 0), 0)
  const done = checklist.filter(i => i.completed).length

  return (
    <div className="space-y-5">
      <p className="flex items-start gap-2 text-sm text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-4 py-3">
        <EyeIcon className="w-5 h-5 text-slate-400 flex-shrink-0" />
        The couple’s own budget and planning checklist, from their wedding portal. View only: changes are theirs to make.
      </p>

      <div className="card overflow-hidden">
        <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold text-slate-900">Budget</h2>
          <span className="text-sm text-slate-600">
            Total {budget.budget_total ? money(budget.budget_total) : 'not set'} · Estimated {money(est)} · Spent {money(actual)}
          </span>
        </div>
        {budget.items.length === 0 ? <p className="px-5 py-6 text-sm text-slate-400">No budget items yet.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="px-5 py-2">Category</th><th className="px-5 py-2">Item</th><th className="px-5 py-2">Vendor</th>
                <th className="px-5 py-2 text-right">Estimated</th><th className="px-5 py-2 text-right">Actual</th><th className="px-5 py-2">Status</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {budget.items.map(i => (
                  <tr key={i.id}>
                    <td className="px-5 py-2.5 text-slate-500">{i.category}</td>
                    <td className="px-5 py-2.5 font-medium text-slate-800">{i.description}</td>
                    <td className="px-5 py-2.5 text-slate-500">{i.vendor_name || '—'}</td>
                    <td className="px-5 py-2.5 text-right text-slate-600">{money(i.estimated_cost)}</td>
                    <td className="px-5 py-2.5 text-right text-slate-800">{money(i.actual_cost)}</td>
                    <td className="px-5 py-2.5"><span className={`text-xs px-2 py-0.5 rounded-full font-medium ${i.paid ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>{i.paid ? 'Paid' : 'Unpaid'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card overflow-hidden">
        <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
          <h2 className="font-semibold text-slate-900">Planning checklist</h2>
          <span className="text-sm text-slate-600">{done} of {checklist.length} done</span>
        </div>
        {checklist.length === 0 ? <p className="px-5 py-6 text-sm text-slate-400">No checklist items yet.</p> : (
          <ul className="divide-y divide-slate-100">
            {checklist.map(i => (
              <li key={i.id} className="flex items-start gap-3 px-5 py-3">
                {i.completed ? <CheckCircleSolid className="w-5 h-5 text-emerald-500 flex-shrink-0" /> : <CheckCircleIcon className="w-5 h-5 text-slate-300 flex-shrink-0" />}
                <div className="min-w-0">
                  <div className={`text-sm font-medium ${i.completed ? 'line-through text-slate-400' : 'text-slate-800'}`}>{i.title}</div>
                  <div className="text-xs text-slate-400">{[i.category, i.due_date && !i.completed ? `Due ${format(parseISO(i.due_date), 'MMM d, yyyy')}` : null].filter(Boolean).join(' · ')}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
