import { NextResponse } from 'next/server'
import { createSupabaseServerClient } from '@/lib/supabase-server'
import { IntervalsClient } from '@/lib/intervals/client'
import { importUnplannedRides } from '@/lib/intervals/import-rides'
import { backfillRideStartTimes } from '@/lib/intervals/start-times'
import { matchWorkoutsToActivities, excludeClaimedActivities } from '@/lib/sync/match-workouts'
import { resolveFallbackFtpForWorkout } from '@/lib/ftp/resolve-ftp'
import { backfillActivityMetrics } from '@/lib/intervals/enrich'
import { assignBikesToRides } from '@/lib/gear/assign-bikes'
import { notifyDueTriggers } from '@/lib/gear/notify'
import { maybeGenerateProgressBrief } from '@/lib/progress/brief-generator'
import { GarminClient } from '@/lib/garmin/client'
import { batchMaxHeartRate } from '@/lib/max-hr'
import type { ICUActivity, GarminWellness } from '@/types'
import { setUsageContext } from '@/lib/claude/usage-log'

async function syncGarmin(
  supabase: Awaited<ReturnType<typeof import('@/lib/supabase-server').createSupabaseServerClient>>,
  userId: string,
  garminEmail: string,
  garminPassword: string,
  todayStr: string,
): Promise<GarminWellness | null> {
  // Always do a fresh SSO login — the wellness endpoints (connect.garmin.com) require
  // session cookies established by gc.login().
  let client: GarminClient
  try {
    client = await GarminClient.fromCredentials(garminEmail, garminPassword)
  } catch (err) {
    console.error('[sync] Garmin auth failed:', err)
    return null
  }

  const [readinessData, status, batteryData, stressData, sleepData, lastSync] = await Promise.all([
    client.getTrainingReadiness(todayStr),
    client.getTrainingStatus(todayStr),
    client.getBodyBattery(todayStr),
    client.getDailyStress(todayStr),
    client.getSleepMetrics(todayStr),
    client.getLastDeviceSync(),
  ])

  const row = {
    user_id: userId,
    date: todayStr,
    garmin_training_readiness: readinessData.score,
    garmin_recovery_time_mins: readinessData.recoveryTimeMins,
    garmin_training_status: status,
    garmin_body_battery_current: batteryData.current,
    garmin_body_battery_charged: batteryData.charged,
    garmin_body_battery_drained: batteryData.drained,
    garmin_stress_avg: stressData.avg,
    garmin_stress_max: stressData.max,
    garmin_hrv_overnight: sleepData.overnightHrv,
    garmin_hrv_status: sleepData.hrvGarminStatus,
    garmin_resting_hr: sleepData.restingHr,
    garmin_sleep_deep_secs: sleepData.deepSecs,
    garmin_sleep_light_secs: sleepData.lightSecs,
    garmin_sleep_rem_secs: sleepData.remSecs,
    garmin_sleep_awake_secs: sleepData.awakeSecs,
    garmin_sleep_respiration_avg: sleepData.respirationAvg,
    synced_at: new Date().toISOString(),
  }

  await supabase
    .from('garmin_wellness')
    .upsert(row, { onConflict: 'user_id,date' })
    .then(() => {}, (err: unknown) => console.error('[sync] garmin_wellness upsert failed:', err))

  // Only overwrite the last-known sync fields when we actually got a fresh value —
  // a failed/empty fetch must not erase the last known-good timestamp.
  if (lastSync.lastSyncTime !== null) {
    await supabase
      .from('user_profile')
      .update({
        garmin_last_sync_at: lastSync.lastSyncTime,
        garmin_last_sync_device: lastSync.deviceName,
      })
      .eq('user_id', userId)
      .then(() => {}, (err: unknown) => console.error('[sync] garmin last-sync update failed:', err))
  }

  return {
    date: todayStr,
    garmin_training_readiness: readinessData.score,
    garmin_recovery_time_mins: readinessData.recoveryTimeMins,
    garmin_training_status: status,
    garmin_body_battery_current: batteryData.current,
    garmin_body_battery_charged: batteryData.charged,
    garmin_body_battery_drained: batteryData.drained,
    garmin_stress_avg: stressData.avg,
    garmin_stress_max: stressData.max,
    garmin_hrv_overnight: sleepData.overnightHrv,
    garmin_hrv_status: sleepData.hrvGarminStatus,
    garmin_resting_hr: sleepData.restingHr,
    garmin_sleep_deep_secs: sleepData.deepSecs,
    garmin_sleep_light_secs: sleepData.lightSecs,
    garmin_sleep_rem_secs: sleepData.remSecs,
    garmin_sleep_awake_secs: sleepData.awakeSecs,
    garmin_sleep_respiration_avg: sleepData.respirationAvg,
  }
}

