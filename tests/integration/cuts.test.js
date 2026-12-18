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

describe('stingers that land on the cut (files with measured hits)', () => {
  const files = (sets, extra = {}) => ({
    validFiles: Object.fromEntries(Object.entries(sets).map(([s, f]) => [s, f.map(([n]) => n)])),
    playCounts: Object.fromEntries(Object.keys(sets).map((s) => [s, {}])),
    lastPlayedFiles: Object.fromEntries(Object.keys(sets).map((s) => [s, null])),
    durations: Object.fromEntries(Object.entries(sets).map(([s, f]) => [s, f.map(([, d]) => d)])),
    ...extra,
  })
  // A swell (loudest 2 s in), a hit (0.1 s) and a long swell (5 s); music at -20 dBFS throughout.
  const HITS = { 's1.ogg': [2, -10], 's2.ogg': [0.1, -10], 'b1.ogg': [5, -10] }
  const layers = {
    music: { category: '', onCut: 'stop', sets: { main: 'x' }, bufferBetweenSounds: true, variance: 0, intensity: { 0: { volume: 1, frequency: 0 } } },
    stinger: {
      category: '',
      trigger: 'cut',
      overMusic: 4,
      sets: { small: 'x', big: 'x' },
      intensity: { 0: { volume: 1, small_weight: 1, big_weight: 0 }, 1.8: { volume: 1, small_weight: 0, big_weight: 1 } },
    },
  }
  const director = { mode: 'v2', maxLayers: 2, minDuration: 180, maxDuration: 360, global: { highs: { cut } } }
  const mc = { config: { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, seed: 'cut' }, director, layers }
  const ss = createSoundscape(mc, {
    music: files({ main: [['piece.ogg', 60]] }, { levels: { main: [Array(120).fill(-20)] } }),
    stinger: files({ small: [['s1.ogg', 3], ['s2.ogg', 3]], big: [['b1.ogg', 9]] }, { hits: { small: [HITS['s1.ogg'], HITS['s2.ogg']], big: [HITS['b1.ogg']] } }),
  })
  const d = ss.director
  const cuts = d.cutsInRange(T, T + 6 * H)
  const stingerAt = (c) => ss.eventsInWindow(c.time - 12, c.time + 40).filter((e) => e.layer === 'stinger' && e.start > c.time - 11 && e.start <= c.time)

  test('each stinger starts early by its hit, so its loudest moment lands on the cut', () => {
    expect(cuts.length).toBeGreaterThan(3)
    for (const c of cuts) {
      const st = stingerAt(c)
      expect(st.length).toBe(1)
      expect(st[0].set).toBe(c.level >= 1.8 ? 'big' : 'small')
      expect(st[0].start).toBeCloseTo(c.time - HITS[st[0].filename][0], 2)
    }
  })

  test('the music holds, then fades over the last second of the rise (at least 0.25 s), gone on the cut', () => {
    for (const c of cuts) {
      const lead = Math.min(1, Math.max(0.25, HITS[stingerAt(c)[0].filename][0]))
      expect(d.fadeLead(c)).toBeCloseTo(lead, 6)
      const full = d.presenceAt('music', c.time - lead - 1e-3)
      expect(full).toBeGreaterThan(0.3)
      // half way through the fade: equal power, about 0.71 (linear for a 0.25 s fade)
      const half = lead > 0.25 ? Math.SQRT1_2 : 0.5
      expect(d.presenceAt('music', c.time - lead / 2)).toBeCloseTo(full * half, 1)
      expect(d.presenceAt('music', c.time + 1e-3)).toBe(0)
    }
  })

  test('a stinger hits overMusic dB louder than the music was before it faded', () => {
    const near = (pts, t) => pts.reduce((best, p) => (Math.abs(p.time - t) < Math.abs(best.time - t) ? p : best)).volume
    for (const c of cuts) {
      const [e] = stingerAt(c)
      // the music's level: -20 dBFS in its file, at the volume it played at just before its fade
      const before = c.time - d.fadeLead(c) - 1
      const m = ss.eventsInWindow(before, before + 1e-3).find((x) => x.layer === 'music')
      const music = -20 + 20 * Math.log10(near(m.volumeEnvelope, before))
      expect(HITS[e.filename][1] + 20 * Math.log10(near(e.volumeEnvelope, c.time))).toBeCloseTo(music + 4, 0)
    }
  })

  test("the small set's two files take turns: no file again until both have played (within a round)", () => {
    const small = cuts.filter((c) => c.level < 1.8)
    expect(small.length).toBeGreaterThan(3)
    const round = (c) => Math.floor(c.time / (6 * 3600))
    for (let i = 1; i < small.length; i++) {
      // the turns count every cut in the round (also ones that fire nothing), so: next to each other
      const between = d.rawCutsInRange(small[i - 1].time + 1e-3, small[i].time)
      if (round(small[i]) !== round(small[i - 1]) || between.length) continue
      expect(stingerAt(small[i])[0].filename).not.toBe(stingerAt(small[i - 1])[0].filename)
    }
  })
})
