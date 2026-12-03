/**
 * director.tagLimits: never more layers with a tag at once than its limit
 * (e.g. one music layer, one speech layer), constant layers included.
 */
import { describe, test, expect } from 'vitest'
import { createDirector } from '../../src/director/stateless.js'

const layer = (tags, extra = {}) => ({ tags, sets: {}, intensity: { 0: { volume: 1 } }, ...extra })

describe('tag limits', () => {
  const layers = {
    mus_a: layer(['music']),
    mus_b: layer(['music']),
    mus_c: layer(['music']),
    annc: layer(['speech']),
    computer: layer(['speech']),
    screams: layer(['vocal']),
    moans: layer(['vocal']),
    room_a: layer(['room']),
    room_b: layer(['room']),
    bg: layer(['room'], { isConstant: true }),
  }
  const limits = { music: 1, speech: 1, vocal: 2, room: 2 }
  const director = createDirector(
    layers,
    { maxLayers: 6, minDuration: 30, maxDuration: 90, tagLimits: limits },
    'tags',
  )

  test('no tag ever exceeds its limit, over several hours', () => {
    const T = 1_764_000_000
    let busiest = 0
    for (let t = T; t < T + 6 * 3600; t += 5) {
      const count = {}
      for (const name of Object.keys(layers)) {
        if (!director.isActive(name, t)) continue
        for (const tag of layers[name].tags) count[tag] = (count[tag] ?? 0) + 1
      }
      for (const [tag, n] of Object.entries(count)) expect(n, `${tag} at ${t}`).toBeLessThanOrEqual(limits[tag])
      busiest = Math.max(busiest, Object.values(count).reduce((a, b) => a + b, 0))
    }
    expect(busiest).toBeGreaterThan(3) // the lanes do fill up
  })

  test('without limits, the same layers do overlap (the test can fail)', () => {
    const free = createDirector(layers, { maxLayers: 6, minDuration: 30, maxDuration: 90 }, 'tags')
    const T = 1_764_000_000
    let overlap = false
    for (let t = T; t < T + 6 * 3600 && !overlap; t += 5) {
      const music = ['mus_a', 'mus_b', 'mus_c'].filter((n) => free.isActive(n, t)).length
      overlap = music > 1
    }
    expect(overlap).toBe(true)
  })
})

describe('tag exclusions', () => {
  test('music and vocal layers never play together (except a lane handover)', () => {
    const layers = {
      mus_a: layer(['music']),
      mus_b: layer(['music']),
      screams: layer(['vocal']),
      moans: layer(['vocal']),
      annc: layer(['speech']),
      room_a: layer(['room']),
      room_b: layer(['room']),
      clang: layer(['metal']),
      drip: layer(['water']),
    }
    const cfg = {
      maxLayers: 3,
      minDuration: 180,
      maxDuration: 360,
      tagLimits: { music: 1 },
      tagExclusions: [['music', 'vocal'], ['music', 'speech']],
    }
    const d = createDirector(layers, cfg, 'excl')
    const plan = d.activationsInRange(1_764_000_000, 1_764_000_000 + 12 * 3600)
    const isMusic = (a) => a.layer.startsWith('mus')
    const isVocal = (a) => ['screams', 'moans', 'annc'].includes(a.layer)
    let music = 0
    let vocal = 0
    for (const m of plan.filter(isMusic)) {
      music++
      for (const v of plan.filter(isVocal)) {
        const overlap = Math.min(m.retirement, v.retirement) - Math.max(m.activationTime, v.activationTime)
        if (overlap <= 0) continue
        // Only a same-lane handover may overlap, and only briefly.
        expect(v.lane, `${m.layer} with ${v.layer}`).toBe(m.lane)
        expect(overlap).toBeLessThanOrEqual(60)
      }
    }
    for (const v of plan.filter(isVocal)) vocal++
    expect(music).toBeGreaterThan(5) // both still get plenty of airtime
    expect(vocal).toBeGreaterThan(5)
  })
})
