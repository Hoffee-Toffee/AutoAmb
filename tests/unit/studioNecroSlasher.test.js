// Fixes from the necro_slasher UI build audit (audits/2026-12-05-ui-build-necro-slasher.md).
import { describe, test, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { movePoint, runsWhere } from '../../studio/src/model/points.ts'

describe('F2: pickWeight is labelled as a weight', () => {
  const schema = JSON.parse(readFileSync(new URL('../../src/project/schema/layer.schema.json', import.meta.url), 'utf8'))
  const find = (o) => {
    if (!o || typeof o !== 'object') return null
    if (o.pickWeight && o.pickWeight['x-label']) return o.pickWeight
    for (const v of Object.values(o)) {
      const f = find(v)
      if (f) return f
    }
    return null
  }
  test('label and help', () => {
    const p = find(schema)
    expect(p['x-label']).toBe('Pick weight')
    expect(p['x-help']).toMatch(/weight/i)
    expect(p['x-help']).toMatch(/running order/)
    expect(p['x-help'].length).toBeLessThanOrEqual(130)
  })
})

describe('F7: a set is drawn only where it is on', () => {
  const grid = [0, 0.5, 1, 1.5, 2]
  test('on-runs as [first, last] samples', () => {
    expect(runsWhere(grid, () => true)).toEqual([[0, 2]])
    expect(runsWhere(grid, () => false)).toEqual([])
    expect(runsWhere(grid, (i) => i <= 1)).toEqual([[0, 1]])
    expect(runsWhere(grid, (i) => i >= 2)).toEqual([[2, 2]])
    expect(runsWhere(grid, (i) => i !== 1)).toEqual([[0, 0.5], [1.5, 2]])
  })
})

describe('F8: moving a key to where it already is changes nothing', () => {
  test('movePoint returns the same array (so no history step is committed)', () => {
    const pts = [{ at: 0, volume: 1 }, { at: 1.4, spacing: 3 }]
    expect(movePoint(pts, 1.4, 1.4)).toBe(pts)
    expect(movePoint(pts, 1.4, 1.401)).toBe(pts)
    expect(movePoint(pts, 1.4, 1.5)).not.toBe(pts)
  })
})
