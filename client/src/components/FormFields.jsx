import { defaultCheckOut } from '../utils/packageDates'

// A form's questions as inputs. Shared by the staff fill-in screen and the
// public page couples open from their private link, so both show the same
// questions the same way. Checkbox answers are stored as 'Yes' / 'No', as the
// portal does.
export function parseOptions(options) {
  if (!options) return []
  try { const v = JSON.parse(options); return Array.isArray(v) ? v : [] } catch { return String(options).split(',').map(s => s.trim()).filter(Boolean) }
}

// The booking questionnaire: choosing a check-in date and package fills in the
// check-out date the package implies (3-Day Weekend: Friday to Sunday), as New
// Booking does. A check-out date typed by hand is left alone.
function fillCheckOut(fields, prev, next) {
  const id = (key) => fields.find(f => f.field_key === key)?.id
  const ci = id('checkinDate'), co = id('checkoutDate'), pk = id('package')
  if (!ci || !co || !pk) return next
  // Only a new check-in date or package moves check-out; typing check-out itself does not.
  if (next[ci] === prev[ci] && next[pk] === prev[pk]) return next
  const before = defaultCheckOut(prev[ci], prev[pk])
  const after = defaultCheckOut(next[ci], next[pk])
  const untouched = !prev[co] || prev[co] === before
  return after && untouched ? { ...next, [co]: after } : next
}

export default function FormFields({ fields, values, onChange, inputClass = 'input-field' }) {
  const set = (id) => (v) => onChange(fillCheckOut(fields, values, { ...values, [id]: v }))
  return (
    <div className="space-y-4">
      {fields.map(field => {
        const id = `form-field-${field.id}`
        const val = values[field.id] ?? ''
        const change = set(field.id)
        const label = (
          <>
            <label htmlFor={id} className="block text-sm font-medium text-slate-700 mb-1">
              {field.label}{field.required ? <span className="text-red-500"> *</span> : null}
            </label>
            {field.help_text && <p id={`${id}-help`} className="text-xs text-slate-500 -mt-0.5 mb-1.5">{field.help_text}</p>}
          </>
        )
        // A section heading (and its intro) shown above the question that starts it.
        const section = field.section_title ? (
          <div className="pt-4 first:pt-0 border-t border-slate-200 first:border-t-0">
            <h2 className="text-base font-semibold text-slate-800">{field.section_title}</h2>
            {field.section_intro && <p className="text-sm text-slate-600 mt-1 bg-stone-50 border border-stone-200 rounded-lg p-3">{field.section_intro}</p>}
          </div>
        ) : null
        let input
        switch (field.field_type) {
          case 'textarea': input = <textarea id={id} rows={3} className={`${inputClass} resize-y`} value={val} onChange={e => change(e.target.value)} />; break
          case 'number': input = <input id={id} type="number" className={inputClass} value={val} onChange={e => change(e.target.value)} />; break
          case 'date': input = <input id={id} type="date" className={inputClass} value={val} onChange={e => change(e.target.value)} />; break
          case 'select': {
            const opts = parseOptions(field.options)
            input = (
              <select id={id} className={inputClass} value={val} onChange={e => change(e.target.value)}>
                <option value="">Choose…</option>
                {[...opts, ...(val && !opts.includes(val) ? [val] : [])].map(o => <option key={o} value={o}>{o}</option>)}
              </select>
            )
            break
          }
          case 'checkbox': input = (
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input id={id} type="checkbox" checked={val === 'Yes'} onChange={e => change(e.target.checked ? 'Yes' : 'No')} className="w-4 h-4 accent-rose-600" /> Yes
            </label>
          ); break
          default: input = <input id={id} type="text" className={inputClass} value={val} onChange={e => change(e.target.value)} />
        }
        return <div key={field.id} className="space-y-3">{section}<div>{label}{input}</div></div>
      })}
    </div>
  )
}
