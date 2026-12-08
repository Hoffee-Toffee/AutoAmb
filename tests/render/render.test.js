/**
 * Render tests — run the real chunk processor / joiner through FFmpeg and
 * measure the audio that comes out. These catch bugs that filter-string
 * tests cannot: an expression FFmpeg ignores, a join that drops chunks, a
 * seek that skips audio.
 *
 * Skipped automatically when FFmpeg is not installed (see FFMPEG_PATH).
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { rmSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { processChunk } from '../../src/processor/chunkProcessor.js'
import { concatenateChunks } from '../../src/processor/chunkJoiner.js'
import { getAudioDuration } from '../../src/utils/ffmpeg.js'
import {
  hasFfmpeg,
  makeTempDir,
  levelDb,
  durationOf,
  makeTone,
  differenceDb,
  peakDb,
} from '../helpers/audioProbe.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const AUDIO = path.join(__dirname, '../fixtures/audio')
const TONE_440_5S = path.join(AUDIO, 'mus', '440Hz_5s.wav')
const TONE_880_10S = path.join(AUDIO, 'amb', '880Hz_10s.wav')
const TONE_1320_3S = path.join(AUDIO, 'drp', '1320Hz_3s.wav')

let outDir
let chunkSeq = 0
const cfg = () => ({ config: { volume: 1, outDir, outputFile: 'out.wav' } })

function event(overrides = {}) {
  return {
    file: TONE_440_5S,
    filename: '440Hz_5s.wav',
    start: 0,
    duration: 5,
    startVolume: 1,
    endVolume: 1,
    layer: 'test',
    set: 'main',
    ...overrides,
  }
}

/** Render a single chunk [start, end) and return its file + carry-overs. */
async function render(events, start = 0, end = 5, carry = []) {
  const r = await processChunk(chunkSeq++, events, start, end, carry, cfg())
  return { file: r.tempFile, carry: r.nextChunkEvents }
}

/** Render consecutive chunks the way src/index.js does, then join them. */
async function renderTimeline(events, totalDuration, chunkDuration) {
  const files = []
  const carryLog = []
  let carry = []
  for (let s = 0; s < totalDuration; s += chunkDuration) {
    const e = Math.min(s + chunkDuration, totalDuration)
    const inChunk = events.filter((ev) => ev.start >= s && ev.start < e)
    const r = await render(inChunk, s, e, carry)
    files.push(r.file)
    carry = r.carry
    carryLog.push(carry.map((c) => +c.offset.toFixed(3)))
  }
  const config = { outDir, outputFile: `joined_${chunkSeq++}.wav` }
  await concatenateChunks(files, config)
  return { file: path.join(outDir, config.outputFile), carryLog }
}

describe.skipIf(!hasFfmpeg)('render — per-event volume', () => {
  beforeAll(() => (outDir = makeTempDir()))
  afterAll(() => rmSync(outDir, { recursive: true, force: true }))

  test('volume 0.1 is 20 dB quieter than volume 1', async () => {
    const full = levelDb((await render([event()])).file)
    const tenth = levelDb(
      (await render([event({ startVolume: 0.1, endVolume: 0.1 })])).file,
    )
    expect(full - tenth).toBeCloseTo(20, 0)
  })

  test('volume 0 is silent', async () => {
    const r = await render([event({ startVolume: 0, endVolume: 0 })])
    expect(levelDb(r.file)).toBeLessThan(-80)
  })

  test('a 0 → 1 ramp rises over the event', async () => {
    const { file } = await render([event({ startVolume: 0, endVolume: 1 })])
    const first = levelDb(file, { start: 0, duration: 1 })
    const last = levelDb(file, { start: 4, duration: 1 })
    expect(last - first).toBeGreaterThan(10)
  })

  test('master config volume scales the whole mix', async () => {
    const base = levelDb((await render([event()])).file)
    const r = await processChunk(chunkSeq++, [event()], 0, 5, [], {
      config: { volume: 0.5, outDir },
    })
    expect(base - levelDb(r.tempFile)).toBeCloseTo(6, 0)
  })
})

