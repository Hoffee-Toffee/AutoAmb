/**
 * Director V2: one global intensity (stateless) that every layer follows,
 * constant layers included; coming in / going out is a separate volume fade
 * (presence); rhythm layers keep their rhythm across epochs.
 */
import { describe, test, expect } from 'vitest'
import { createGlobalIntensity } from '../../src/director/globalIntensity.js'
import { createDirector } from '../../src/director/stateless.js'
import { createSoundscape } from '../../src/engine/soundscape.js'

const T = 1_764_000_000
const H = 3600

describe('global intensity', () => {
  const g = createGlobalIntensity({}, 'g')

  test('is a pure function of (seed, time): a fresh instance agrees at any moment', () => {
    const other = createGlobalIntensity({}, 'g')
    for (let t = T; t < T + H; t += 37.3) expect(other.at(t)).toBe(g.at(t))
    expect(createGlobalIntensity({}, 'other').at(T + 1234)).not.toBe(g.at(T + 1234))
  })

  test('stays in 0-2 and moves smoothly (no jumps)', () => {
    let prev = g.at(T)
    for (let t = T; t < T + 6 * H; t += 1) {
      const v = g.at(t)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(2)
      expect(Math.abs(v - prev)).toBeLessThan(0.31) // the fastest rise: 2 over 10 s, eased (peak slope 1.5 × 2 / 10)
      prev = v
    }
  })

  test('has a high about every 5 min, with fast and slow rises and falls in every mix', () => {
    const highs = g.highsInRange(T, T + 24 * H)
    expect(highs.length).toBeGreaterThan(24 * 12 * 0.7)
    expect(highs.length).toBeLessThan(24 * 12 * 1.05)
    const mixes = new Set(highs.map((h) => `${h.riseSlow}-${h.fallSlow}`))
    expect(mixes.size).toBe(4)
    for (const h of highs) expect(g.at((h.top + h.holdEnd) / 2)).toBeGreaterThanOrEqual(h.level - 1e-9)
  })
})

describe('V2 director', () => {
  const layers = {
    heart: { isConstant: true, sets: {}, intensity: { 0: {} } },
    music: { sets: {}, intensity: { 0: {} }, transition: 'slow', buildIn: 60 },
    room: { sets: {}, intensity: { 0: {} }, follow: 0.5, restIntensity: 0.6 },
    fx: { sets: {}, intensity: { 0: {} }, transition: 'fast' },
    more: { sets: {}, intensity: { 0: {} } },
  }
  const cfg = { mode: 'v2', maxLayers: 2, minDuration: 180, maxDuration: 360, transitions: { fast: [4, 15], slow: [25, 60] } }
  const d = createDirector(layers, cfg, 'v2')

  test('constant layers follow the global level', () => {
    for (let t = T; t < T + H; t += 61) expect(d.intensityAt('heart', t)).toBeCloseTo(d.globalAt(t), 9)
  })

  test('follow and restIntensity scale how a layer responds', () => {
    const a = d.activationsInRange(T, T + 6 * H).find((x) => x.layer === 'room')
    const t = (a.activationTime + a.retirement) / 2
    expect(d.intensityAt('room', t)).toBeCloseTo(0.6 + 0.5 * (d.globalAt(t) - 0.6), 9)
  })

  test('buildIn: a layer climbs from 0 at its start, then follows the global level', () => {
    const a = d.activationsInRange(T, T + 6 * H).find((x) => x.layer === 'music' && x.duration > 120)
    expect(d.intensityAt('music', a.activationTime + 1e-3)).toBeLessThan(0.01)
    expect(d.intensityAt('music', a.activationTime + 15)).toBeLessThanOrEqual(0.5 + 1e-9)
    const t = a.activationTime + 100
    expect(d.intensityAt('music', t)).toBeCloseTo(d.globalAt(t), 9)
  })

  test('presence fades in and out within each activation, at the layer’s transition speed', () => {
    for (const a of d.activationsInRange(T, T + 6 * H)) {
      const { fadeIn, fadeOut } = d.fadesOf(a)
      const [lo, hi] = a.layer === 'music' ? [25, 60] : a.layer === 'fx' ? [4, 15] : [4, 60]
      for (const f of [fadeIn, fadeOut]) {
        expect(f).toBeGreaterThanOrEqual(Math.min(lo, a.duration / 2) - 1e-9)
        expect(f).toBeLessThanOrEqual(hi + 1e-9)
      }
      expect(d.presenceAt(a.layer, a.activationTime + 1e-3)).toBeLessThan(0.01)
      expect(d.presenceAt(a.layer, (a.activationTime + a.retirement) / 2)).toBeCloseTo(1, 9)
      expect(d.presenceAt(a.layer, a.retirement - 1e-3)).toBeLessThan(0.01)
    }
    expect(d.presenceAt('heart', T)).toBe(1)
  })

  test('V1 (no mode) is unchanged: constants at 1, presence always 1', () => {
    const v1 = createDirector(layers, { ...cfg, mode: undefined }, 'v2')
    expect(v1.intensityAt('heart', T)).toBe(1)
    expect(v1.presenceAt('music', T)).toBe(1)
    expect(v1.globalAt(T)).toBeNull()
  })
})

describe('rhythm layers keep their rhythm across epochs', () => {
  const files = {
    validFiles: { boom: ['boom.ogg'], ba: ['ba.ogg'] },
    durations: { boom: [0.2], ba: [0.2] },
  }
  // A strict rhythm: boom, 0.3 s, ba, 0.5 s, boom ... (buffered gaps), no jitter.
  const layer = {
    isConstant: true,
    category: '',
    sets: { boom: 'b', ba: 'a' },
    bufferBetweenSounds: true,
    cycleMode: 'sets',
    variance: 0,
    intensity: { 0: { volume: 1, boom_frequency: 1 / 0.6, ba_frequency: 1 / 0.1 } },
  }
  const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, constantEpoch: 60, seed: 'r' }
  const director = { intensityAt: () => 1, activationsInRange: () => [] }
  const play = (rhythm) =>
    createSoundscape({ config, director: {}, layers: { h: { ...layer, rhythm } } }, { h: files }, { director }).eventsInWindow(
      T,
      T + 600,
      { includeEarlier: false },
    )

  test('with rhythm, every gap across every epoch boundary is the normal one', () => {
    const ev = play(true)
    expect(ev.length).toBeGreaterThan(600 / 1.2)
    for (let i = 1; i < ev.length; i++) {
      expect(ev[i].set).not.toBe(ev[i - 1].set) // still alternating
      const gap = ev[i].start - ev[i - 1].start
      const normal = ev[i].set === 'boom' ? 0.8 : 0.3
      expect(Math.abs(gap - normal) / normal).toBeLessThan(0.03) // the splice eases its shift in over half an epoch
    }
  })

  test('without it, epochs restart the rhythm (the old behaviour)', () => {
    const ev = play(false)
    const off = ev.slice(1).filter((e, i) => Math.abs(e.start - ev[i].start - (e.set === 'boom' ? 0.8 : 0.3)) > 0.01)
    expect(off.length).toBeGreaterThan(0)
  })

  test('any window agrees with a long one (still stateless)', () => {
    const all = play(true)
    const mc = { config, director: {}, layers: { h: { ...layer, rhythm: true } } }
    const fresh = createSoundscape(mc, { h: files }, { director }).eventsInWindow(T + 300, T + 330, { includeEarlier: false })
    const same = all.filter((e) => e.start >= T + 300 && e.start < T + 330)
    expect(fresh.map((e) => [e.start, e.set])).toEqual(same.map((e) => [e.start, e.set]))
  })
})
