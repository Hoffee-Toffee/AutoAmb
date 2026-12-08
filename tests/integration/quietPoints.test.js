/** enter / leave: "quiet": coming in and leaving at a file's quiet regions (FILES-SPEC §3). */
import { describe, test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { compileLayer } from '../../src/project/compile.js'
import { checkLayer } from '../../src/project/load.js'

const T = 1_764_000_000
const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, seed: 'q' }
const act = { id: 'x', layer: 'm', lane: 0, activationTime: T + 100, retirement: T + 650, duration: 550 }
const director = { intensityAt: () => 1, activationsInRange: (t0, t1) => (act.activationTime < t1 && act.retirement > t0 ? [act] : []) }
const files = (quiet) => ({ validFiles: { main: ['a.ogg'] }, playCounts: { main: {} }, lastPlayedFiles: { main: null }, durations: { main: [300] }, quiet: { main: [quiet] } })
const layer = (extra) => ({ category: '', sets: { main: 'x' }, bufferBetweenSounds: true, variance: 0, intensity: { 0: { volume: 1, frequency: 0 } }, ...extra })
const run = (l, quiet) => createSoundscape({ config, director: {}, layers: { m: l } }, { m: files(quiet) }, { director }).eventsInWindow(T, T + 900, { includeEarlier: false }).filter((e) => e.layer === 'm')

describe('quiet points', () => {
  test('settings validate and compile', () => {
    const json = { sets: { a: { files: ['a.ogg'] } }, intensity: [{ at: 0, volume: 1, spacing: 0 }], enter: 'quiet', leave: 'quiet', quiet: { below: 15, minLength: 2 } }
    expect(checkLayer(json, {})).toEqual([])
    expect(compileLayer(json)).toMatchObject({ enter: 'quiet', leave: 'quiet', quiet: { below: 15, minLength: 2 } })
  })

  test('enter: the first sound starts in a quiet region and fades in across it', () => {
    const ev = run(layer({ enter: 'quiet' }), [[50, 60], [150, 158]])
    expect([50, 150]).toContain(ev[0].fileOffset)
    expect(ev[0].fadeIn).toBeCloseTo(ev[0].fileOffset === 50 ? 10 : 8, 6)
    // Later sounds start at the beginning.
    expect(ev[1].fileOffset ?? 0).toBe(0)
  })

  test('leave: the sound playing at retirement ends in the quiet region before it, fading across it', () => {
    // Back to back: [T+100, T+400], [T+400, T+700]; retirement at T+650. Region 230-240 s in the file = T+630.
    const ev = run(layer({ leave: 'quiet' }), [[50, 60], [230, 240]])
    const last = ev.at(-1)
    expect(last.start).toBeCloseTo(T + 400, 3)
    expect(last.start + last.duration).toBeCloseTo(T + 640, 3)
    expect(last.fadeOut).toBeCloseTo(10, 6)
    // Held at its level until the quiet point (no fade from the director before it).
    expect(last.volumeEnvelope.find((p) => p.time >= T + 620).volume).toBeCloseTo(1, 6)
  })

  test('leave: no quiet region near the retirement fades as before', () => {
    const plain = run(layer({}), [[50, 60]])
    const ev = run(layer({ leave: 'quiet' }), [[50, 60]])
    expect(ev.map((e) => [e.start, e.duration])).toEqual(plain.map((e) => [e.start, e.duration]))
  })
})

describe('fades that follow the file', () => {
  test('fadeFollows: the leave fades over the fall into the quiet point, ending where it goes quiet', () => {
    // Region 230-240 s, falling from 226 s.
    const ev = run(layer({ leave: 'quiet', fadeFollows: true }), [[230, 240, 226]])
    const last = ev.at(-1)
    expect(last.start + last.duration).toBeCloseTo(T + 630, 3)
    expect(last.fadeOut).toBeCloseTo(4, 6)
  })
})

describe('quiet points: audit regressions', () => {
  test('a trimmed file: regions move with the trim', () => {
    // trimStart 20: sounds are 280 s ([T+100, T+380], [T+380, T+660]); region 280-288 in the file is 260-268
    // in the sound, so T+640-648 (in raw file time it would be T+660, past the sound).
    const fd = { ...files([[280, 288]]), options: { main: { 'a.ogg': { trimStart: 20 } } } }
    const ev = createSoundscape({ config, director: {}, layers: { m: layer({ leave: 'quiet' }) } }, { m: fd }, { director }).eventsInWindow(T, T + 900, { includeEarlier: false }).filter((e) => e.layer === 'm')
    const last = ev.at(-1)
    expect(last.start + last.duration).toBeCloseTo(T + 648, 3)
    expect(last.fadeOut).toBeCloseTo(8, 6)
  })
})