describe.skipIf(!hasFfmpeg)('render — panning', () => {
  beforeAll(() => (outDir = makeTempDir()))
  afterAll(() => rmSync(outDir, { recursive: true, force: true }))

  test('centre pan is as loud as no pan', async () => {
    const none = levelDb((await render([event()])).file)
    const centre = levelDb((await render([event({ pan: 0 })])).file)
    expect(centre).toBeCloseTo(none, 0)
  })

  test('hard left pan silences the right channel', async () => {
    const { file } = await render([event({ pan: -1 })])
    expect(levelDb(file, { channel: 'R' })).toBeLessThan(-80)
    expect(levelDb(file, { channel: 'L' })).toBeGreaterThan(-40)
  })

  test('hard right pan silences the left channel', async () => {
    const { file } = await render([event({ pan: 1 })])
    expect(levelDb(file, { channel: 'L' })).toBeLessThan(-80)
  })
})

describe.skipIf(!hasFfmpeg)('render — mixing layers', () => {
  beforeAll(() => (outDir = makeTempDir()))
  afterAll(() => rmSync(outDir, { recursive: true, force: true }))

  test('each layer keeps its own volume inside a mix', async () => {
    const { file } = await render([
      event({ file: TONE_440_5S, startVolume: 1, endVolume: 1 }),
      event({
        file: TONE_1320_3S,
        duration: 3,
        startVolume: 0.1,
        endVolume: 0.1,
      }),
    ])
    const a = levelDb(file, { start: 0, duration: 3, freq: 440 })
    const b = levelDb(file, { start: 0, duration: 3, freq: 1320 })
    expect(a - b).toBeCloseTo(20, 0)
  })

  test('mixing does not normalise: adding a layer leaves the first unchanged', async () => {
    const alone = levelDb((await render([event()])).file, { freq: 440 })
    const mixed = levelDb(
      (
        await render([
          event(),
          event({ file: TONE_1320_3S, duration: 3 }),
        ])
      ).file,
      { start: 0, duration: 3, freq: 440 },
    )
    expect(mixed).toBeCloseTo(alone, 0)
  })

  test('an event is silent before its start time', async () => {
    const { file } = await render([event({ start: 2, duration: 3 })])
    expect(levelDb(file, { start: 0, duration: 1.9 })).toBeLessThan(-80)
    expect(levelDb(file, { start: 2.1, duration: 2.8 })).toBeGreaterThan(-40)
  })
})

describe.skipIf(!hasFfmpeg)('render — chunk joining', () => {
  beforeAll(() => (outDir = makeTempDir()))
  afterAll(() => rmSync(outDir, { recursive: true, force: true }))

  test('joined output is as long as all chunks together', async () => {
    const { file } = await renderTimeline(
      [event({ start: 0 }), event({ start: 5 }), event({ start: 10 })],
      15,
      5,
    )
    expect(durationOf(file)).toBeCloseTo(15, 1)
  })

  test('audio from later chunks survives the join', async () => {
    const { file } = await renderTimeline(
      [event({ start: 10, file: TONE_440_5S })],
      15,
      5,
    )
    expect(levelDb(file, { start: 10.2, duration: 4.6 })).toBeGreaterThan(-40)
  })
})

describe.skipIf(!hasFfmpeg)('render — sounds spanning chunks', () => {
  beforeAll(() => (outDir = makeTempDir()))
  afterAll(() => rmSync(outDir, { recursive: true, force: true }))

  const long = () =>
    event({ file: TONE_880_10S, filename: '880Hz_10s.wav', start: 1, duration: 10 })

  test('carry-over offsets advance by the time played in each chunk', async () => {
    const { carryLog } = await renderTimeline([long()], 12, 4)
    expect(carryLog).toEqual([[3], [7], []])
  })

  test('a 10 s sound plays continuously across three chunks', async () => {
    const { file } = await renderTimeline([long()], 12, 4)
    const source = levelDb(TONE_880_10S)
    // Inside each chunk the tone should be at full level...
    for (const [s, d] of [[1.1, 2.8], [4.1, 3.8], [8.1, 2.8]]) {
      expect(levelDb(file, { start: s, duration: d })).toBeCloseTo(source, 0)
    }
    // ...and silent after it ends at 11 s.
    expect(levelDb(file, { start: 11.1, duration: 0.8 })).toBeLessThan(-80)
  })

  test('a volume ramp continues smoothly across chunk boundaries', async () => {
    // 0 → 1 over 10 s; at the 5 s and 9 s marks the gain should be ~0.4 and ~0.8.
    const { file } = await renderTimeline(
      [{ ...long(), startVolume: 0, endVolume: 1 }],
      12,
      4,
    )
    const source = levelDb(TONE_880_10S)
    const at = (t) => levelDb(file, { start: t - 0.1, duration: 0.2 }) - source
    expect(at(5)).toBeCloseTo(20 * Math.log10(0.4), 0)
    expect(at(9)).toBeCloseTo(20 * Math.log10(0.8), 0)
  })
})

