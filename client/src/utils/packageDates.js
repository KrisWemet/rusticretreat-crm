// Mirrors server/services/bookingRules.js: how many days each package runs,
// counted from check-in (3-Day Weekend: Friday to Sunday).
const LENGTHS = [
  [/\b3[-\s]?day\b/i, 3],
  [/\b5[-\s]?day\b/i, 5],
  [/\bmidweek\b/i, 1],
]

export function packageLength(name) {
  for (const [re, days] of LENGTHS) if (re.test(String(name || ''))) return days
  return null
}

// The check-out date the package implies, or '' when it can't be worked out.
export function defaultCheckOut(checkIn, packageName) {
  const days = packageLength(packageName)
  if (!days || !/^\d{4}-\d{2}-\d{2}$/.test(String(checkIn || ''))) return ''
  const d = new Date(`${checkIn}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days - 1)
  return d.toISOString().slice(0, 10)
}

// When check-in or the package changes, fill in check-out to match, unless
// staff have typed a date of their own (anything other than the previous
// suggestion), which is left alone.
export function withCheckOut(prev, next) {
  const before = defaultCheckOut(prev.event_date, prev.package_name)
  const after = defaultCheckOut(next.event_date, next.package_name)
  const untouched = !prev.end_date || prev.end_date === before
  return after && untouched ? { ...next, end_date: after } : next
}
