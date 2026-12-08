/**
 * Ducking (layer `duck`): while a ducking layer plays a sound, layers with
 * its tags go down by `by` dB, from `attack` s before the sound, back up
 * over `release` s after it.
 */
import { describe, test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { compileLayer, decompileLayer } from '../../src/project/compile.js'
import { checkLayer } from '../../src/project/load.js'

const T = 1_764_000_000
const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, constantEpoch: 120, seed: 'duck' }
const files = (name, d) => ({ validFiles: { main: [name] }, playCounts: { main: {} }, lastPlayedFiles: { main: null }, durations: { main: [d] } })
const director = { intensityAt: () => 1, activationsInRange: () => [] }
const bed = { isConstant: true, category: '', tags: ['music'], sets: { main: 'x' }, bufferBetweenSounds: true, variance: 0, intensity: { 0: { volume: 1, frequency: 0 } } }
const voice = (extra = {}) => ({ isConstant: true, category: '', tags: ['speech'], sets: { main: 'x' }, bufferBetweenSounds: true, variance: 0, intensity: { 0: { volume: 1, frequency: 1 / 10 } }, ...extra })
const other = { isConstant: true, category: '', tags: ['water'], sets: { main: 'x' }, bufferBetweenSounds: true, variance: 0, intensity: { 0: { volume: 1, frequency: 0 } } }

function world(layers) {
  const fd = { bed: files('pad.ogg', 50), voice: files('pa.ogg', 3), other: files('drip.ogg', 50) }
  return createSoundscape({ config, director: {}, layers }, fd, { director })
}
/** The envelope's level at t (linear between points). */
function levelAt(e, t) {
  const p = e.volumeEnvelope
  for (let i = 1; i < p.length; i++) if (t <= p[i].time) return p[i - 1].volume + ((p[i].volume - p[i - 1].volume) * (t - p[i - 1].time)) / (p[i].time - p[i - 1].time)
  return p.at(-1).volume
}

describe('ducking', () => {
  test('the setting validates and round-trips', () => {
    const json = { sets: { a: { files: ['a.ogg'] } }, intensity: [{ at: 0, volume: 1, spacing: 5 }], duck: { tags: ['music'], by: 6, attack: 0.3, release: 1.5 } }
    expect(checkLayer(json, { music: {} })).toEqual([])
    expect(decompileLayer(compileLayer(json)).duck).toEqual(json.duck)
  })

  test('the tagged layer goes down by `by` dB while the voice plays, ramping around it; others are untouched', () => {
    const ss = world({ bed, other, voice: voice({ duck: { tags: ['music'], by: 6, attack: 0.3, release: 1.5 } }) })
    const ev = ss.eventsInWindow(T, T + 60)
    const pads = ev.filter((e) => e.layer === 'bed')
    const voices = ev.filter((e) => e.layer === 'voice' && e.start > T + 2 && e.start + e.duration < T + 45)
    expect(voices.length).toBeGreaterThan(2)
    const down = 10 ** (-6 / 20)
    for (const v of voices) {
      const pad = pads.find((p) => p.start <= v.start && p.start + p.duration >= v.start + v.duration + 2)
      if (!pad) continue
      expect(levelAt(pad, v.start + v.duration / 2)).toBeCloseTo(down, 3)
      expect(levelAt(pad, v.start - 0.15)).toBeCloseTo(1 - (1 - down) / 2, 2)
      expect(levelAt(pad, v.start - 0.35)).toBeCloseTo(1, 3)
      expect(levelAt(pad, v.start + v.duration + 0.75)).toBeCloseTo(1 - (1 - down) / 2, 2)
      expect(levelAt(pad, v.start + v.duration + 1.6)).toBeCloseTo(1, 3)
    }
    for (const o of ev.filter((e) => e.layer === 'other')) expect(o.volumeEnvelope.every((p) => p.volume === 1)).toBe(true)
  })

  test('without duck nothing changes; two layers ducking each other are ignored', () => {
    const plain = world({ bed, other, voice: voice() }).eventsInWindow(T, T + 60)
    plain.filter((e) => e.layer === 'bed').forEach((e) => expect(e.volumeEnvelope.every((p) => p.volume === 1)).toBe(true))
    const mutual = world({ bed: { ...bed, duck: { tags: ['speech'] } }, other, voice: voice({ duck: { tags: ['music'] } }) }).eventsInWindow(T, T + 60)
    mutual.filter((e) => e.layer === 'bed').forEach((e) => expect(e.volumeEnvelope.every((p) => p.volume === 1)).toBe(true))
  })
})
