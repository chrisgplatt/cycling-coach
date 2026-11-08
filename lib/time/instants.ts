// Wall-clock <-> real-instant conversion. intervals.icu reports a ride's start as local
// wall-clock time (start_date_local), and we compare rides against component periods that
// are real instants, so wall-clock times must be resolved against the athlete's IANA
// timezone (DST-aware) rather than compared as strings.

const WITH_ZONE = /(Z|[+-]\d{2}:?\d{2})$/i

function tzOffsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at)
  const get = (t: string) => Number(parts.find(p => p.type === t)?.value)
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
  return asUtc - Math.floor(at.getTime() / 1000) * 1000
}

/** "2026-11-08T17:30[:00]" read as wall-clock time in `timeZone` -> the real instant. */
export function localWallToInstant(local: string, timeZone: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(local)
  if (!m) return null
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], Number(m[6] ?? 0))
  try {
    // Two passes so the offset is taken at the resolved instant, which is what makes
    // times around a DST change come out right.
    let t = wall - tzOffsetMs(new Date(wall), timeZone)
    t = wall - tzOffsetMs(new Date(t), timeZone)
    return new Date(t)
  } catch {
    return null // unknown timezone name
  }
}

/** Midnight at the start of `date` (YYYY-MM-DD) in `timeZone`. */
export function startOfLocalDay(date: string, timeZone: string): Date | null {
  return localWallToInstant(`${date}T00:00:00`, timeZone)
}

/**
 * The real instant an activity started. Prefers a UTC timestamp when intervals.icu
 * supplies one (it carries its own zone designator), else resolves the local start
 * time against the athlete's timezone.
 */
export function activityStartInstant(
  a: { start_date_utc?: string | null; start_date_local: string },
  timeZone: string,
): Date | null {
  if (a.start_date_utc && WITH_ZONE.test(a.start_date_utc)) {
    const d = new Date(a.start_date_utc)
    if (!Number.isNaN(d.getTime())) return d
  }
  return localWallToInstant(a.start_date_local, timeZone)
}