describe.skipIf(!hasFfmpeg)('render — pitch / speed', () => {
  let tones
  beforeAll(() => {
    outDir = makeTempDir()
    tones = {
      r44: makeTone(outDir, { freq: 440, seconds: 4, rate: 44100 }),
      r48: makeTone(outDir, { freq: 440, seconds: 4, rate: 48000 }),
    }
  })
  afterAll(() => rmSync(outDir, { recursive: true, force: true }))

  for (const rate of ['r44', 'r48']) {
    test(`pitch factor 1.5 moves a 440 Hz ${rate} tone to 660 Hz`, async () => {
      const { file } = await render([
        event({ file: tones[rate], duration: 4, pitchSpeedFactor: 1.5 }),
      ])
      const window = { start: 0.5, duration: 3 }
      expect(
        levelDb(file, { ...window, freq: 660 }) -
          levelDb(file, { ...window, freq: 440 }),
      ).toBeGreaterThan(20)
    })
  }

  test('pitch shift keeps the event start time and length', async () => {
    const { file } = await render(
      [event({ start: 2, duration: 2, file: makeTone(outDir, { freq: 440, seconds: 2 }), pitchSpeedFactor: 1.2 })],
      0,
      5,
    )
    expect(levelDb(file, { start: 0, duration: 1.9 })).toBeLessThan(-80)
    expect(levelDb(file, { start: 2.1, duration: 1.8 })).toBeGreaterThan(-40)
    expect(levelDb(file, { start: 4.15, duration: 0.8 })).toBeLessThan(-80)
  })
})

describe.skipIf(!hasFfmpeg)('render — stems and volume automation', () => {
  let tones
  beforeAll(() => {
    outDir = makeTempDir()
    tones = {
      a: makeTone(outDir, { freq: 440, seconds: 10 }),
      inv: makeTone(outDir, { freq: 440, seconds: 10, invert: true }),
      mp3: makeTone(outDir, { freq: 440, seconds: 10, ext: 'mp3' }),
    }
  })
  afterAll(() => rmSync(outDir, { recursive: true, force: true }))

  const stem = (file, o = {}) =>
    event({ file, filename: path.basename(file), start: 1.3, duration: 10, ...o })

  test('stems stay sample-aligned across chunk boundaries', { timeout: 60_000 }, async () => {
    // A tone plus its inverted copy cancels only if every sample lines up,
    // including after each carry-over resumes in the next chunk.
    const { file } = await renderTimeline([stem(tones.a), stem(tones.inv)], 12, 4)
    const alone = levelDb((await renderTimeline([stem(tones.a)], 12, 4)).file)
    expect(alone).toBeGreaterThan(-40)
    expect(levelDb(file)).toBeLessThan(-80)
  })

  test('an MP3 resumed across chunks matches one continuous render', async () => {
    // Guards against inexact seeking in compressed files.
    const chunked = await renderTimeline([stem(tones.mp3)], 12, 4)
    const whole = await renderTimeline([stem(tones.mp3)], 12, 12)
    expect(differenceDb(chunked.file, whole.file)).toBeLessThan(-80)
  })

  test('volume follows the envelope through a peak, across chunks', async () => {
    // 0 → 1 → 0 over 10 s, peaking at 6.3 s (5 s into the sound).
    const volumeEnvelope = [
      { time: 1.3, volume: 0 },
      { time: 6.3, volume: 1 },
      { time: 11.3, volume: 0 },
    ]
    const { file } = await renderTimeline(
      [stem(tones.a, { volumeEnvelope, startVolume: 0, endVolume: 0 })],
      12,
      4,
    )
    const source = levelDb(tones.a)
    const at = (t) => levelDb(file, { start: t - 0.1, duration: 0.2 }) - source
    expect(at(6.3)).toBeCloseTo(0, 0) // peak
    expect(at(3.8)).toBeCloseTo(20 * Math.log10(0.5), 0) // halfway up
    expect(at(8.8)).toBeCloseTo(20 * Math.log10(0.5), 0) // halfway down
  })

  test('two stems keep their own volume curves inside the mix', async () => {
    const up = [{ time: 0, volume: 0 }, { time: 10, volume: 1 }]
    const flat = [{ time: 0, volume: 0.5 }, { time: 10, volume: 0.5 }]
    const { file } = await renderTimeline(
      [
        event({ file: tones.a, duration: 10, volumeEnvelope: flat }),
        event({ file: TONE_1320_3S, duration: 3, start: 7, volumeEnvelope: [{ time: 7, volume: 0.7 }, { time: 10, volume: 1 }] }),
        event({ file: TONE_880_10S, duration: 10, volumeEnvelope: up }),
      ],
      10,
      4,
    )
    const at = (t, freq) => levelDb(file, { start: t - 0.1, duration: 0.2, freq })
    // Flat stem: same level early and late. Rising stem: +6 dB from 4.5 s to 9 s.
    expect(at(9, 440) - at(4.5, 440)).toBeCloseTo(0, 0)
    expect(at(9, 880) - at(4.5, 880)).toBeCloseTo(20 * Math.log10(0.9 / 0.45), 0)
  })
})

