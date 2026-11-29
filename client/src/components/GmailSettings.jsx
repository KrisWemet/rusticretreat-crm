import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useAuth } from '../contexts/AuthContext'

// Connect the venue Gmail so the CRM can see correspondence with couples
// (server/services/gmail.js). Read-only; only an admin connects or disconnects.
const when = (ts) => new Date(ts.replace(' ', 'T') + 'Z').toLocaleString('en-US', { timeZone: 'America/Edmonton', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export default function GmailSettings() {
  const { getAdminAxios, user } = useAuth()
  const api = useRef(getAdminAxios()).current
  const isAdmin = user?.role === 'admin'
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)
  const [params, setParams] = useSearchParams()

  const load = () => api.get('/api/gmail/status').then(r => setStatus(r.data)).catch(() => setStatus(null))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [])
  // Back from Google's sign-in page.
  useEffect(() => {
    const g = params.get('gmail')
    if (!g) return
    if (g === 'connected') toast.success('Gmail connected. The first check is running now.')
    else toast.error(params.get('reason') || 'Gmail was not connected', { duration: 10000 })
    params.delete('gmail'); params.delete('reason'); setParams(params, { replace: true })
    setTimeout(load, 4000)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const connect = async () => {
    setBusy(true)
    try { const { data } = await api.post('/api/gmail/connect'); window.location.href = data.url }
    catch (err) { toast.error(err.response?.data?.error || 'Could not start the Google sign-in'); setBusy(false) }
  }
  const checkNow = async () => {
    setBusy(true)
    try { const { data } = await api.post('/api/gmail/sync'); toast.success(data.saved ? `${data.saved} new email${data.saved === 1 ? '' : 's'} with couples` : 'Up to date'); load() }
    catch (err) { toast.error(err.response?.data?.error || 'Could not check Gmail'); load() }
    finally { setBusy(false) }
  }
  const disconnect = async () => {
    if (!confirm('Disconnect Gmail? The CRM stops seeing new emails. Emails already saved on couples’ pages stay.')) return
    try { await api.post('/api/gmail/disconnect'); toast.success('Gmail disconnected'); load() }
    catch (err) { toast.error(err.response?.data?.error || 'Could not disconnect') }
  }

  if (!status) return null
  const r = status.last_result
  return (
    <div id="gmail" className="card p-5 space-y-3">
      <h2 className="font-semibold text-slate-800">Venue Gmail</h2>
      <p className="text-sm text-slate-500">
        The CRM checks the venue Gmail every 5 minutes and saves emails to and from couples on their page (Emails tab). Email with anyone who is not a couple in the CRM is not saved.
        When the venue emails a couple, the CRM marks them contacted and ticks off their “Follow up on …” tasks. A couple’s email with no reply after a day shows on the dashboard and in the morning email.
        The CRM can only read; it never sends, deletes or changes anything in Gmail.
      </p>
      {status.connected ? (
        <>
          <p className="text-sm text-slate-700">Connected to <strong>{status.email}</strong>{status.connected_at ? ` since ${when(status.connected_at)}` : ''}.</p>
          <p className="text-xs text-slate-500">
            {status.last_sync_at ? `Last checked ${when(status.last_sync_at)}` : 'Not checked yet'}
            {r && !status.last_error ? ` · looked at ${r.looked_at} email${r.looked_at === 1 ? '' : 's'}, saved ${r.saved}` : ''}
          </p>
          {status.last_error && <p className="text-sm text-red-600">Last check failed: {status.last_error}</p>}
          <div className="flex flex-wrap gap-2">
            <button className="btn-secondary" onClick={checkNow} disabled={busy}>{busy ? 'Checking…' : 'Check now'}</button>
            {isAdmin && <button className="btn-ghost" onClick={connect} disabled={busy}>Reconnect</button>}
            {isAdmin && <button className="btn-ghost text-red-600" onClick={disconnect}>Disconnect</button>}
          </div>
        </>
      ) : !status.configured ? (
        <p className="text-sm text-amber-700">Not set up yet: the Google sign-in keys (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) need adding in Railway first.</p>
      ) : isAdmin ? (
        <div className="space-y-2">
          <p className="text-xs text-slate-500">Sign in as the venue Gmail account. Google warns that the app isn’t verified (it’s the venue’s own); choose Advanced → Go to the CRM, then allow reading email.</p>
          <button className="btn-primary" onClick={connect} disabled={busy}>Connect Gmail</button>
        </div>
      ) : <p className="text-sm text-slate-500">Not connected. An admin can connect it here.</p>}
    </div>
  )
}
