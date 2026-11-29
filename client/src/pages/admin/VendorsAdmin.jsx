import { useState, useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import VendorDirectory from '../../components/VendorDirectory'
import { useAuth } from '../../contexts/AuthContext'
import { BuildingStorefrontIcon, PhoneIcon, EnvelopeIcon, GlobeAltIcon } from '@heroicons/react/24/outline'
import toast from 'react-hot-toast'

// Every couple's vendors, as each couple keeps them in their portal: staff
// view them here but do not change them (owner, Nov 2026).
function CouplesVendors() {
  const { getAdminAxios } = useAuth()
  const [vendors, setVendors] = useState([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')

  const fetchData = async () => {
    const api = getAdminAxios()
    const vRes = await api.get('/api/vendors')
    setVendors(vRes.data)
  }

  useEffect(() => { fetchData().catch(err => toast.error(err.response?.data?.error || 'Could not load vendors. Check your connection and refresh.')).finally(() => setLoading(false)) }, [])

  const filtered = vendors.filter(v =>
    !search || v.business_name?.toLowerCase().includes(search.toLowerCase()) || v.vendor_type?.toLowerCase().includes(search.toLowerCase())
  )

  const byCouple = filtered.reduce((acc, v) => {
    const key = v.couple_id
    if (!acc[key]) acc[key] = { name: `${v.partner1_name} & ${v.partner2_name}`, vendors: [] }
    acc[key].vendors.push(v)
    return acc
  }, {})

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Every couple’s vendors</h2>
          <p className="page-subtitle">{vendors.length} vendors across all clients, as each couple keeps them in their portal. View only: changes are the couple’s to make.</p>
        </div>
      </div>

      {/* Search */}
      <div className="relative max-w-sm">
        <BuildingStorefrontIcon className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input
          type="text"
          id="vendors-search" name="vendors-search" aria-label="Search vendors" placeholder="Search vendors..."
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="input-field pl-9"
        />
      </div>

      {loading ? (
        <div className="flex justify-center py-12"><div className="animate-spin rounded-full h-7 w-7 border-2 border-rose-200 border-t-rose-600" /></div>
      ) : Object.keys(byCouple).length === 0 ? (
        <div className="card py-16 text-center">
          <BuildingStorefrontIcon className="w-12 h-12 text-slate-200 mx-auto mb-3" />
          <p className="text-slate-400">No vendors yet. Vendors couples add in their portal appear here.</p>
        </div>
      ) : (
        <div className="space-y-5">
          {Object.entries(byCouple).map(([coupleId, { name, vendors: cvs }]) => (
            <div key={coupleId} className="card overflow-x-auto">
              <div className="px-5 py-3.5 border-b border-slate-50 bg-slate-50/50 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-800">{name}</h2>
                <span className="text-xs text-slate-400">{cvs.length} vendor{cvs.length !== 1 ? 's' : ''}</span>
              </div>
              <table className="table">
                <thead>
                  <tr>
                    <th>Business</th>
                    <th>Type</th>
                    <th>Contact</th>
                    <th>Reach</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {cvs.map(v => (
                    <tr key={v.id}>
                      <td>
                        <div className="font-medium text-slate-800">{v.business_name}</div>
                        {v.contact_name && <div className="text-xs text-slate-400">{v.contact_name}</div>}
                      </td>
                      <td className="text-slate-600">{v.vendor_type}</td>
                      <td>
                        <div className="space-y-0.5">
                          {v.phone && <div className="flex items-center gap-1.5 text-xs text-slate-500"><PhoneIcon className="w-3 h-3" />{v.phone}</div>}
                          {v.email && <div className="flex items-center gap-1.5 text-xs text-slate-500"><EnvelopeIcon className="w-3 h-3" />{v.email}</div>}
                        </div>
                      </td>
                      <td>
                        {v.website && (
                          <a href={v.website} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-xs text-rose-600 hover:text-rose-700">
                            <GlobeAltIcon className="w-3.5 h-3.5" />Website
                          </a>
                        )}
                      </td>
                      <td>
                        <span className={`text-xs px-2.5 py-1 rounded-full font-medium ${v.booked ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                          {v.booked ? 'Booked' : 'Considering'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}

    </div>
  )
}

// Two lists: the venue's own directory of vendors it knows and recommends, and
// every vendor each couple has booked.
export default function VendorsAdmin() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'couples' ? 'couples' : 'directory'
  return (
    <div className="p-6 space-y-5 max-w-7xl">
      <div>
        <h1 className="page-title">Vendors</h1>
        <p className="page-subtitle">Your vendor directory, and who each couple has booked.</p>
      </div>
      <div role="tablist" aria-label="Vendor lists" className="flex gap-1 border-b border-slate-200">
        {[['directory', 'Vendor directory'], ['couples', 'Couples’ vendors']].map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setParams(k === 'directory' ? {} : { tab: k }, { replace: true })}
            className={`px-3.5 py-2 text-sm font-medium border-b-2 -mb-px ${tab === k ? 'border-rose-600 text-rose-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'directory' ? <VendorDirectory /> : <CouplesVendors />}
    </div>
  )
}
