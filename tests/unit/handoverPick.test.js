/**
 * Picking the handover time (src/stream/handover.js): the first quiet moment on the grid in the
 * window, from synthetic plans (global intensity, its highs, music activations).
 */
import { describe, test, expect } from 'vitest'
import { pickHandoverTime, isQuiet } from '../../src/stream/handover.js'

/** A plan: base 0.5, a high over [hs, he] (rising to its top at ht) at 1.5, music over [ms, me]. */
function plan({ high = null, music = [] } = {}) {
  const level = (t) => {
    if (!high || t <= high.start || t >= high.end) return 0.5
    return t < high.holdEnd ? 1.5 : 1.5 - (t - high.holdEnd) / (high.end - high.holdEnd)
  }
  return {
    level,
    base: () => 0.5,
    highs: (t0, t1) => (high && high.start < t1 && high.end > t0 ? [high] : []),
    music: (t0, t1) => music.some(([s, e]) => s < t1 && e > t0),
  }
}
const pick = (o) => pickHandoverTime({ earliest: 1000, grid: 30, window: 1200, span: 20, ...o })

describe('isQuiet', () => {
  test('quiet: base level, no high, no music', () => {
    expect(isQuiet(plan(), 1020, 20)).toBe(true)
    expect(isQuiet(plan({ music: [[1030, 1100]] }), 1020, 20)).toBe(false)
    expect(isQuiet(plan({ high: { start: 1000, holdEnd: 1050, end: 1100 } }), 1020, 20)).toBe(false)
  })
  test('a falling high counts once it is under the threshold; rising or holding never does', () => {
    const p = plan({ high: { start: 900, holdEnd: 1000, end: 1100 } }) // falls 1.5 → 0.5 over [1000, 1100]
    expect(isQuiet(p, 1050, 20)).toBe(false) // above base
    expect(isQuiet(p, 1050, 20, { threshold: 1.1 })).toBe(true)
    const rising = plan({ high: { start: 1040, holdEnd: 1200, end: 1300 } })
    expect(isQuiet(rising, 1030, 20, { threshold: 2 })).toBe(false)
    expect(isQuiet(rising, 1000, 20, { threshold: 2 })).toBe(true) // over before it starts
  })
  test('without a global intensity (director v1) only music counts', () => {
    expect(isQuiet({ level: null, highs: () => [], music: () => false }, 0, 20)).toBe(true)
  })
})

describe('pickHandoverTime', () => {
  test('the earliest grid time when nothing is in the way', () => {
    expect(pick({ plans: [plan()] })).toMatchObject({ at: 1020, quiet: true })
  })
  test('waits out music and a high, to the first quiet grid time', () => {
    const p = plan({ music: [[900, 1130]], high: { start: 1100, holdEnd: 1200, end: 1260 } })
    expect(pick({ plans: [p] }).at).toBe(1260)
  })
  test('prefers a time quiet in both plans, else quiet in the new one', () => {
    const neu = plan({ music: [[900, 1070]] }) // quiet from 1080
    const old = plan({ music: [[900, 1200]] }) // quiet from 1200
    expect(pick({ plans: [neu, old] })).toMatchObject({ at: 1200, why: 'quiet in the old and new plans' })
    const oldAlways = plan({ music: [[0, 1e9]] })
    expect(pick({ plans: [neu, oldAlways] })).toMatchObject({ at: 1080, why: 'quiet in the new plan' })
  })
  test('nothing quiet in the window, or no window (urgent): the earliest', () => {
    const loud = plan({ music: [[0, 1e9]] })
    expect(pick({ plans: [loud] })).toMatchObject({ at: 1020, quiet: false })
    expect(pick({ plans: [plan({ music: [[900, 1130]] })], window: 0 })).toMatchObject({ at: 1020, why: 'at once' })
  })
  test('only times within the window', () => {
    const p = plan({ music: [[900, 2300]] })
    expect(pick({ plans: [p], window: 1200 }).at).toBe(1020) // quiet only from 2310, past 1000 + 1200
    expect(pick({ plans: [p], window: 1400 }).at).toBe(2310)
  })
})
