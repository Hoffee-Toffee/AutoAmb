/**
 * Cuts: a high can end by dropping at once (decided once per high, from the
 * seed), music with onCut 'stop' halts, other layers ease down, and trigger
 * layers (stingers) play one sound at each cut that stopped something.
 */
import { describe, test, expect } from 'vitest'
import { createGlobalIntensity } from '../../src/director/globalIntensity.js'
import { createDirector } from '../../src/director/stateless.js'
import { createSoundscape } from '../../src/engine/soundscape.js'

const T = 1_764_000_000
const H = 3600
const cut = { chance: 1, minPeak: 1.5, ease: 20 }

describe('global intensity cuts', () => {
  const plain = createGlobalIntensity({}, 'c')
  const g = createGlobalIntensity({ highs: { cut } }, 'c')

  test('off by default; turning them on leaves every high otherwise unchanged', () => {
    const a = plain.highsInRange(T, T + 6 * H)
    const b = new Map(g.highsInRange(T - H, T + 7 * H).map((h) => [h.slot, h]))
    expect(a.some((h) => h.cut)).toBe(false)
    for (const h of a) {
      const o = b.get(h.slot)
      expect([o.start, o.top, o.holdEnd, o.level]).toEqual([h.start, h.top, h.holdEnd, h.level])
    }
  })

  test('a high at minPeak or above drops at the end of its hold; softAt eases it over `ease` s', () => {
    const cuts = g.cutsInRange(T, T + 6 * H)
    expect(cuts.length).toBeGreaterThan(20)
    for (const c of cuts) {
      expect(c.level).toBeGreaterThanOrEqual(1.5)
      const before = g.at(c.time - 1e-3)
      const after = g.at(c.time + 1e-3)
      expect(before).toBeCloseTo(c.level, 3)
      expect(after).toBeLessThanOrEqual(c.level - 0.3) // an audible drop
      // soft: no jump, and down to the hard level within `ease` seconds
      expect(Math.abs(g.softAt(c.time + 0.5) - g.softAt(c.time - 0.5))).toBeLessThan(0.2)
      expect(g.softAt(c.time + 20.01)).toBeCloseTo(g.at(c.time + 20.01), 6)
    }
    for (const h of g.highsInRange(T, T + 6 * H)) expect(Boolean(h.cut)).toBe(h.level >= 1.5)
  })
})

describe('layers at a cut', () => {
  const files = (sets) => ({
    validFiles: Object.fromEntries(Object.entries(sets).map(([s, f]) => [s, f.map(([n]) => n)])),
    playCounts: Object.fromEntries(Object.keys(sets).map((s) => [s, {}])),
    lastPlayedFiles: Object.fromEntries(Object.keys(sets).map((s) => [s, null])),
    durations: Object.fromEntries(Object.entries(sets).map(([s, f]) => [s, f.map(([, d]) => d)])),
  })
  const layers = {
    heart: { isConstant: true, category: '', sets: { main: 'x' }, intensity: { 0: { volume: 1, frequency: 0.1 } } },
    music: { category: '', onCut: 'stop', sets: { main: 'x' }, bufferBetweenSounds: true, variance: 0, intensity: { 0: { volume: 1, frequency: 0 } } },
    other: { category: '', sets: { main: 'x' }, intensity: { 0: { volume: 1, frequency: 0.05 } } },
    stinger: {
      category: '',
      trigger: 'cut',
      sets: { small: 'x', big: 'x' },
      intensity: { 0: { volume: 1, small_weight: 1, big_weight: 0 }, 1.8: { volume: 1, small_weight: 0, big_weight: 1 } },
    },
  }
  const director = { mode: 'v2', maxLayers: 2, minDuration: 180, maxDuration: 360, global: { highs: { cut } } }
  const mc = { config: { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, seed: 'cut' }, director, layers }
  const ss = createSoundscape(mc, {
    heart: files({ main: [['beat.ogg', 0.5]] }),
    music: files({ main: [['piece.ogg', 60]] }),
    other: files({ main: [['fx.ogg', 2]] }),
    stinger: files({ small: [['s1.ogg', 3], ['s2.ogg', 3]], big: [['b1.ogg', 9]] }),
  })
  const d = ss.director
  const cuts = d.cutsInRange(T, T + 6 * H)

  test('a cut that stops music fades it out over the 0.25 s before it, silent for the rest of its activation', () => {
    expect(cuts.length).toBeGreaterThan(3)
    for (const c of cuts) {
      expect(d.presenceAt('music', c.time - 0.25 - 1e-3)).toBeGreaterThan(0.3)
      expect(d.presenceAt('music', c.time - 0.125)).toBeCloseTo(d.presenceAt('music', c.time - 0.25 - 1e-6) / 2, 2)
      const a = d.activationAt('music', c.time - 1e-3)
      for (let t = c.time; t < a.retirement; t += 7) expect(d.presenceAt('music', t)).toBe(0)
      // Sounds playing through the fade (a loop can restart inside it).
      const music = ss.eventsInWindow(c.time - 1, c.time + 1).filter((e) => e.layer === 'music' && e.start < c.time && e.start + e.duration >= c.time - 1e-3)
      expect(music.length).toBeGreaterThan(0)
      for (const e of music) {
        const at = (t) => e.volumeEnvelope.find((q) => Math.abs(q.time - t) < 1e-6)
        if (e.start < c.time - 0.25) expect(at(c.time - 0.25)?.volume).toBeGreaterThan(0)
        expect(at(c.time)?.volume).toBe(0)
      }
    }
  })

  test('other layers ease down instead of jumping', () => {
    for (const c of cuts) {
      expect(Math.abs(d.intensityAt('heart', c.time + 0.5) - d.intensityAt('heart', c.time - 0.5))).toBeLessThan(0.2)
    }
  })

  test('each cut that stops music plays exactly one stinger, on the cut, sized by the high', () => {
    for (const c of cuts) {
      const st = ss.eventsInWindow(c.time - 1, c.time + 40).filter((e) => e.layer === 'stinger')
      expect(st.length).toBe(1)
      expect(Math.abs(st[0].start - c.time)).toBeLessThan(1e-3)
      expect(st[0].set).toBe(c.level >= 1.8 ? 'big' : 'small')
    }
    // cuts where nothing was stopped fire nothing
    const all = createGlobalIntensity(director.global, 'cut').cutsInRange(T, T + 6 * H)
    expect(all.length).toBeGreaterThan(cuts.length)
    const stingers = d.activationsInRange(T, T + 6 * H).filter((a) => a.layer === 'stinger' && a.activationTime >= T)
    expect(stingers.length).toBe(cuts.length)
  })

  test('the director never picks a trigger layer for a lane', () => {
    const picked = d.activationsInRange(T, T + 12 * H).filter((a) => a.layer === 'stinger')
    expect(picked.every((a) => a.lane === -1)).toBe(true)
  })
})
