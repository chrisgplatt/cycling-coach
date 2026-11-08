/** One decimal place, trailing ".0" dropped: 212 → "212", 12.345 → "12.3". */
export const fmtNum = (n: number) => String(Math.round(n * 10) / 10)

/** A stored instant in the viewer's own timezone, e.g. "8 Nov 2026, 18:00". */
export const fmtWhen = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
