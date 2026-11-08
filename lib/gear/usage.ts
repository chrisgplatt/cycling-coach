import type { BikeComponent, ComponentTrigger } from '@/types'

export const DUE_SOON_FRACTION = 0.8

export interface UsageRide {
  at: number              // real instant the ride started (epoch ms) — see loadGearState
  bike_id: string | null
  distance_m: number | null
  minutes: number
}
export interface Usage { km: number; hours: number }
export type TriggerStatus = 'ok' | 'due_soon' | 'overdue'
export interface TriggerProgress { used: number; interval: number; fraction: number; status: TriggerStatus }

// A period is the half-open interval [from, to) of real instants: a ride belongs to it only
// if it started at or after `from` and before `to`. Comparing instants (not calendar dates)
// is what keeps a morning ride out of a period that began that evening, and lets a retired
// component and its replacement share one boundary without double-counting a ride.
function sum(rides: UsageRide[], bikeId: string, from: string | null, to: string | null): Usage {
  const fromMs = from ? Date.parse(from) : -Infinity
  const toMs = to ? Date.parse(to) : Infinity
  let metres = 0
  let minutes = 0
  for (const r of rides) {
    if (r.bike_id !== bikeId) continue
    if (r.at < fromMs || r.at >= toMs) continue
    metres += r.distance_m ?? 0
    minutes += r.minutes
  }
  return { km: metres / 1000, hours: minutes / 60 }
}

export function bikeTotals(bikeId: string, rides: UsageRide[]): Usage {
  return sum(rides, bikeId, null, null)
}

export function componentUsage(c: BikeComponent, rides: UsageRide[]): Usage {
  return sum(rides, c.bike_id, c.installed_at, c.retired_at)
}

export function triggerProgress(t: ComponentTrigger, c: BikeComponent, rides: UsageRide[]): TriggerProgress {
  const from = t.kind === 'recurring' ? (t.last_done_at ?? c.installed_at) : c.installed_at
  const u = sum(rides, c.bike_id, from, c.retired_at)
  const used = t.metric === 'km' ? u.km : u.hours
  const fraction = used / t.interval_value
  const status: TriggerStatus = fraction >= 1 ? 'overdue' : fraction >= DUE_SOON_FRACTION ? 'due_soon' : 'ok'
  return { used, interval: t.interval_value, fraction, status }
}
