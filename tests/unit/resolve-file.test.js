import { describe, expect, it } from 'vitest'
import { resolveFile, mergeOwn } from '../../src/utils/fileOptions.js'
import { fileOptions } from '../../src/utils/audio.js'

const layer = {
  fadeIn: 0.4,
  crossfade: 'auto',
  sets: {
    main: { files: ['a.wav'], fadeOut: 2 },
    calls: { files: ['a.wav'], fileSettings: { 'a.wav': { trimStart: 2, weight: 0.5 } } },
  },
}
const fileLevel = { 'a.wav': { trimStart: 1, fadeOut: 0.5, volume: 0.5 } }

describe('which setting wins for a file in a set', () => {
  it('the set’s own setting for the file, then the file’s, then the set’s / layer’s fades, then crossfade', () => {
    const r = resolveFile(layer, 'calls', 'a.wav', fileLevel['a.wav'])
    expect(r.trimStart).toEqual({ v: 2, from: 'this set' })
    expect(r.weight).toEqual({ v: 0.5, from: 'this set' })
    expect(r.volume).toEqual({ v: 0.5, from: 'file' })
    expect(r.fadeOut).toEqual({ v: 0.5, from: 'file' })
    expect(r.fadeIn).toEqual({ v: 0.4, from: 'layer' })
    const m = resolveFile(layer, 'main', 'a.wav', undefined)
    expect(m.fadeOut).toEqual({ v: 2, from: 'set' })
    expect(resolveFile({ ...layer, fadeIn: undefined }, 'main', 'a.wav').fadeIn).toEqual({ v: 'auto', from: 'crossfade' })
    expect(m.trimEnd).toEqual({ v: 0, from: 'default' })
  })

  it('agrees with what the engine plays (its per-file options)', () => {
    const compiled = { sets: { main: ['a.wav'], calls: ['a.wav'] }, fileSettings: { calls: layer.sets.calls.fileSettings } }
    const found = new Map([['a.wav', 'a.wav']])
    const opts = fileOptions(compiled, found, fileLevel)
    for (const set of ['main', 'calls']) {
      const r = resolveFile(layer, set, 'a.wav', fileLevel['a.wav'])
      for (const k of ['trimStart', 'volume', 'weight']) {
        const own = opts[set]?.['a.wav']?.[k]
        if (r[k].from === 'this set' || r[k].from === 'file') expect(own).toBe(r[k].v)
        else expect(own).toBeUndefined()
      }
    }
    expect(mergeOwn(undefined, undefined)).toBeUndefined()
  })
})