export async function POST(req: Request) {
  // ?deep=1 runs a one-time backfill over ALL completed history (not just 90 days),
  // so older rides get distributions too. Routine syncs stay scoped to 90 days.
  const deep = new URL(req.url).searchParams.get('deep') === '1'

  const supabase = await createSupabaseServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  setUsageContext({ userId: user.id, trigger: 'user', route: '/api/sync' })

  const { data: profile } = await supabase
    .from('user_profile')
    .select('intervals_icu_athlete_id, intervals_icu_api_key, current_ftp, weight_kg, goals, min_sessions_per_week, garmin_email, garmin_password, timezone')
    .maybeSingle()

  if (!profile?.intervals_icu_athlete_id || !profile?.intervals_icu_api_key) {
    return NextResponse.json({ error: 'intervals.icu not configured in settings' }, { status: 400 })
  }

  const client = new IntervalsClient(profile.intervals_icu_athlete_id, profile.intervals_icu_api_key)

  try {
    const syncData = await client.sync(6)

    const syncedActivityIds = syncData.activities.map(a => a.id)
    const claimedActivityIds = new Set<string>()
    if (syncedActivityIds.length) {
      const { data: claimedRows } = await supabase
        .from('workouts')
        .select('icu_activity_id')
        .in('icu_activity_id', syncedActivityIds)
      for (const r of claimedRows ?? []) claimedActivityIds.add(r.icu_activity_id as string)
    }
    const matchableActivities = excludeClaimedActivities(syncData.activities, claimedActivityIds)

    const actsByDate = new Map<string, ICUActivity[]>()
    for (const act of matchableActivities) {
      const date = act.start_date_local.split('T')[0]
      const existing = actsByDate.get(date) ?? []
      actsByDate.set(date, [...existing, act])
    }

    const batchMaxHr = batchMaxHeartRate(
      syncData.activities.map(a => ({ max_heartrate: a.max_heartrate ?? null }))
    )
    if (batchMaxHr > 0) {
      const { data: profileRow } = await supabase
        .from('user_profile')
        .select('observed_max_hr')
        .eq('user_id', user.id)
        .maybeSingle()
      if (batchMaxHr > (profileRow?.observed_max_hr ?? 0)) {
        await supabase.from('user_profile').update({ observed_max_hr: batchMaxHr }).eq('user_id', user.id)
      }
    }

    const { data: pending } = await supabase
      .from('workouts')
      .select('id, date, created_at, plan_id')
      .in('status', ['planned', 'needs_review'])
      .is('icu_activity_id', null)

    if (pending?.length) {
      const matches = matchWorkoutsToActivities(pending, actsByDate)
      await Promise.all(
        matches.map(async m => {
          const ftpAtCompletion = m.ftp_at_completion ?? await resolveFallbackFtpForWorkout(supabase, m.date, m.plan_id)
          return supabase
            .from('workouts')
            .update({
              icu_activity_id: m.icu_activity_id,
              tss: m.tss,
              actual_duration_minutes: m.actual_duration_minutes,
              status: m.status,
              ftp_at_completion: ftpAtCompletion,
            })
            .eq('id', m.id)
        })
      )
    }

    // Create workout rows for unplanned rides not already in the DB
    await importUnplannedRides(supabase, user.id, syncData.activities)

    // Resolve each ride's real start instant. Gear usage periods are measured against it, so
    // this must run before bike assignment and the due-reminder check below. Non-fatal.
    try {
      await backfillRideStartTimes(supabase, client, user.id, (profile.timezone as string | null) ?? 'Europe/London', syncData.activities)
    } catch (err) {
      console.error('[sync] ride start-time backfill failed:', err)
    }

    // Self-healing: enrich completed rides (incl. those just imported/matched) with
    // power/terrain/interval detail. Capped per run; newest first. Non-fatal.
    // The result is surfaced in the response so backfill progress is observable.
    let backfill: import('@/lib/intervals/enrich').BackfillResult | { error: string } | null = null
    try {
      backfill = await backfillActivityMetrics(supabase, client, user.id, { allTime: deep })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[sync] activity-metrics backfill failed:', err)
      backfill = { error: message }
    }

    // Bike assignment needs is_indoor from enrichment, so it runs after it. Non-fatal.
    try {
      await assignBikesToRides(supabase, user.id)
      await notifyDueTriggers(supabase, user.id)
    } catch (err) {
      console.error('[sync] gear assignment/notifications failed:', err)
    }

    // Generate progress brief (4h debounce, non-fatal)
    if (profile.current_ftp && profile.weight_kg) {
      try {
        await maybeGenerateProgressBrief(supabase, user.id, syncData, {
          current_ftp: profile.current_ftp,
          weight_kg: profile.weight_kg,
          goals: profile.goals ?? '',
        }, client)
      } catch { /* non-fatal — brief generation failure must not block sync */ }
    }

    const todayStr = new Date().toISOString().split('T')[0]

    // Garmin sync (sequential after intervals.icu, non-fatal)
    let garmin_today: GarminWellness | null = null
    if (profile.garmin_email && profile.garmin_password) {
      try {
        garmin_today = await syncGarmin(
          supabase,
          user.id,
          profile.garmin_email,
          profile.garmin_password,
          todayStr,
        )
      } catch (err) {
        console.error('[sync] Garmin sync error:', err)
      }
    }

    // Pre-warm weather cache for up to 5 recently-completed outdoor rides that
    // don't yet have a cached row. Fire-and-forget — sync response is not delayed.
    void (async () => {
      try {
        const { fetchActivityWeather } = await import('@/lib/weather/activity-weather')
        // Get the IDs of completed workouts with an icu_activity_id
        const { data: completedWorkouts } = await supabase
          .from('workouts')
          .select('icu_activity_id')
          .eq('status', 'completed')
          .not('icu_activity_id', 'is', null)
          .order('date', { ascending: false })
          .limit(20)

        if (!completedWorkouts?.length) return

        const allIds = completedWorkouts.map(w => w.icu_activity_id as string)

        // Filter to IDs not yet cached
        const { data: cached } = await supabase
          .from('activity_weather')
          .select('activity_id')
          .in('activity_id', allIds)

        const cachedSet = new Set((cached ?? []).map(r => r.activity_id as string))
        const uncached = allIds.filter(id => !cachedSet.has(id)).slice(0, 5)

        if (!uncached.length) return

        for (const activityId of uncached) {
          try {
            await fetchActivityWeather(activityId, user.id, client, supabase)
          } catch { /* non-fatal — individual failures must not abort the loop */ }
        }
      } catch { /* non-fatal — pre-warm must not affect sync response */ }
    })()

    return NextResponse.json({
      ...syncData,
      athlete_id: profile.intervals_icu_athlete_id,
      backfill,
      ...(garmin_today ? { garmin_today } : {}),
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Sync failed'
    return NextResponse.json({ error: message }, { status: 502 })
  }
}
