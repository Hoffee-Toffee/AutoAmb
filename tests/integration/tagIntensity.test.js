/** Tags that rise or fall with intensity (tags.json `intensity`, `strength`). */
import { describe, test, expect } from 'vitest'
import { createDirector } from '../../src/director/stateless.js'
import { createGlobalIntensity } from '../../src/director/globalIntensity.js'
import { compileProject } from '../../src/project/compile.js'

const T = 1_764_000_000
const H = 3600
const layers = { up: { tags: ['u'] }, down: { tags: ['d'] }, ...Object.fromEntries('abcdefgh'.split('').map((n) => [n, {}])) }
const base = { mode: 'v2', maxLayers: 3, minDuration: 180, maxDuration: 360, maxExtended: 720 }
const g = createGlobalIntensity(undefined, 'ti')
const mean = (a) => {
  const n = Math.max(1, Math.round((a.retirement - a.activationTime) / 10))
  let s = 0
  for (let i = 0; i < n; i++) s += g.at(a.activationTime + ((i + 0.5) * (a.retirement - a.activationTime)) / n)
  return s / n
}
const avg = (l) => l.reduce((s, x) => s + x, 0) / l.length

describe('tags following intensity', () => {
  test('compiled from tags.json', () => {
    const c = compileProject({ project: { render: {}, director: {} }, tags: { u: { intensity: 'rises' }, d: { intensity: 'falls', strength: 0.5 } }, layers: {} })
    expect(c.director.tagIntensity).toEqual({ u: { follows: 'rises', strength: 1 }, d: { follows: 'falls', strength: 0.5 } })
  })

  test('a rising tag plays at higher levels than a falling one, and than without', () => {
    const plain = createDirector(layers, base, 'ti').activationsInRange(T, T + 96 * H)
    const d = createDirector(layers, { ...base, tagIntensity: { u: { follows: 'rises', strength: 1 }, d: { follows: 'falls', strength: 1 } } }, 'ti')
    const acts = d.activationsInRange(T, T + 96 * H)
    const lv = (list, n) => avg(list.filter((a) => a.layer === n).map(mean))
    expect(lv(acts, 'up')).toBeGreaterThan(lv(plain, 'up') + 0.1)
    expect(lv(acts, 'down')).toBeLessThan(lv(plain, 'down') - 0.05)
    const why = d.choicesInRange(T, T + 6 * H).flatMap((c) => c.passed).filter((p) => p.layer === 'up' && p.why.reason === 'intensity')
    expect(why.length).toBeGreaterThan(0)
    expect(why[0].why.follows).toEqual(['u'])
  })
})
