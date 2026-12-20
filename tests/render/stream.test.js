/**
 * The live encoder: audio fed chunk by chunk into one FFmpeg process must be
 * exactly what the file renderer produces for the same span; real-time mode
 * must keep pace with the wall clock; video output must be the right length.
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { rmSync, readFileSync, writeFileSync } from 'fs'
import path from 'path'
import { spawn, spawnSync } from 'child_process'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { renderChunk } from '../../src/engine/renderChunk.js'
import { concatenateChunks } from '../../src/processor/chunkJoiner.js'
import { getAudioDuration, ffmpegPath, ffprobePath } from '../../src/utils/ffmpeg.js'
import { encoderArgs, runStream, wavPcm } from '../../src/stream/streamer.js'
import { buildFrame, buildVideoLoop } from '../../src/stream/visuals.js'
import { hasFfmpeg, makeTempDir, makeTone, levelDb, differenceDb } from '../helpers/audioProbe.js'

const T = 1_764_000_000
let dir
let mainConfig
let filesData

async function filesFor(spec) {
  const out = {}
  for (const [layer, sets] of Object.entries(spec)) {
    const entry = { validFiles: {}, playCounts: {}, lastPlayedFiles: {}, durations: {} }
    for (const [set, file] of Object.entries(sets)) {
      entry.validFiles[set] = [path.basename(file)]
      entry.playCounts[set] = {}
      entry.lastPlayedFiles[set] = null
      entry.durations[set] = [await getAudioDuration(file)]
    }
    out[layer] = entry
  }
  return out
}

const config = (extra = {}) => ({ ...mainConfig, config: { ...mainConfig.config, ...extra } })

describe('encoder arguments', () => {
  test('RTMP goes out as FLV, a file keeps its container, finite outputs get an exact length', () => {
    const live = encoderArgs({ output: 'rtmp://a.example/live2/key', videoLoop: 'loop.mp4', realtime: true })
    expect(live.slice(-3)).toEqual(['-f', 'flv', 'rtmp://a.example/live2/key'])
    expect(live).toContain('-re')
    expect(live).not.toContain('-t')
    const file = encoderArgs({ output: 'out/x.mp4', videoLoop: 'loop.mp4', seconds: 60 })
    expect(file).not.toContain('flv')
    expect(file).not.toContain('-re')
    expect(file.join(' ')).toContain('-t 60')
    expect(file.join(' ')).toContain('-c:v copy')
  })
  test('audio-only outputs ignore the picture', () => {
    const a = encoderArgs({ output: 'out/x.wav', videoLoop: 'loop.mp4' })
    expect(a).not.toContain('loop.mp4')
  })
  test('the master limiter runs in the encoder', () => {
    expect(encoderArgs({ output: 'x.mp4' }).join(' ')).toMatch(/alimiter=limit=0\.891/)
    expect(encoderArgs({ output: 'x.mp4', limiter: false }).join(' ')).not.toMatch(/alimiter/)
  })
  test('wavPcm rejects anything but float stereo 44.1 kHz', () => {
    const wav = Buffer.alloc(44 + 16)
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + 16, 4); wav.write('WAVE', 8)
    wav.write('fmt ', 12); wav.writeUInt32LE(16, 16)
    wav.writeUInt16LE(3, 20); wav.writeUInt16LE(2, 22); wav.writeUInt32LE(44100, 24)
    wav.writeUInt32LE(44100 * 8, 28); wav.writeUInt16LE(8, 32); wav.writeUInt16LE(32, 34)
    wav.write('data', 36); wav.writeUInt32LE(16, 40)
    expect(wavPcm(wav).length).toBe(16)
    wav.writeUInt16LE(1, 20) // integer PCM
    expect(() => wavPcm(wav)).toThrow(/expected 32-bit float/)
  })
})

describe.skipIf(!hasFfmpeg)('render — live encoder', () => {
  beforeAll(async () => {
    dir = makeTempDir()
    const tone = (o) => makeTone(dir, o)
    filesData = await filesFor({
      bg: { main: tone({ freq: 220, seconds: 3.3 }) },
      drip: { main: tone({ freq: 1320, seconds: 0.7, rate: 48000 }) },
      mus: { 0: tone({ freq: 440, seconds: 9 }), 1: tone({ freq: 660, seconds: 9 }) },
    })
    mainConfig = {
      config: {
        audioDir: dir, duration: 30, chunkDuration: 4, scheduleGranularity: 0.01,
        frequencyUnit: 1, volume: 1, seed: 'stream', constantEpoch: 10, outDir: dir, startTime: T,
      },
      director: { maxLayers: 2, minDuration: 8, maxDuration: 12, slotCrossfade: 0.5 },
      layers: {
        bg: { isConstant: true, category: '', sets: { main: 'tone_220Hz_3.3s_44100.wav' },
          bufferBetweenSounds: true, crossfade: 0.05, intensity: { 0: { volume: 0.2, frequency: 0 } } },
        drip: { category: '', sets: { main: 'tone_1320Hz_0.7s_48000.wav' }, bufferBetweenSounds: true,
          intensity: { 0: { volume: 0.2, frequency: 2 }, 2: { volume: 0.5, frequency: 4 } }, variance: 0.3,
          directionality: 'unique', pitchSpeedRange: [0.9, 1.1], fadeIn: 0.01, fadeOut: 0.05 },
        mus: { category: '', sets: { 0: 'tone_440Hz_9s_44100.wav', 1: 'tone_660Hz_9s_44100.wav' },
          cycleMode: 'stems', bufferBetweenSounds: true, crossfade: 0.05,
          intensity: { 0: { '0_volume': 0.3, '1_volume': 0 }, 2: { '0_volume': 0.15, '1_volume': 0.3 } } },
      },
    }
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  test('streamed audio equals the joined file render, sample for sample', { timeout: 180_000 }, async () => {
    const mc = config()
    // Reference: the file path (render chunks, join, limit).
    const ss = createSoundscape(mc, filesData)
    const files = []
    for (let s = T; s < T + 22; s += 4) files.push((await renderChunk(ss, mc, `ref${s}`, s, Math.min(s + 4, T + 22))).tempFile)
    await concatenateChunks(files, { outDir: dir, outputFile: 'reference.wav' })

    const out = path.join(dir, 'streamed.wav')
    const r = await runStream({
      soundscape: createSoundscape(mc, filesData), mainConfig: mc, output: out,
      seconds: 22, workers: 3, bufferChunks: 2,
    })
    expect(r.writtenSeconds).toBeCloseTo(22, 6)
    expect(await getAudioDuration(out)).toBeCloseTo(22, 4)
    expect(levelDb(out)).toBeGreaterThan(-40)
    expect(differenceDb(path.join(dir, 'reference.wav'), out)).toBeLessThan(-80)
  })

  test('short lead-in chunks (fast start) and an off-grid start time change nothing audible', { timeout: 180_000 }, async () => {
    // Reference: chunks on the grid from T. Streamed: starts 1.3 s in, lead-in
    // chunks of 0.5 / 1 / 1.5 s, then the 4 s grid.
    const mc = config()
    const ss = createSoundscape(mc, filesData)
    const files = []
    for (let s = T; s < T + 16; s += 4) files.push((await renderChunk(ss, mc, `lead${s}`, s, s + 4)).tempFile)
    await concatenateChunks(files, { outDir: dir, outputFile: 'lead_reference.wav' })
    const ref = path.join(dir, 'lead_reference_cut.wav')
    spawnSync(ffmpegPath, ['-v', 'error', '-y', '-i', path.join(dir, 'lead_reference.wav'), '-ss', '1.3', '-t', '13', '-c:a', 'pcm_f32le', ref])

    const startMc = config({ startTime: T + 1.3 })
    const out = path.join(dir, 'lead_streamed.wav')
    const r = await runStream({
      soundscape: createSoundscape(startMc, filesData), mainConfig: startMc, output: out,
      seconds: 13, workers: 2, bufferChunks: 2, leadIn: [0.5, 1, 1.5],
    })
    expect(r.writtenSeconds).toBeCloseTo(13, 6)
    expect(levelDb(out)).toBeGreaterThan(-40)
    expect(differenceDb(ref, out)).toBeLessThan(-80)
  })

  test('handover: the old stream ends exactly at the handover time, on the chunk grid, and says so', { timeout: 120_000 }, async () => {
    const mc = config()
    const out = path.join(dir, 'handed.wav')
    let calls = 0
    let asked = 0
    const r = await runStream({
      soundscape: createSoundscape(mc, filesData), mainConfig: mc, output: out,
      workers: 2, bufferChunks: 2,
      // Asked before each chunk: "stop at T + 12" only from the second chunk on (as when the
      // new process says it's ready while this one is streaming).
      endAt: () => (asked++ ? T + 12 : null),
      onHandedOver: () => calls++,
    })
    expect(r.handedOver).toBe(T + 12)
    expect(r.writtenSeconds).toBeCloseTo(12, 6)
    expect(await getAudioDuration(out)).toBeCloseTo(12, 3)
    expect(calls).toBe(1)
  })

  test('an encoder that dies (a refused stream, a dropped connection) fails the stream instead of hanging', { timeout: 60_000 }, async () => {
    const mc = config()
    // Nothing listens on port 9: FFmpeg can't open the output and exits; the writer must not wait forever.
    const began = performance.now()
    await expect(runStream({
      soundscape: createSoundscape(mc, filesData), mainConfig: mc, output: 'rtmp://127.0.0.1:9/live2/test',
      seconds: 30, realtime: false, bufferChunks: 2,
    })).rejects.toThrow(/encoder exited/)
    expect((performance.now() - began) / 1000).toBeLessThan(45)
  })

  test('a live stream whose connection drops reconnects in-process and stays on the clock', { timeout: 90_000 }, async () => {
    // FFmpeg as a one-shot RTMP server: the first is killed mid-stream (a dropped connection),
    // a second takes its place on the same port.
    const port = 19350 + Math.floor(Math.random() * 500)
    const url = `rtmp://127.0.0.1:${port}/live/test`
    const server = (name) => {
      const p = spawn(ffmpegPath, ['-v', 'error', '-y', '-listen', '1', '-i', url, '-c', 'copy', '-f', 'flv', path.join(dir, name)], { windowsHide: true })
      p.stderr.on('data', () => {})
      return p
    }
    const first = server('drop1.flv')
    await new Promise((r) => setTimeout(r, 800))
    const mc = config()
    const events = []
    let second = null
    const began = performance.now()
    const run = runStream({
      soundscape: createSoundscape(mc, filesData), mainConfig: mc, output: url,
      seconds: 20, realtime: true, bufferChunks: 2, onAirSeconds: 3,
      onReconnect: (r) => events.push(r),
      onStatus: (st) => {
        if (st.writtenSeconds >= 6 && !second) {
          first.kill('SIGKILL')
          second = server('drop2.flv')
        }
      },
    })
    const r = await run
    second?.kill('SIGINT')
    const wall = (performance.now() - began) / 1000 - r.startupSeconds
    expect(r.reconnects).toBe(1)
    expect(events[0].lost).toBe(true)
    expect(events.at(-1).ok).toBe(true)
    expect(r.offAirSeconds).toBeLessThan(8)
    // Still on the clock: 20 s of stream time took about 20 s, the gap skipped rather than added.
    expect(wall).toBeLessThan(23)
    expect(r.writtenSeconds).toBeCloseTo(20, 1)
    await new Promise((res) => setTimeout(res, 1000))
    expect(await getAudioDuration(path.join(dir, 'drop2.flv'))).toBeGreaterThan(5)
  })

  test('real time: keeps pace with the wall clock without underruns', { timeout: 60_000 }, async () => {
    const mc = config()
    const out = path.join(dir, 'realtime.wav')
    const began = performance.now()
    const r = await runStream({
      soundscape: createSoundscape(mc, filesData), mainConfig: mc, output: out,
      seconds: 8, realtime: true, leadSeconds: 1, bufferChunks: 1,
    })
    const wall = (performance.now() - began) / 1000 - r.startupSeconds
    // 8 s of audio, handed over up to 1 s early: about 7 s of wall time.
    expect(wall).toBeGreaterThan(6.5)
    expect(wall).toBeLessThan(9)
    expect(r.underruns).toBe(0)
  })

  test('video: still picture + bar, stream-copied loop, exact length', { timeout: 120_000 }, async () => {
    const bg = path.join(dir, 'bg.png')
    spawnSync(ffmpegPath, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x202020:s=640x360', '-frames:v', '1', bg])
    const size = { width: 640, height: 360, logo: 24, pad: 6 }
    const frame = await buildFrame({ background: bg, title: null, out: path.join(dir, 'frame.png'), ...size })
    const loop = await buildVideoLoop({ frame, out: path.join(dir, 'loop.mp4'), fps: 10, ...size })
    const out = path.join(dir, 'stream.mp4')
    await runStream({ soundscape: createSoundscape(config(), filesData), mainConfig: config(), output: out, videoLoop: loop, seconds: 13 })
    const probe = spawnSync(ffprobePath, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', out], { encoding: 'utf8' })
    const info = JSON.parse(probe.stdout)
    expect(info.streams.map((s) => s.codec_type).sort()).toEqual(['audio', 'video'])
    expect(info.streams.find((s) => s.codec_type === 'video').width).toBe(640)
    expect(parseFloat(info.format.duration)).toBeGreaterThan(12.9)
    expect(parseFloat(info.format.duration)).toBeLessThan(13.15)
  })
})
