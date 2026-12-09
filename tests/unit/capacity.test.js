import { describe, expect, it } from 'vitest'
import { recommend, simulate, summarize } from '../../src/stream/capacity.js'

const o = { chunk: 15, workers: 1 }

describe('stream capacity', () => {
  it('fast steady renders keep up with a short lead', () => {
    const took = new Array(40).fill(5)
    const r = simulate(took, { ...o, buffer: 2, lead: 15 })
    expect(r.lateStart).toBe(0)
    expect(r.underruns).toBe(0)
    expect(r.minMargin).toBeGreaterThan(0)
  })

  it('a lead shorter than the start-up buffer starts late', () => {
    const took = new Array(10).fill(10)
    // two chunks of 10 s with one worker: ready at 20 s after rendering begins
    expect(simulate(took, { ...o, buffer: 2, lead: 5 }).lateStart).toBeCloseTo(15)
    expect(simulate(took, { ...o, buffer: 2, lead: 25 }).lateStart).toBe(0)
  })

  it('renders slower than real time underrun, and the stall carries on', () => {
    const took = new Array(20).fill(20)
    const r = simulate(took, { ...o, buffer: 4, lead: 90 })
    expect(r.underruns).toBeGreaterThan(0)
    expect(r.stalled).toBeGreaterThan(0)
    expect(recommend(took, { ...o, maxBuffer: 6 })).toBeNull()
  })

  it('a slow stretch needs a deeper buffer, and recommend finds it', () => {
    // 10 s per chunk, but six slow chunks of 30 s in the middle: 6 × 15 = 90 s behind at worst
    const took = [...new Array(20).fill(10), ...new Array(6).fill(30), ...new Array(20).fill(10)]
    expect(simulate(took, { ...o, buffer: 1, lead: 30 }).underruns).toBeGreaterThan(0)
    const rec = recommend(took, o)
    expect(rec).not.toBeNull()
    const r = simulate(took, { ...o, buffer: rec.buffer, lead: rec.lead })
    expect(r.underruns).toBe(0)
    expect(r.minMargin).toBeGreaterThanOrEqual(15)
    expect(summarize(took, o).worstBehind).toBeCloseTo(90)
  })

  it('more workers share the load', () => {
    const took = new Array(30).fill(25) // 25 s per 15 s chunk: one worker can't keep up, two can
    expect(recommend(took, { chunk: 15, workers: 1, maxBuffer: 10 })).toBeNull()
    expect(recommend(took, { chunk: 15, workers: 2 })).not.toBeNull()
    expect(summarize(took, { chunk: 15, workers: 2 }).speed).toBeCloseTo(1.2)
  })
})
