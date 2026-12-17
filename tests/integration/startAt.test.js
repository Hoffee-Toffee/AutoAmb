/**
 * startAt 'anywhere' (design-gap audit #2): the first sound of each
 * appearance or always-on epoch joins its file part-way, where the file has
 * got to on the shared clock. A long bed is heard in full over time, and
 * consecutive epochs that pick the same file carry on seamlessly. Stems join
 * at one point, so they stay aligned. Stateless: any window gives the same.
 */
import { describe, test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'

const T = 1_764_000_000 // a multiple of 300: an epoch boundary
const EPOCH = 300
const LONG = 546
const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, constantEpoch: EPOCH, seed: 'start-at' }
const director = { intensityAt: () => 1, activationsInRange: () => [] }

/** An always-on looping bed (one file per epoch, back to back). */
const bed = (extra = {}) => ({
  isConstant: true, category: '', holdFile: true, bufferBetweenSounds: true, variance: 0,
  sets: { main: 'x' }, intensity: { 0: { volume: 1, frequency: 0 } }, ...extra,
})
const bedFiles = (names = ['long.ogg'], lengths = [LONG]) => ({
  validFiles: { main: names }, playCounts: { main: {} }, lastPlayedFiles: { main: null }, durations: { main: lengths },
})

function events(layer, files, t0, t1, opts) {
  const ss = createSoundscape({ config, director: {}, layers: { l: layer } }, { l: files }, { director })
  return ss.eventsInWindow(t0, t1, opts).sort((a, b) => a.start - b.start)
}
/** The sound playing at the start of epoch k (its first sound). */
const epochStart = (evs, k) => evs.find((e) => Math.abs(e.start - (T + k * EPOCH)) < 1e-6)

describe("startAt 'anywhere'", () => {
  test('beginning (the default): every epoch restarts its file', () => {
    const evs = events(bed(), bedFiles(), T, T + 3 * EPOCH, { includeEarlier: false })
    for (const k of [0, 1, 2]) expect(epochStart(evs, k).fileOffset).toBeUndefined()
  })

  test('each epoch joins the file where it has got to, so the next epoch carries on from the last', () => {
    const evs = events(bed({ startAt: 'anywhere' }), bedFiles(), T, T + 6 * EPOCH, { includeEarlier: false })
    const offsets = [0, 1, 2, 3, 4, 5].map((k) => epochStart(evs, k).fileOffset ?? 0)
    for (let k = 1; k < offsets.length; k++) {
      const expected = (offsets[k - 1] + EPOCH) % LONG
      // Seamless unless the join would land in the file's last seconds (then it starts over).
      if (LONG - expected >= 10) expect(offsets[k]).toBeCloseTo(expected, 3)
    }
    // Over a few epochs the whole file is heard, not just its first 300 s.
    expect(Math.max(...offsets)).toBeGreaterThan(LONG - EPOCH)
    for (const k of [0, 1, 2]) {
      const e = epochStart(evs, k)
      expect(e.duration).toBeCloseTo(Math.min(LONG - (e.fileOffset ?? 0), EPOCH + 1), 3) // cut at the epoch end + crossfade
    }
  })

  test('later sounds in an epoch play from the beginning (loops still loop)', () => {
    const evs = events(bed({ startAt: 'anywhere' }), bedFiles(['short.ogg'], [40]), T, T + EPOCH, { includeEarlier: false })
    expect(evs.length).toBeGreaterThan(5)
    expect(evs.slice(1).every((e) => e.fileOffset === undefined)).toBe(true)
    expect(evs[1].start).toBeCloseTo(evs[0].start + evs[0].duration, 3) // the joined part, then the loop
  })

  test('a crossfaded loop shorter than an epoch: the next epoch joins exactly where the loop has got to', () => {
    const layer = bed({ startAt: 'anywhere', crossfade: 3 })
    const evs = events(layer, bedFiles(['tone.ogg'], [40]), T, T + 4 * EPOCH, { includeEarlier: false })
    let checked = 0
    for (const k of [1, 2, 3]) {
      const S = T + k * EPOCH
      const first = epochStart(evs, k)
      // Where the previous epoch's loop is at S: its last sound to start before S.
      const prev = evs.filter((e) => e.start < S && e.start >= S - EPOCH).at(-1)
      const there = (prev.fileOffset ?? 0) + (S - prev.start)
      if (there > 40 - 10) continue // too near the end to join: starts over instead
      expect(first.fileOffset ?? 0).toBeCloseTo(there, 3)
      checked++
    }
    expect(checked).toBeGreaterThan(0)
  })

  test('the same answer for any window (stateless)', () => {
    const layer = bed({ startAt: 'anywhere' })
    const whole = events(layer, bedFiles(), T, T + 3 * EPOCH)
    const late = events(layer, bedFiles(), T + 2 * EPOCH + 17, T + 2 * EPOCH + 30)
    const playing = whole.filter((e) => e.start < T + 2 * EPOCH + 30 && e.start + e.duration > T + 2 * EPOCH + 17)
    expect(late.map((e) => [e.start, e.fileOffset, e.duration])).toEqual(playing.map((e) => [e.start, e.fileOffset, e.duration]))
  })

  test('a set can opt in on its own', () => {
    const layer = bed({ sets: { main: 'x', other: 'y' }, main_startAt: 'anywhere' })
    const files = {
      validFiles: { main: ['long.ogg'], other: ['other.ogg'] }, playCounts: { main: {}, other: {} },
      lastPlayedFiles: { main: null, other: null }, durations: { main: [LONG], other: [LONG] },
    }
    const evs = events(layer, files, T, T + 3 * EPOCH, { includeEarlier: false })
    expect(evs.filter((e) => e.set === 'main').some((e) => e.fileOffset > 0)).toBe(true)
    expect(evs.filter((e) => e.set === 'other').every((e) => e.fileOffset === undefined)).toBe(true)
  })

  test('stems all join at the same point', () => {
    const layer = bed({ cycleMode: 'stems', startAt: 'anywhere', sets: { 0: 'a', 1: 'b', 2: 'c' } })
    const names = (n) => [`Piece ${n}.ogg`]
    const files = {
      validFiles: { 0: names(1), 1: names(2), 2: names(3) }, playCounts: { 0: {}, 1: {}, 2: {} },
      lastPlayedFiles: { 0: null, 1: null, 2: null }, durations: { 0: [400], 1: [400], 2: [390] }, // 390: past STEM_STRETCH, so not slowed
    }
    const evs = events(layer, files, T, T + EPOCH, { includeEarlier: false })
    const first = evs.filter((e) => e.start === evs[0].start)
    expect(first).toHaveLength(3)
    expect(first[0].fileOffset).toBeGreaterThan(0)
    expect(new Set(first.map((e) => e.fileOffset)).size).toBe(1)
    expect(first[2].duration).toBeCloseTo(390 - first[0].fileOffset, 6)
  })
})
