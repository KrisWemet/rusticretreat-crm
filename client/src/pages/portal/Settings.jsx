import { useState, useEffect } from 'react'
import { useAuth } from '../../contexts/AuthContext'
import { KeyIcon, UserCircleIcon, CheckCircleIcon, PhoneIcon } from '@heroicons/react/24/outline'
import toast from 'react-hot-toast'
import { VENUE_EMAIL_LINK } from '../../utils/venueContact'

export default function Settings() {
  const { couple, getCoupleAxios } = useAuth()
  const [form, setForm] = useState({ current_password: '', new_password: '', confirm_password: '' })
  const [submitting, setSubmitting] = useState(false)
  const f = (k) => (e) => setForm(p => ({ ...p, [k]: e.target.value }))
  // Phone numbers the couple keeps up to date themselves.
  const [contact, setContact] = useState(null)
  const [phones, setPhones] = useState({ phone: '', partner2_phone: '' })
  const [savingPhones, setSavingPhones] = useState(false)
  useEffect(() => {
    getCoupleAxios().get('/api/portal/contact').then(r => {
      setContact(r.data); setPhones({ phone: r.data.phone || '', partner2_phone: r.data.partner2_phone || '' })
    }).catch(() => {})
  }, [])
  const savePhones = async (e) => {
    e.preventDefault(); setSavingPhones(true)
    try {
      const r = await getCoupleAxios().put('/api/portal/contact', phones)
      setContact(r.data); toast.success('Phone numbers saved')
    } catch { toast.error('Could not save your phone numbers') } finally { setSavingPhones(false) }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (form.new_password !== form.confirm_password) {
      toast.error('New passwords do not match')
      return
    }
    if (form.new_password.length < 10) {
      toast.error('New password must be at least 10 characters')
      return
    }
    setSubmitting(true)
    try {
      await getCoupleAxios().post('/api/portal/change-password', {
        current_password: form.current_password,
        new_password: form.new_password,
      })
      toast.success('Password updated!')
      setForm({ current_password: '', new_password: '', confirm_password: '' })
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to update password')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-2xl">
      <div>
        <h1 className="page-title">Account Settings</h1>
        <p className="page-subtitle">Manage your portal account</p>
      </div>

      {/* Account info */}
      <div className="card p-5">
        <div className="flex items-center gap-2 mb-4">
          <UserCircleIcon className="w-5 h-5 text-slate-400" />
          <h2 className="text-sm font-semibold text-slate-700">Account Details</h2>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          <div>
            <div className="text-xs text-slate-400 mb-0.5">Couple</div>
            <div className="font-medium text-slate-800">{couple?.partner1_name} & {couple?.partner2_name}</div>
          </div>
          <div>
            <div className="text-xs text-slate-400 mb-0.5">Login Email</div>
            <div className="font-medium text-slate-800">{couple?.email}</div>
          </div>
        </div>
      </div>

      {/* Contact details */}
      <form onSubmit={savePhones} className="card p-5 space-y-4">
        <div className="flex items-center gap-2">
          <PhoneIcon className="w-5 h-5 text-slate-400" />
          <h2 className="text-sm font-semibold text-slate-700">Your phone numbers</h2>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="settings-phone-1" className="label">{contact?.partner1_name || 'Partner 1'}</label>
            <input id="settings-phone-1" type="tel" inputMode="tel" autoComplete="tel" className="input-field" value={phones.phone} onChange={e => setPhones(p => ({ ...p, phone: e.target.value }))} placeholder="780-555-0100" />
          </div>
          <div>
            <label htmlFor="settings-phone-2" className="label">{contact?.partner2_name || 'Partner 2'}</label>
            <input id="settings-phone-2" type="tel" inputMode="tel" className="input-field" value={phones.partner2_phone} onChange={e => setPhones(p => ({ ...p, partner2_phone: e.target.value }))} placeholder="780-555-0101" />
          </div>
        </div>
        <p className="text-xs text-slate-500">
          Your emails ({[contact?.email, contact?.partner2_email].filter(Boolean).join(' and ') || '—'}) are how you sign in and where we send your documents.
          To change one, <a href={VENUE_EMAIL_LINK} className="text-rose-600 hover:underline">email Rustic Retreat</a> or text your coordinator.
        </p>
        <button type="submit" disabled={savingPhones} className="btn-primary">{savingPhones ? 'Saving…' : 'Save phone numbers'}</button>
      </form>

      {/* Change password */}
      <form onSubmit={handleSubmit} className="card p-5 space-y-4">
        <div className="flex items-center gap-2">
          <KeyIcon className="w-5 h-5 text-slate-400" />
          <h2 className="text-sm font-semibold text-slate-700">Change Password</h2>
        </div>

        <div>
          <label htmlFor="settings-current-password-1" className="label">Current Password</label>
          <input id="settings-current-password-1" name="settings-current-password-1"
            type="password"
            required
            value={form.current_password}
            onChange={f('current_password')}
            className="input-field"
            autoComplete="current-password"
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="settings-new-password-2" className="label">New Password</label>
            <input id="settings-new-password-2" name="settings-new-password-2"
              type="password"
              required
              minLength={10}
              value={form.new_password}
              onChange={f('new_password')}
              className="input-field"
              autoComplete="new-password"
            />
          </div>
          <div>
            <label htmlFor="settings-confirm-new-password-3" className="label">Confirm New Password</label>
            <input id="settings-confirm-new-password-3" name="settings-confirm-new-password-3"
              type="password"
              required
              minLength={10}
              value={form.confirm_password}
              onChange={f('confirm_password')}
              className="input-field"
              autoComplete="new-password"
            />
          </div>
        </div>
        <p className="text-xs text-slate-400">Minimum 10 characters. Use a unique password you don't use elsewhere.</p>

        <div className="flex justify-end pt-2 border-t border-slate-100">
          <button type="submit" disabled={submitting} className="btn-primary">
            {submitting ? 'Updating...' : <><CheckCircleIcon className="w-4 h-4" /> Update Password</>}
          </button>
        </div>
      </form>
    </div>
  )
}
