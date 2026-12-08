/**
 * Looped always-on layers (hold: file) with their own epochCrossfade keep the
 * outgoing loop playing through the join, so the two tones really crossfade
 * (mark 2026-12-05 11:51, "room tones need longer fades").
 */
import { test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'

const T = 1_764_000_000 // an epoch start (constantEpoch 600)
const director = { intensityAt: () => 1, activationsInRange: () => [] }
const files = {
  validFiles: { main: ['a.ogg', 'b.ogg', 'c.ogg'] },
  playCounts: { main: {} },
  lastPlayedFiles: { main: null },
  durations: { main: [37, 41, 43] },
}
const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, constantEpoch: 600, seed: 'tail' }
const layer = { isConstant: true, category: '', holdFile: true, sets: { main: 'x' }, bufferBetweenSounds: true, crossfade: 3, intensity: { 0: { volume: 1, frequency: 0 } } }
const at = (l, t0, t1) => createSoundscape({ config, director: {}, layers: { l } }, { l: files }, { director }).eventsInWindow(t0, t1)

test('the outgoing loop plays on through a 20 s join crossfade, fading out, and the new one fades in', () => {
  const ev = at({ ...layer, epochCrossfade: 20 }, T - 1, T + 19)
  // The new epoch's first sound starts exactly at the join; everything else is the old loop going on.
  const fresh = ev.filter((e) => e.start === T)
  const old = ev.filter((e) => e.start !== T)
  expect(fresh.length).toBe(1)
  expect(fresh[0].fadeIn).toBe(20)
  // Something from the old epoch sounds until the crossfade ends, fading out over it.
  const last = old.sort((a, b) => a.start + a.duration - (b.start + b.duration)).at(-1)
  expect(last.start + last.duration).toBeCloseTo(T + 20, 6)
  expect(last.fadeOut).toBeGreaterThan(3)
})

test('stateless: a window inside the crossfade sees the same sounds as one around the join', () => {
  const key = (e) => `${e.start}|${e.duration}|${e.filename}|${e.fadeIn}|${e.fadeOut}`
  const wide = at({ ...layer, epochCrossfade: 20 }, T - 60, T + 60).filter((e) => e.start < T + 15 && e.start + e.duration > T + 10).map(key)
  const narrow = at({ ...layer, epochCrossfade: 20 }, T + 10, T + 15).map(key)
  expect(narrow.sort()).toEqual(wide.sort())
})

test('without its own epochCrossfade the epoch ends at the join, as before', () => {
  const ev = at(layer, T, T + 30).filter((e) => e.start >= T)
  expect(new Set(ev.map((e) => e.filename)).size).toBe(1)
})
