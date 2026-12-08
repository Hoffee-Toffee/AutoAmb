/** Disabled sets: kept in the layer's JSON, never played, and given back by decompile. */
import { describe, test, expect } from 'vitest'
import { compileLayer, decompileLayer } from '../../src/project/compile.js'
import { checkLayer } from '../../src/project/load.js'
import { setDisabled } from '../../studio/src/model/sets.ts'

const layer = {
  sets: { small: { files: ['s.ogg'], volume: 0.5 }, medium: { files: ['m.ogg'] }, large: { files: ['l.ogg'] } },
  intensity: [{ at: 0, volume: 1, spacing: 5, on: ['small', 'medium'], sets: { small: { spacing: 2 } } }, { at: 1.8, on: ['large'] }],
}

describe('disabled sets', () => {
  test('left out of the engine layer, with their keys', () => {
    const json = setDisabled(layer, 'small', true)
    expect(json.sets.small.disabled).toBe(true)
    expect(checkLayer(json, {})).toEqual([])
    const c = compileLayer(json)
    expect(Object.keys(c.sets)).toEqual(['medium', 'large'])
    expect(JSON.stringify(c.intensity)).not.toContain('small')
    expect(c.small_volume).toBeUndefined()
    expect(c.intensity[0]).toMatchObject({ medium_weight: 1, large_weight: 0 })
  })

  test('decompile gives them back; enabling restores the layer as it was', () => {
    const json = setDisabled(layer, 'small', true)
    expect(decompileLayer(compileLayer(json)).sets.small).toEqual({ files: ['s.ogg'], volume: 0.5, disabled: true })
    expect(compileLayer(setDisabled(json, 'small', false))).toEqual(compileLayer(layer))
  })

  test('a disabled stem drops its own level column', () => {
    const stems = {
      preset: 'stems',
      sets: { pad: { files: ['p.ogg'] }, bass: { files: ['b.ogg'], disabled: true }, lead: { files: ['l.ogg'] } },
      stemLevels: [{ at: 0, levels: [0.5, 0.7, 0.9] }],
    }
    const c = compileLayer(stems)
    expect(Object.keys(c.sets)).toEqual(['pad', 'lead'])
    expect(c.intensity[0]).toMatchObject({ pad_volume: 0.5, lead_volume: 0.9 })
    expect(c.intensity[0].bass_volume).toBeUndefined()
  })
})
