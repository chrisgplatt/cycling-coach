import { backfillRideStartTimes } from '@/lib/intervals/start-times'
import type { ICUActivity } from '@/types'

function makeSupabase(rows: Array<{ id: string; date: string; icu_activity_id: string }>, updates: Array<{ id: string; started_at: string }>) {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({ in: () => ({ not: () => ({ is: () => ({ limit: async () => ({ data: rows, error: null }) }) }) }) }),
      }),
      update: (patch: { started_at: string }) => ({
        eq: async (_c: string, id: string) => { updates.push({ id, started_at: patch.started_at }); return { error: null } },
      }),
    }),
  } as never
}

const act = (id: string, local: string, utc?: string): ICUActivity => ({ id, start_date_local: local, start_date_utc: utc ?? null } as ICUActivity)

describe('backfillRideStartTimes', () => {
  it('resolves rides from activities already in hand without another request', async () => {
    const updates: Array<{ id: string; started_at: string }> = []
    const client = { getActivities: jest.fn() }
    const r = await backfillRideStartTimes(
      makeSupabase([{ id: 'w1', date: '2026-11-08', icu_activity_id: 'a1' }], updates),
      client, 'u1', 'Europe/London', [act('a1', '2026-11-08T07:30:00')],
    )
    expect(client.getActivities).not.toHaveBeenCalled()
    expect(updates).toEqual([{ id: 'w1', started_at: '2026-11-08T07:30:00.000Z' }])
    expect(r).toEqual({ resolved: 1, fallback: 0 })
  })

  it('uses the athlete timezone for a summer ride', async () => {
    const updates: Array<{ id: string; started_at: string }> = []
    await backfillRideStartTimes(
      makeSupabase([{ id: 'w1', date: '2026-07-08', icu_activity_id: 'a1' }], updates),
      { getActivities: jest.fn() }, 'u1', 'Europe/London', [act('a1', '2026-07-08T08:00:00')],
    )
    expect(updates[0].started_at).toBe('2026-07-08T07:00:00.000Z')
  })

  it('fetches older rides in one ranged request, a day either side', async () => {
    const updates: Array<{ id: string; started_at: string }> = []
    const client = { getActivities: jest.fn().mockResolvedValue([act('a1', '2026-09-01T10:00:00'), act('a2', '2026-09-10T09:00:00')]) }
    await backfillRideStartTimes(
      makeSupabase([
        { id: 'w1', date: '2026-09-01', icu_activity_id: 'a1' },
        { id: 'w2', date: '2026-09-10', icu_activity_id: 'a2' },
      ], updates),
      client, 'u1', 'Europe/London',
    )
    expect(client.getActivities).toHaveBeenCalledTimes(1)
    expect(client.getActivities).toHaveBeenCalledWith('2026-08-31', '2026-09-11')
    expect(updates.map(u => u.id).sort()).toEqual(['w1', 'w2'])
  })

  it('falls back to the start of the local day for a ride intervals.icu no longer has', async () => {
    const updates: Array<{ id: string; started_at: string }> = []
    const r = await backfillRideStartTimes(
      makeSupabase([{ id: 'w1', date: '2026-07-08', icu_activity_id: 'gone' }], updates),
      { getActivities: jest.fn().mockResolvedValue([]) }, 'u1', 'Europe/London',
    )
    expect(updates).toEqual([{ id: 'w1', started_at: '2026-07-07T23:00:00.000Z' }])
    expect(r).toEqual({ resolved: 0, fallback: 1 })
  })

  it('writes nothing for an unresolved ride when intervals.icu could not be reached', async () => {
    const updates: Array<{ id: string; started_at: string }> = []
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const r = await backfillRideStartTimes(
      makeSupabase([{ id: 'w1', date: '2026-07-08', icu_activity_id: 'a1' }], updates),
      { getActivities: jest.fn().mockRejectedValue(new Error('down')) }, 'u1', 'Europe/London',
    )
    expect(updates).toEqual([])
    expect(r).toEqual({ resolved: 0, fallback: 0 })
  })

  it('does nothing when no ride is missing a start time', async () => {
    const client = { getActivities: jest.fn() }
    expect(await backfillRideStartTimes(makeSupabase([], []), client, 'u1', 'Europe/London')).toEqual({ resolved: 0, fallback: 0 })
    expect(client.getActivities).not.toHaveBeenCalled()
  })
})