describe.skipIf(!hasFfmpeg)('render — durations, limiter and fades', () => {
  beforeAll(() => (outDir = makeTempDir()))
  afterAll(() => rmSync(outDir, { recursive: true, force: true }))

  test('durations are measured from decoded audio, not the header', async () => {
    // 1.2345 s at 48 kHz = 59256 samples exactly.
    const wav = makeTone(outDir, { freq: 300, seconds: 1.2345, rate: 48000 })
    expect(await getAudioDuration(wav)).toBeCloseTo(59256 / 48000, 9)
    const mp3 = makeTone(outDir, { freq: 300, seconds: 1.2345, rate: 48000, ext: 'mp3' })
    expect(Math.abs((await getAudioDuration(mp3)) - 1.2345)).toBeLessThan(0.002)
  })

  test('back-to-back MP3 loops join with no gap', async () => {
    const t = makeTone(outDir, { freq: 220, seconds: 2.5, ext: 'mp3' })
    const d = await getAudioDuration(t)
    const { file } = await renderTimeline(
      [0, 1, 2].map((i) => event({ file: t, duration: d, start: i * d })),
      7.5,
      4,
    )
    // 20 ms windows straddling each join stay at full level.
    for (const j of [d, 2 * d]) {
      expect(levelDb(file, { start: j - 0.01, duration: 0.02 })).toBeCloseTo(levelDb(t), 0)
    }
  })

  test('the master limiter keeps peaks under the -1 dBFS ceiling', async () => {
    // 4x gain on a -21 dBFS-peak tone, plus three more layers: ~+3 dB over.
    const loud = [0, 1, 2, 3].map(() => event({ startVolume: 4, endVolume: 4 }))
    const { file } = await renderTimeline(loud, 5, 5)
    expect(peakDb(file)).toBeLessThanOrEqual(-0.9)
  })

  test('the limiter leaves material below the ceiling untouched', async () => {
    const { file } = await renderTimeline([event()], 5, 5)
    expect(levelDb(file)).toBeCloseTo(levelDb(TONE_440_5S), 1)
  })

  test('fade in and out shape the start and end, across chunk joins', async () => {
    const long = event({
      file: TONE_880_10S, duration: 10, start: 1, fadeIn: 2, fadeOut: 4,
    })
    const { file } = await renderTimeline([long], 12, 4)
    const source = levelDb(TONE_880_10S)
    const at = (t) => levelDb(file, { start: t - 0.05, duration: 0.1 }) - source
    expect(at(2)).toBeCloseTo(20 * Math.log10(0.5), 0) // halfway through fade-in
    expect(at(5)).toBeCloseTo(0, 0) // full level in the middle
    expect(at(9)).toBeCloseTo(20 * Math.log10(0.5), 0) // halfway through fade-out (crosses 8 s join)
    expect(levelDb(file, { start: 10.9, duration: 0.1 })).toBeLessThan(-40)
  })
})

