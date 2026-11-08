import { bikeTotals, componentUsage, triggerProgress, type UsageRide } from '@/lib/gear/usage'
import type { BikeComponent, ComponentTrigger } from '@/types'

const at = (iso: string) => Date.parse(iso)
const rides: UsageRide[] = [
  { at: at('2026-09-01T08:00:00Z'), bike_id: 'b1', distance_m: 50_000, minutes: 120 },
  { at: at('2026-09-10T08:00:00Z'), bike_id: 'b1', distance_m: 100_000, minutes: 240 },
  { at: at('2026-09-20T08:00:00Z'), bike_id: 'b1', distance_m: null, minutes: 60 },
  { at: at('2026-09-15T08:00:00Z'), bike_id: 'b2', distance_m: 30_000, minutes: 60 },
]
const comp = (o: Partial<BikeComponent> = {}): BikeComponent => ({
  id: 'c1', user_id: 'u', bike_id: 'b1', name: 'Chain', category: 'chain',
  installed_at: '2026-09-05', retired_at: null, ...o,
})
const trig = (o: Partial<ComponentTrigger> = {}): ComponentTrigger => ({
  id: 't1', user_id: 'u', component_id: 'c1', label: 'Re-wax', kind: 'recurring', metric: 'km',
  interval_value: 200, last_done_at: null, heads_up_notified_at: null, due_notified_at: null, ...o,
})

describe('bikeTotals', () => {
  it('sums only that bike, treating null distance as 0', () => {
    expect(bikeTotals('b1', rides)).toEqual({ km: 150, hours: 7 })
  })
})

describe('componentUsage', () => {
  it('counts only rides on/after installed_at', () => {
    expect(componentUsage(comp(), rides)).toEqual({ km: 100, hours: 5 })
  })
  it('stops counting after retired_at', () => {
    expect(componentUsage(comp({ retired_at: '2026-09-12' }), rides)).toEqual({ km: 100, hours: 4 })
  })
})

describe('period boundaries use the real time, not just the date', () => {
  const day = [
    { at: at('2026-11-08T07:30:00Z'), bike_id: 'b1', distance_m: 60_000, minutes: 120 }, // morning ride
    { at: at('2026-11-08T19:00:00Z'), bike_id: 'b1', distance_m: 20_000, minutes: 40 },  // evening ride
  ]
  it('a reminder marked done in the evening excludes that morning\'s ride', () => {
    const p = triggerProgress(trig({ last_done_at: '2026-11-08T18:00:00Z' }), comp({ installed_at: '2026-09-05T00:00:00Z' }), day)
    expect(p.used).toBe(20)
  })
  it('a ride after the done time still counts', () => {
    const p = triggerProgress(trig({ last_done_at: '2026-11-08T07:00:00Z' }), comp({ installed_at: '2026-09-05T00:00:00Z' }), day)
    expect(p.used).toBe(80)
  })
  it('a replacement fitted in the evening starts at zero and the old component keeps the morning ride', () => {
    const boundary = '2026-11-08T18:00:00Z'
    const old = comp({ installed_at: '2026-09-05T00:00:00Z', retired_at: boundary })
    const fresh = comp({ id: 'c2', installed_at: boundary })
    expect(componentUsage(old, day).km).toBe(60)
    expect(componentUsage(fresh, day).km).toBe(20)
  })
  it('a ride exactly at the boundary belongs to the new period only', () => {
    const edge = [{ at: at('2026-11-08T18:00:00Z'), bike_id: 'b1', distance_m: 10_000, minutes: 30 }]
    const boundary = '2026-11-08T18:00:00Z'
    expect(componentUsage(comp({ installed_at: '2026-09-05T00:00:00Z', retired_at: boundary }), edge).km).toBe(0)
    expect(componentUsage(comp({ installed_at: boundary }), edge).km).toBe(10)
  })
})

describe('triggerProgress', () => {
  it('recurring: counts from last_done_at', () => {
    const p = triggerProgress(trig({ last_done_at: '2026-09-11' }), comp(), rides)
    expect(p.used).toBe(0)
    expect(p.status).toBe('ok')
  })
  it('recurring: falls back to installed_at when never done', () => {
    expect(triggerProgress(trig(), comp(), rides).used).toBe(100)
  })
  it('lifetime: ignores last_done_at', () => {
    const p = triggerProgress(trig({ kind: 'lifetime', last_done_at: '2026-09-11' }), comp(), rides)
    expect(p.used).toBe(100)
  })
  it('hours metric uses time', () => {
    expect(triggerProgress(trig({ metric: 'hours', interval_value: 10 }), comp(), rides).used).toBe(5)
  })
  it('flags due_soon at 80% and overdue at 100%', () => {
    expect(triggerProgress(trig({ interval_value: 125 }), comp(), rides).status).toBe('due_soon')
    expect(triggerProgress(trig({ interval_value: 100 }), comp(), rides).status).toBe('overdue')
    expect(triggerProgress(trig({ interval_value: 125.01 }), comp(), rides).status).toBe('ok')
  })
})
