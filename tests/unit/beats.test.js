import { describe, test, expect } from 'vitest'
import { analyseBeats } from '../../src/utils/beats.js'

const SR = 22050
/** A click track: a short tone burst on every beat, a low thump on each bar's first; a change of sound halfway. */
function clicks(bpm, seconds) {
  const x = new Float32Array(SR * seconds)
  const beat = 60 / bpm
  for (let k = 0; k * beat < seconds; k++) {
    const at = Math.round(k * beat * SR)
    const bright = k * beat > seconds / 2
    for (let i = 0; i < 1200 && at + i < x.length; i++) {
      const t = i / SR
      const env = Math.exp(-t * 40)
      x[at + i] += env * (0.5 * Math.sin(2 * Math.PI * (bright ? 2500 : 900) * t) + (k % 4 === 0 ? 0.8 * Math.sin(2 * Math.PI * 70 * t) : 0))
    }
  }
  return x
}

describe('analyseBeats', () => {
  const r = analyseBeats(clicks(120, 40), SR)

  test('the tempo, clearly', () => {
    expect(r.bpm).toBeGreaterThan(118)
    expect(r.bpm).toBeLessThan(122)
    expect(r.confidence).toBeGreaterThan(3)
  })

  test('beats half a second apart, bars on the accented beats', () => {
    const gaps = r.beats.slice(1).map((b, i) => b - r.beats[i])
    for (const g of gaps) expect(g).toBeCloseTo(0.5, 1)
    for (const b of r.bars) expect(Math.abs(((b + 0.25) % 2) - 0.25)).toBeLessThan(0.06)
  })

  test('a section change where the sound changes, on a bar line', () => {
    expect(r.sections.some((s) => Math.abs(s - 20) < 2.1)).toBe(true)
    for (const s of r.sections) expect(r.bars).toContain(s)
  })

  test('too short to tell: nothing', () => {
    expect(analyseBeats(new Float32Array(SR), SR).beats).toEqual([])
  })
})
