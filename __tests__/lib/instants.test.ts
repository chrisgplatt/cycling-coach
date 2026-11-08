import { localWallToInstant, startOfLocalDay, activityStartInstant } from '@/lib/time/instants'

describe('localWallToInstant', () => {
  it('treats winter London time as UTC', () => {
    expect(localWallToInstant('2026-11-08T17:30:00', 'Europe/London')?.toISOString()).toBe('2026-11-08T17:30:00.000Z')
  })
  it('applies the BST offset in summer', () => {
    expect(localWallToInstant('2026-07-08T17:30:00', 'Europe/London')?.toISOString()).toBe('2026-07-08T16:30:00.000Z')
  })
  it('handles the autumn clock change (BST ends 2026-10-25 at 02:00)', () => {
    expect(localWallToInstant('2026-10-25T00:30:00', 'Europe/London')?.toISOString()).toBe('2026-10-24T23:30:00.000Z')
    expect(localWallToInstant('2026-10-25T03:30:00', 'Europe/London')?.toISOString()).toBe('2026-10-25T03:30:00.000Z')
  })
  it('works for zones east and west of UTC', () => {
    expect(localWallToInstant('2026-11-08T12:00', 'America/New_York')?.toISOString()).toBe('2026-11-08T17:00:00.000Z')
    expect(localWallToInstant('2026-11-08T12:00', 'Australia/Sydney')?.toISOString()).toBe('2026-11-08T01:00:00.000Z')
  })
  it('returns null for malformed input or an unknown timezone', () => {
    expect(localWallToInstant('2026-11-08', 'Europe/London')).toBeNull()
    expect(localWallToInstant('2026-11-08T12:00:00', 'Not/AZone')).toBeNull()
  })
})

describe('startOfLocalDay', () => {
  it('is local midnight, not UTC midnight', () => {
    expect(startOfLocalDay('2026-07-08', 'Europe/London')?.toISOString()).toBe('2026-07-07T23:00:00.000Z')
  })
})

describe('activityStartInstant', () => {
  it('prefers an explicit UTC start', () => {
    expect(activityStartInstant({ start_date_utc: '2026-07-08T07:15:00Z', start_date_local: '2026-07-08T08:15:00' }, 'Europe/London')?.toISOString())
      .toBe('2026-07-08T07:15:00.000Z')
  })
  it('ignores a UTC value with no zone designator and uses the local time', () => {
    expect(activityStartInstant({ start_date_utc: '2026-07-08T07:15:00', start_date_local: '2026-07-08T08:15:00' }, 'Europe/London')?.toISOString())
      .toBe('2026-07-08T07:15:00.000Z')
  })
  it('resolves the local start against the athlete timezone', () => {
    expect(activityStartInstant({ start_date_local: '2026-11-08T08:15:00' }, 'Europe/London')?.toISOString()).toBe('2026-11-08T08:15:00.000Z')
  })
})
