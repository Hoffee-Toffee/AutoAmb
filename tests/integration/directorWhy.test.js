/**
 * The director explains its choices (E3, the Studio's "why / when it plays"):
 * choicesInRange re-runs the lanes' picking and records, for every piece,
 * the layer chosen and why each layer before it in the running order was
 * passed over. Explaining must not change what plays, and each reason must
 * be true of the moment it names.
 */
import { describe, test, expect } from 'vitest'
import path from 'path'
import { createDirector } from '../../src/director/stateless.js'
import { normalizeLayers } from '../../src/engine/soundscape.js'
import { readProject, REPO } from '../../src/project/load.js'
import { compileProject } from '../../src/project/compile.js'

const c = compileProject(readProject(path.join(REPO, 'projects/deadspace')), { audioDir: '/a', cacheDir: '/c' })
const layers = normalizeLayers(c.layers)
const T = 1_796_000_000
const SPAN = [T, T + 6 * 3600]

describe('director: why a layer did or did not get a turn', () => {
  test('explaining changes nothing', () => {
    const a = createDirector(layers, c.director, 'why')
    const before = JSON.stringify(a.activationsInRange(...SPAN))
    a.choicesInRange(...SPAN)
    expect(JSON.stringify(a.activationsInRange(...SPAN))).toBe(before)
    expect(JSON.stringify(createDirector(layers, c.director, 'why').activationsInRange(...SPAN))).toBe(before)
  })

  test('every piece names its layer, and the chosen layer plays then', () => {
    const d = createDirector(layers, c.director, 'why')
    const choices = d.choicesInRange(...SPAN)
    expect(choices.length).toBeGreaterThan(50)
    for (const p of choices.filter((x) => x.chosen && x.start >= SPAN[0] + 600 && x.end <= SPAN[1] - 600)) {
      // Handovers move edges a little; the middle of a piece is its layer's.
      const mid = (p.start + p.end) / 2
      expect(d.activationsInRange(mid, mid + 1).some((a) => a.layer === p.chosen), `${p.chosen} at ${mid}`).toBe(true)
    }
  })

  test('reasons are known, and true when checked', () => {
    const d = createDirector(layers, c.director, 'why')
    const limits = c.director.tagLimits ?? {}
    const seen = new Set()
    for (const p of d.choicesInRange(...SPAN)) {
      for (const { layer, why } of p.passed) {
        seen.add(why.reason)
        expect(['order', 'busy', 'tag-limit', 'excluded', 'chance']).toContain(why.reason)
        if (why.reason === 'tag-limit') expect(d.tagHolders(why.tag, p.lane, p.start, p.end).length).toBeGreaterThanOrEqual(limits[why.tag])
        if (why.reason === 'excluded') expect(d.tagHolders(why.by, p.lane, p.start, p.end).length).toBeGreaterThan(0)
        if (why.reason === 'chance') expect((layers[layer].pickWeight ?? 1) % 1).toBeGreaterThan(0)
        if (why.reason === 'busy') expect(p.lane).toBeGreaterThan(0)
      }
    }
    // Over six hours of Dead Space, the rules all show up.
    for (const r of ['order', 'tag-limit', 'excluded', 'chance']) expect(seen.has(r), r).toBe(true)
  })
})
