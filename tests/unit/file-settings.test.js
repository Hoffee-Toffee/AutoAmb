import { describe, expect, it } from 'vitest'
import { fileOptions } from '../../src/utils/audio.js'
import { parseWav, wavOf } from '../../src/utils/fixes.js'

describe("a file's own settings (fileSettings.json)", () => {
  const layer = { sets: { main: ['a.wav', 'b.wav'], calls: ['a.wav'] }, fileSettings: { calls: { 'a.wav': { trimStart: 2, weight: 0.5 } } } }
  const found = new Map([['a.wav', 'a.wav'], ['b.wav', 'moved/b.wav']])

  it('apply in every set that plays the file; a set’s own setting wins per field', () => {
    const out = fileOptions(layer, found, { 'a.wav': { trimStart: 1, fadeOut: 0.5 }, 'moved/b.wav': { volume: 0.5 } })
    expect(out.main['a.wav']).toEqual({ trimStart: 1, fadeOut: 0.5 })
    expect(out.calls['a.wav']).toEqual({ trimStart: 2, fadeOut: 0.5, weight: 0.5 })
    expect(out.main['moved/b.wav']).toEqual({ volume: 0.5 })
  })

  it('without them, only the sets’ settings', () => {
    expect(fileOptions(layer, found)).toEqual({ calls: { 'a.wav': { trimStart: 2, weight: 0.5 } } })
  })
})

describe('WAV in and out', () => {
  it('float WAV round trip', () => {
    const ch = [Float32Array.from([0, 0.5, -0.25]), Float32Array.from([1, -1, 0.125])]
    const w = parseWav(wavOf(ch, 48000))
    expect(w.rate).toBe(48000)
    expect([...w.channels[0]]).toEqual([0, 0.5, -0.25])
    expect([...w.channels[1]]).toEqual([1, -1, 0.125])
  })
})
