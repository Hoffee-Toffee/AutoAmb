/** Playlists on the clock: files in turn keep their place across appearances. */
import { describe, test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'

const T = 1_764_000_000
const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, constantEpoch: 600, seed: 'pl' }
const names = ['t1.ogg', 't2.ogg', 't3.ogg', 't4.ogg']
const lengths = [100, 70, 130, 90] // a 390 s loop
const files = () => ({ validFiles: { main: [...names] }, playCounts: { main: {} }, lastPlayedFiles: { main: null }, durations: { main: [...lengths] } })
const radio = (extra = {}) => ({ isConstant: true, category: '', sets: { main: 'x' }, cycleMode: 'files', bufferBetweenSounds: true, variance: 0, intensity: { 0: { volume: 1, frequency: 0 } }, ...extra })
const run = (layer) => createSoundscape({ config, director: {}, layers: { r: layer } }, { r: files() }, { director: { intensityAt: () => 1, activationsInRange: () => [] } })

/** The file and offset the clock says is playing at t. */
function expected(t) {
  let p = ((t % 390) + 390) % 390
  for (let i = 0; i < 4; i++) {
    if (p < lengths[i]) return [names[i], p]
    p -= lengths[i]
  }
}

describe('playlist on the clock', () => {
  test('each epoch starts with the file the clock is on, part-way, then runs in order', () => {
    const ev = run(radio({ playlist: true })).eventsInWindow(T, T + 3000, { includeEarlier: false })
    for (let k = 0; k < 5; k++) {
      const start = Math.ceil(T / 600) * 600 + k * 600
      const first = ev.filter((e) => e.start >= start - 1e-6).sort((a, b) => a.start - b.start)[0]
      const [name, offset] = expected(start)
      expect(first.filename).toBe(name)
      if (lengths[names.indexOf(name)] - offset >= 10) expect(first.fileOffset ?? 0).toBeCloseTo(offset, 3)
      const next = ev.filter((e) => e.start > first.start).sort((a, b) => a.start - b.start)[0]
      expect(next.filename).toBe(names[(names.indexOf(name) + 1) % 4])
    }
  })

  test('without it, every epoch starts at the first file', () => {
    const ev = run(radio()).eventsInWindow(T, T + 3000, { includeEarlier: false })
    for (let k = 0; k < 4; k++) {
      const start = Math.ceil(T / 600) * 600 + k * 600
      expect(ev.filter((e) => e.start >= start - 1e-6).sort((a, b) => a.start - b.start)[0].filename).toBe('t1.ogg')
    }
  })
})
