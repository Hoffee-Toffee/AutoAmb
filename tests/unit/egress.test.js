import { describe, it, expect } from 'vitest'
import { step, delta, monthKey, DEFAULTS, TB, HOUR, DAY } from '../../src/host/egress.js'

const T0 = Date.UTC(2027, 0, 1, 0, 0) // 1 January 2027, 00:00 UTC
const MIN = 60e3
const run = (samples, opts = DEFAULTS) => {
  let state = null
  const out = []
  for (const s of samples) {
    const r = step(state, s, opts)
    state = r.state
    out.push(r)
  }
  return out
}
// A steady sender: `bps` bytes per second, sampled every 5 min from t0, all in one boot.
const steady = (bps, from, until, boot = 'b1', tx0 = 0) => {
  const out = []
  for (let t = from; t <= until; t += 5 * MIN) out.push({ t, tx: tx0 + ((t - from) / 1000) * bps, bootId: boot })
  return out
}

describe('egress: counting', () => {
  it('the first sample sets the baseline; later ones add the difference', () => {
    const r = run([
      { t: T0, tx: 5e9, bootId: 'b1' },
      { t: T0 + 5 * MIN, tx: 6e9, bootId: 'b1' },
    ])
    expect(r[0].report.usedBytes).toBe(0)
    expect(r[1].report.usedBytes).toBe(1e9)
  })

  it('a reboot (new boot id) counts everything the new counter holds, and keeps the old total', () => {
    const r = run([
      { t: T0, tx: 0, bootId: 'b1' },
      { t: T0 + 5 * MIN, tx: 3e9, bootId: 'b1' },
      { t: T0 + 10 * MIN, tx: 1e9, bootId: 'b2' }, // rebooted: the counter started again from 0
      { t: T0 + 15 * MIN, tx: 2e9, bootId: 'b2' },
    ])
    expect(r.map((x) => x.report.usedBytes)).toEqual([0, 3e9, 4e9, 5e9])
  })

  it('a counter that goes down within one boot is treated as reset', () => {
    expect(delta({ tx: 9e9, bootId: 'b' }, { tx: 1e9, bootId: 'b' })).toBe(1e9)
  })

  it('months are UTC calendar months, and a new month starts from 0 with the old one kept', () => {
    expect(monthKey(Date.UTC(2027, 0, 31, 23, 59))).toBe('2027-01')
    expect(monthKey(Date.UTC(2027, 1, 1, 0, 0))).toBe('2027-02')
    const end = Date.UTC(2027, 1, 1, 0, 0)
    const r = run([
      { t: end - 10 * MIN, tx: 0, bootId: 'b' },
      { t: end - 5 * MIN, tx: 2e9, bootId: 'b' },
      { t: end + 1 * MIN, tx: 3e9, bootId: 'b' },
    ])
    const last = r.at(-1)
    expect(last.report.month).toBe('2027-02')
    expect(last.report.usedBytes).toBe(1e9) // the straddling interval counts against the new month
    expect(last.state.history['2027-01']).toBe(2e9)
  })
})

describe('egress: forecast', () => {
  it('no forecast until there are 15 minutes of history', () => {
    const r = run(steady(1e6, T0, T0 + 10 * MIN))
    expect(r.at(-1).report.forecastBytes).toBeNull()
  })

  it('projects the rate over a 32-day month (one day more than any real month)', () => {
    // 3 MB/s for a day: the forecast is 3 MB/s × 32 days ≈ 8.29 TB.
    const r = run(steady(3e6, T0, T0 + DAY))
    const rep = r.at(-1).report
    expect(rep.rateBytesPerSec).toBeCloseTo(3e6, 0)
    expect(rep.forecastBytes / TB).toBeCloseTo((3e6 * 32 * 86400) / TB, 2)
    expect(rep.daysLeft).toBeCloseTo(31, 5)
  })

  it('uses the faster of the last hour and the last day: a new stream shows up within the hour', () => {
    const quiet = steady(1e6, T0, T0 + 23 * HOUR)
    const last = quiet.at(-1)
    const busy = steady(4e6, last.t + 5 * MIN, last.t + 2 * HOUR, 'b1', last.tx + 4e6 * 300)
    const rep = run([...quiet, ...busy]).at(-1).report
    expect(rep.rate1hBytesPerSec).toBeCloseTo(4e6, -3)
    expect(rep.rate24hBytesPerSec).toBeLessThan(2e6)
    expect(rep.rateBytesPerSec).toBe(rep.rate1hBytesPerSec)
  })
})

describe('egress: alerts', () => {
  it('forecast alerts at 90 % and 100 % of the cap, once each', () => {
    // 3.3 MB/s ≈ 9.1 TB over 32 days: past 90 %, under 100 %.
    const r = run(steady(3.3e6, T0, T0 + 3 * HOUR))
    const keys = r.flatMap((x) => x.alerts.map((a) => a.key))
    expect(keys).toEqual(['forecast-90'])
    // Faster: 100 % as well, still once.
    const r2 = run(steady(4e6, T0, T0 + 3 * HOUR))
    expect(r2.flatMap((x) => x.alerts.map((a) => a.key))).toEqual(['forecast-90', 'forecast-100'])
  })

  it('actual-use alerts at 90, 95 and 99 %, once each, and again the next month', () => {
    const opts = { ...DEFAULTS, capBytes: 100e9, forecastAlerts: [] }
    const at = (t, tx) => ({ t, tx, bootId: 'b' })
    const r = run(
      [at(T0, 0), at(T0 + HOUR, 91e9), at(T0 + 2 * HOUR, 92e9), at(T0 + 3 * HOUR, 99.5e9)],
      opts,
    )
    expect(r.map((x) => x.alerts.map((a) => a.key))).toEqual([[], ['used-90'], [], ['used-95', 'used-99']])
    const feb = Date.UTC(2027, 1, 1, 1)
    const next = step(r.at(-1).state, at(feb, 99.5e9 + 95e9), opts)
    expect(next.alerts.map((a) => a.key)).toEqual(['used-90', 'used-95'])
  })
})
