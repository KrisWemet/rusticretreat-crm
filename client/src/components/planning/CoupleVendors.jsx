import { useEffect, useRef, useState, useCallback } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { BuildingStorefrontIcon, PhoneIcon, EnvelopeIcon, ClockIcon, EyeIcon } from '@heroicons/react/24/outline'
import { useAuth } from '../../contexts/AuthContext'

// Who is working this wedding and when they arrive, as the couple keeps it in
// their portal. Staff see it (it prints on the event order) but do not change
// it: the portal is the couple's (owner, Nov 2026).

export default function CoupleVendors({ coupleId }) {
  const { getAdminAxios } = useAuth()
  const api = useRef(getAdminAxios()).current
  const [vendors, setVendors] = useState(null)

  const load = useCallback(async () => {
    const v = await api.get(`/api/vendors/couple/${coupleId}`)
    setVendors(v.data)
  }, [api, coupleId])
  useEffect(() => { load().catch(() => toast.error('Could not load vendors')) }, [load])

  if (!vendors) return <div className="card p-6 text-sm text-slate-400">Loading vendors…</div>

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start gap-3">
        <p className="flex-1 min-w-[16rem] flex items-start gap-2 text-sm text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-4 py-3">
          <EyeIcon className="w-5 h-5 text-slate-400 flex-shrink-0" />
          The couple keeps their vendor list in their wedding portal. You can view it here; changes are theirs to make.
        </p>
        <Link to="/vendors" className="text-xs text-rose-600 hover:underline pt-3">Your vendor directory</Link>
      </div>

      {vendors.length === 0 ? (
        <div className="card py-14 text-center">
          <BuildingStorefrontIcon className="w-12 h-12 text-slate-200 mx-auto mb-3" />
          <p className="text-slate-500 font-medium">No vendors yet</p>
          <p className="text-sm text-slate-400 mt-1">Vendors the couple adds in their portal, with when each arrives, appear here and on the event order.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {vendors.map(v => (
            <div key={v.id} className="card p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-500">{v.vendor_type}</div>
                  <div className="font-semibold text-slate-900">{v.business_name}</div>
                  {v.contact_name && <div className="text-sm text-slate-600">{v.contact_name}</div>}
                </div>
                <span className={`text-xs font-medium px-2.5 py-1 rounded-full ${v.booked ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                  {v.booked ? 'Confirmed' : 'Not confirmed'}
                </span>
              </div>
              <div className="mt-3 space-y-1 text-sm text-slate-600">
                {v.arrival_time && <div className="flex items-center gap-2"><ClockIcon className="w-4 h-4 text-slate-400" /> Arrives {v.arrival_time}</div>}
                {v.phone && <div className="flex items-center gap-2"><PhoneIcon className="w-4 h-4 text-slate-400" /><a href={`tel:${v.phone}`} className="hover:underline">{v.phone}</a></div>}
                {v.email && <div className="flex items-center gap-2"><EnvelopeIcon className="w-4 h-4 text-slate-400" /><a href={`mailto:${v.email}`} className="text-rose-600 hover:underline break-all">{v.email}</a></div>}
                {v.notes && <p className="text-xs text-slate-500 whitespace-pre-wrap pt-1">{v.notes}</p>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
