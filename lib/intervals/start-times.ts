import type { SupabaseClient } from '@supabase/supabase-js'
import type { ICUActivity } from '@/types'
import type { IntervalsClient } from '@/lib/intervals/client'
import { activityStartInstant, startOfLocalDay } from '@/lib/time/instants'
import { addDaysUtc } from '@/lib/plan/forecast'

const CHUNK = 20

export interface StartTimeResult { resolved: number; fallback: number }

/**
 * Gives every linked completed ride its real start instant (workouts.started_at), which
 * component usage periods are measured against. Uses the activities the caller already
 * fetched, then one intervals.icu list request for any older ones. A ride whose activity is
 * no longer in intervals.icu gets the start of its local day so it isn't re-queried on
 * every sync. Idempotent: only rides with no started_at are touched.
 */
export async function backfillRideStartTimes(
  supabase: SupabaseClient,
  client: Pick<IntervalsClient, 'getActivities'>,
  userId: string,
  timeZone: string,
  known: ICUActivity[] = [],
): Promise<StartTimeResult> {
  const { data: rows, error } = await supabase
    .from('workouts')
    .select('id, date, icu_activity_id')
    .eq('user_id', userId)
    .in('status', ['completed', 'needs_review'])
    .not('icu_activity_id', 'is', null)
    .is('started_at', null)
    .limit(2000)
  if (error) throw new Error(`Failed to load rides missing a start time: ${error.message}`)
  const missing = (rows ?? []) as Array<{ id: string; date: string; icu_activity_id: string }>
  if (!missing.length) return { resolved: 0, fallback: 0 }

  const instants = new Map<string, Date>()
  const learn = (acts: ICUActivity[]) => {
    for (const a of acts) {
      const d = activityStartInstant(a, timeZone)
      if (d) instants.set(a.id, d)
    }
  }
  learn(known)

  let listFetched = false
  const unresolved = missing.filter(r => !instants.has(r.icu_activity_id))
  if (unresolved.length) {
    const dates = unresolved.map(r => r.date).sort()
    try {
      // A day either side so a ride near midnight is never cut off by timezone.
      learn(await client.getActivities(addDaysUtc(dates[0], -1), addDaysUtc(dates[dates.length - 1], 1)))
      listFetched = true
    } catch (err) {
      console.error('[start-times] intervals.icu list failed:', err)
    }
  }

  let resolved = 0
  let fallback = 0
  const writes: Array<{ id: string; at: Date }> = []
  for (const r of missing) {
    const real = instants.get(r.icu_activity_id)
    if (real) { writes.push({ id: r.id, at: real }); resolved++; continue }
    if (!listFetched) continue // couldn't ask — try again next sync rather than guess
    const day = startOfLocalDay(r.date, timeZone)
    if (day) { writes.push({ id: r.id, at: day }); fallback++ }
  }

  for (let i = 0; i < writes.length; i += CHUNK) {
    await Promise.all(writes.slice(i, i + CHUNK).map(async w => {
      const { error: upErr } = await supabase.from('workouts').update({ started_at: w.at.toISOString() }).eq('id', w.id)
      if (upErr) console.error('[start-times] update failed:', upErr.message)
    }))
  }
  return { resolved, fallback }
}
