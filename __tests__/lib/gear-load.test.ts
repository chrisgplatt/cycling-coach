import { loadGearState } from '@/lib/gear/load'

type Row = Record<string, unknown>

function makeSupabase(workouts: Row[], timezone: string | null = 'Europe/London') {
  const listChain = (data: Row[]) => ({ eq: async () => ({ data, error: null }) })
  return {
    from: (table: string) => {
      if (table === 'user_profile') {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: timezone ? { timezone } : null }) }) }) }
      }
      if (table === 'workouts') {
        const q: Record<string, unknown> = {}
        q.select = () => q
        q.eq = () => q
        q.not = () => q
        q.order = () => q
        q.range = async () => ({ data: workouts, error: null })
        return q
      }
      return { select: () => listChain([]) }
    },
  } as never
}

const base = { bike_id: 'b1', duration_minutes: 60, actual_duration_minutes: 60, activity_metrics: { distance_m: 40_000 } }

describe('loadGearState ride instants', () => {
  it('uses the resolved started_at as the ride instant', async () => {
    const state = await loadGearState(makeSupabase([{ ...base, date: '2026-11-08', started_at: '2026-11-08T07:30:00+00:00' }]), 'u1')
    expect(state.rides[0].at).toBe(Date.parse('2026-11-08T07:30:00Z'))
  })

  it('places a ride with no resolved start at the start of its local day, in the athlete timezone', async () => {
    const state = await loadGearState(makeSupabase([{ ...base, date: '2026-07-08', started_at: null }]), 'u1')
    expect(new Date(state.rides[0].at).toISOString()).toBe('2026-07-07T23:00:00.000Z') // BST midnight
  })

  it('defaults to Europe/London when the profile has no timezone', async () => {
    const state = await loadGearState(makeSupabase([{ ...base, date: '2026-07-08', started_at: null }], null), 'u1')
    expect(new Date(state.rides[0].at).toISOString()).toBe('2026-07-07T23:00:00.000Z')
  })
})