describe.skipIf(!hasFfmpeg)('render — clicks', () => {
  beforeAll(() => (outDir = makeTempDir()))
  afterAll(() => rmSync(outDir, { recursive: true, force: true }))

  // Pure tones have no energy above 6 kHz, so any there is a click.
  const clickDb = (file) => levelDb(file, { highpass: 6000, peak: true })
  // 554 Hz × 0.4 s ends mid-cycle: a hard edge (click) at both ends.
  const edgy = () => makeTone(outDir, { freq: 554, seconds: 0.4 })

  test('short fades remove clicks at abrupt file edges', async () => {
    const t = edgy()
    const evs = (o) => [0.5, 1.5, 2.5].map((s) => event({ file: t, duration: 0.4, start: s, ...o }))
    const raw = (await renderTimeline(evs({}), 4, 4)).file
    const faded = (await renderTimeline(evs({ fadeIn: 0.005, fadeOut: 0.005 }), 4, 4)).file
    expect(clickDb(raw)).toBeGreaterThan(-50)
    expect(clickDb(faded)).toBeLessThan(clickDb(raw) - 30)
  })

  test('a crossfaded loop hides a seam between the end and start of a file', async () => {
    const t = edgy()
    const d = 0.4
    const hard = [0, 1, 2, 3].map((i) => event({ file: t, duration: d, start: i * d }))
    const xf = 0.02
    const soft = [0, 1, 2, 3].map((i) =>
      event({ file: t, duration: d, start: i * (d - xf), fadeIn: xf, fadeOut: xf }),
    )
    const window = { start: 0.45, duration: 0.8 } // contains two joins, no outer edges
    const hardDb = levelDb((await renderTimeline(hard, 2, 2)).file, { ...window, highpass: 6000, peak: true })
    const softDb = levelDb((await renderTimeline(soft, 2, 2)).file, { ...window, highpass: 6000, peak: true })
    expect(hardDb).toBeGreaterThan(-50)
    expect(softDb).toBeLessThan(hardDb - 30)
  })
})

describe.skipIf(!hasFfmpeg)('render — joining a file part-way (startAt anywhere)', () => {
  let tone
  beforeAll(() => {
    outDir = makeTempDir()
    // 441 Hz: a period of exactly 100 samples, so 50 samples in is the tone inverted.
    tone = makeTone(outDir, { freq: 441, seconds: 10 })
  })
  afterAll(() => rmSync(outDir, { recursive: true, force: true }))

  const sound = (o = {}) => event({ file: tone, filename: path.basename(tone), start: 1.3, duration: 8, ...o })

  test('a sound with fileOffset starts that far into its file, sample-exact, across chunks', { timeout: 60_000 }, async () => {
    const half = 50 / 44100
    const joined = sound({ fileOffset: 1 + half, duration: 8 }) // the tone, half a period on: inverted
    const { file } = await renderTimeline([sound(), joined], 12, 4)
    const alone = levelDb((await renderTimeline([sound()], 12, 4)).file)
    expect(alone).toBeGreaterThan(-40)
    expect(levelDb(file)).toBeLessThan(-80)
  })

  test('it plays for its duration from there, then stops', async () => {
    const { file } = await renderTimeline([sound({ start: 0, fileOffset: 7, duration: 3 })], 6, 2)
    expect(levelDb(file, { start: 0.1, duration: 2.8 })).toBeGreaterThan(-40)
    expect(levelDb(file, { start: 3.05, duration: 2.9 })).toBeLessThan(-80)
  })
})

describe.skipIf(!hasFfmpeg)('render — distance (wall graded)', () => {
  let low, high
  beforeAll(() => {
    outDir = makeTempDir()
    low = makeTone(outDir, { freq: 441, seconds: 10 })
    high = makeTone(outDir, { freq: 5000, seconds: 10 })
  })
  afterAll(() => rmSync(outDir, { recursive: true, force: true }))

  const sound = (file, o = {}) => event({ file, filename: path.basename(file), start: 0.5, duration: 8, ...o })
  const level = async (events) => levelDb((await renderTimeline(events, 10, 5)).file, { start: 1, duration: 7 })

  test('far is quieter, and highs go far more than lows; near is as recorded', { timeout: 120_000 }, async () => {
    const lowNear = await level([sound(low)])
    const lowFar = await level([sound(low, { distance: 1 })])
    const highNear = await level([sound(high)])
    const highFar = await level([sound(high, { distance: 1 })])
    const lowHalf = await level([sound(low, { distance: 0.5 })])
    expect(lowNear - lowFar).toBeGreaterThan(25)
    expect(lowNear - lowFar).toBeLessThan(50)
    expect(highNear - highFar).toBeGreaterThan(lowNear - lowFar + 20)
    expect(lowHalf).toBeLessThan(lowNear - 8)
    expect(lowHalf).toBeGreaterThan(lowFar + 5)
  })

  test('a far sound across chunks matches one rendered in one chunk', { timeout: 60_000 }, async () => {
    const e = sound(low, { distance: 0.7, start: 0.5, duration: 8 })
    const split = levelDb((await renderTimeline([e], 10, 3)).file, { start: 1, duration: 7 })
    const whole = levelDb((await renderTimeline([e], 10, 10)).file, { start: 1, duration: 7 })
    expect(Math.abs(split - whole)).toBeLessThan(0.2)
  })
})
