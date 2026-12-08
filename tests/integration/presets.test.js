/**
 * Presets as data (R1, E6): a preset only supplies defaults and shorthands
 * that expand losslessly, so "make custom" (expandPreset) gives the same
 * engine config, and a layer's own points merge with the preset's.
 */
import { describe, test, expect } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { compileLayer, expandPreset, DEFAULT_STEM_LEVELS, STEM_BUILD } from '../../src/project/compile.js'
import { checkLayer } from '../../src/project/load.js'

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'projects/deadspace')
const tags = JSON.parse(readFileSync(path.join(DIR, 'tags.json'), 'utf8'))
const layers = Object.fromEntries(
  readdirSync(path.join(DIR, 'layers')).filter((f) => f.endsWith('.json'))
    .map((f) => [f.slice(0, -5), JSON.parse(readFileSync(path.join(DIR, 'layers', f), 'utf8'))]),
)
const presetLayers = Object.entries(layers).filter(([, j]) => j.preset)

describe('make custom (expandPreset)', () => {
  test('every preset layer expands to a plain layer with the same engine config', () => {
    expect(presetLayers.length).toBe(61) // 26 + the 35 Dead Space 2 stems layers (2026-12-08)
    for (const [name, json] of presetLayers) {
      const plain = expandPreset(json)
      expect(plain.preset, name).toBeUndefined()
      expect(compileLayer(plain), name).toEqual(compileLayer(json))
    }
  })

  test('the expanded layers pass the schema and project checks', () => {
    for (const [name, json] of presetLayers) expect(checkLayer(expandPreset(json), tags), name).toEqual([])
  })

  test('a plain layer is left as it is', () => {
    expect(expandPreset(layers.necro_hunter)).toEqual(layers.necro_hunter)
  })
})

describe('preset points merge with the layer’s own', () => {
  test('a bed with its own point keeps its tier crossfade and adds the point’s values', () => {
    const bed = { preset: 'bed', folder: 'amb', sets: { a: { files: ['a'] }, b: { files: ['b'] } }, tiers: [{ at: 0, set: 'a', volume: 1 }, { at: 2, set: 'b', volume: 0.8 }] }
    const plain = compileLayer(bed)
    const withPoint = compileLayer({ ...bed, intensity: [{ at: 2, volume: 0.5 }] })
    expect(withPoint.intensity[0]).toEqual(plain.intensity[0]) // the tier at 0 survives
    expect(withPoint.intensity[2]).toEqual({ ...plain.intensity[2], volume: 0.5 })
  })

  test('stems use stemLevels, defaulting to the shared build', () => {
    const stems = { preset: 'stems', folder: 'mus', stemFiles: 'x 0{n}\\.mp3' }
    expect(compileLayer(stems).intensity).toEqual(STEM_BUILD)
    expect(compileLayer({ ...stems, stemLevels: DEFAULT_STEM_LEVELS }).intensity).toEqual(STEM_BUILD)
    const louder = compileLayer({ ...stems, stemLevels: [{ at: 0, levels: [0.5, 0, 0, 0] }, { at: 1.8, levels: [0.4, 0.5, 0.7, 1.2] }] })
    expect(louder.intensity[1.8]['3_volume']).toBe(1.2)
    expect(louder.intensity[0.6]).toBeUndefined()
  })
})
