// The contract's payment schedule with real due dates, worked out from the
// check-in (setup) date as you type on the Prepare screen. Mirrors datedDue in
// server/services/contractTemplate.js, which the signing page and the printed
// copy use; keep the two the same.
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''))
const longDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

export function datedDue(text, values) {
  const checkIn = values.setup_date
  if (!isDay(checkIn)) return text
  const before = String(text).match(/^(\d+)\s+days before check-in$/i)
  if (before) {
    const d = new Date(Date.parse(`${checkIn}T00:00:00Z`) - Number(before[1]) * 86400000).toISOString().slice(0, 10)
    const signed = isDay(values.agreement_date) ? values.agreement_date : null
    if (signed && d <= signed) return `Due upon signing (${text} has passed)`
    return `${longDate(d)} (${text})`
  }
  if (/^due at check-in$/i.test(String(text))) return `Due at check-in, ${longDate(checkIn)}`
  return text
}
