import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useAuth } from '../contexts/AuthContext'

// Email between the venue Gmail and this couple, newest first, as the CRM
// last saw it (it checks every few minutes; see server/services/gmail.js).
const when = (ts) => new Date(ts.replace(' ', 'T') + 'Z').toLocaleString('en-US', {
  timeZone: 'America/Edmonton', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
})

export default function CoupleEmails({ coupleId }) {
  const { getAdminAxios } = useAuth()
  const api = useRef(getAdminAxios()).current
  const [data, setData] = useState(null)
  const [open, setOpen] = useState({})
  const [checking, setChecking] = useState(false)

  const load = () => api.get(`/api/gmail/couple/${coupleId}`).then(r => setData(r.data))
    .catch(err => toast.error(err.response?.data?.error || 'Could not load emails'))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [coupleId])

  const checkNow = async () => {
    setChecking(true)
    try { const { data: r } = await api.post('/api/gmail/sync'); toast.success(r.saved ? `${r.saved} new email${r.saved === 1 ? '' : 's'} found` : 'Up to date'); load() }
    catch (err) { toast.error(err.response?.data?.error || 'Could not check Gmail') }
    finally { setChecking(false) }
  }

  if (!data) return <div className="card p-5 text-sm text-slate-400">Loading…</div>
  const { status, emails } = data
  return (
    <div className="card p-5 space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-[12rem]">
          <h2 className="font-semibold text-slate-800">Emails</h2>
          <p className="text-xs text-slate-500">
            {status.connected
              ? <>From {status.email}. {status.last_sync_at ? `Last checked ${when(status.last_sync_at)}.` : 'Not checked yet.'}</>
              : <>Gmail is not connected, so only emails saved earlier show here. <Link to="/settings#gmail" className="underline">Connect it in Settings</Link>.</>}
          </p>
        </div>
        {status.connected && <button className="btn-secondary" onClick={checkNow} disabled={checking}>{checking ? 'Checking…' : 'Check now'}</button>}
      </div>
      {emails.length === 0 ? (
        <p className="text-sm text-slate-400">No emails with this couple yet.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {emails.map(e => (
            <li key={e.id} className="py-3">
              <button type="button" className="w-full text-left" onClick={() => setOpen(o => ({ ...o, [e.id]: !o[e.id] }))} aria-expanded={!!open[e.id]}>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${e.direction === 'out' ? 'bg-emerald-50 text-emerald-700' : 'bg-sky-50 text-sky-700'}`}>
                    {e.direction === 'out' ? 'Venue sent' : 'Couple sent'}
                  </span>
                  <span className="text-sm font-medium text-slate-800 flex-1 min-w-0 break-words">{e.subject || '(no subject)'}</span>
                  <span className="text-xs text-slate-400">{when(e.sent_at)}</span>
                </div>
                <p className="text-xs text-slate-500 mt-1">{e.direction === 'out' ? `To ${e.to_addrs}` : `From ${e.from_name ? `${e.from_name} <${e.from_addr}>` : e.from_addr}`}</p>
                {!open[e.id] && <p className="text-sm text-slate-500 mt-1 line-clamp-2">{e.snippet}</p>}
              </button>
              {open[e.id] && <div className="mt-2 text-sm text-slate-700 whitespace-pre-wrap break-words bg-slate-50 rounded p-3 max-h-[32rem] overflow-y-auto">{e.body || e.snippet || '(no text)'}</div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
