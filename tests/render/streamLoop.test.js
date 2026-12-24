/**
 * Loop mode's picture (STREAM-SPEC.md steps 2-3): background layers with
 * periodic motions and the bar text join seamlessly (the frame after the
 * last equals the first, on raw frames), the loop is cached, a start at
 * phase T mod L lands within a keyframe of it, and a stream-copied loop
 * keeps step with the audio (a short drift check; the 3-hour soak is not
 * run here).
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { mkdirSync, rmSync, statSync } from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'
import { ffmpegPath, ffprobePath, getAudioDuration } from '../../src/utils/ffmpeg.js'
import { buildLoop, ensureLoop, rotateLoop, startPhase, loopKey } from '../../src/stream/loop.js'
import { encoderArgs, runStream } from '../../src/stream/streamer.js'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { hasFfmpeg, makeTempDir, makeTone } from '../helpers/audioProbe.js'

const W = 320
const H = 180
const FPS = 10
const SIZE = [W, H]
const FRAME = W * H * 3
const frame = (buf, i) => buf.subarray(i * FRAME, (i + 1) * FRAME)

let dir // a temp "project": <dir>/stream/ holds the images
let out

const ff = (args) => {
  const r = spawnSync(ffmpegPath, ['-hide_banner', '-v', 'error', '-y', ...args], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(r.stderr)
}

const layers = () => [
  { file: 'bg.png', pan: { x: 40, y: 12, period: 15 }, zoom: { amount: 1.05, period: 5 } },
  { file: 'fog.png', drift: { x: -1, period: 15 }, breathe: { opacity: [0.2, 0.7], period: 3 } },
]

describe('encoder arguments for a dry run', () => {
  test('"null" encodes and throws away (no file, no disk)', () => {
    const a = encoderArgs({ output: 'null', videoLoop: 'loop.mp4', realtime: true })
    expect(a.slice(-3)).toEqual(['-f', 'null', '-'])
    expect(a.join(' ')).toContain('-c:v copy')
    expect(a).toContain('-re')
  })
})

describe.skipIf(!hasFfmpeg)('render — stream loop', () => {
  beforeAll(() => {
    dir = makeTempDir()
    out = path.join(dir, 'out')
    mkdirSync(path.join(dir, 'stream'), { recursive: true })
    ff(['-f', 'lavfi', '-i', 'testsrc2=s=400x240', '-frames:v', '1', path.join(dir, 'stream/bg.png')])
    // tileable across the width, half transparent
    ff(['-f', 'lavfi', '-i', 'color=c=black:s=320x180', '-vf', "format=rgba,geq=r=200:g=210:b=220:a='128+120*sin(2*PI*2*X/W+3*Y/H)'", '-frames:v', '1', path.join(dir, 'stream/fog.png')])
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }))

  for (const text of [
    { mode: 'rotate', hold: 4, fade: 0.5, lines: ['{project}', 'Generated live; it never repeats', '100% «unicode» \'quotes\', commas: ok'] },
    { mode: 'ticker', speed: 'fast', lines: ['{project}', 'a ticker line', 'another one'] },
    { mode: 'static', lines: ['One line'] },
  ]) {
    test(`seamless: two moving layers and ${text.mode} text, the frame after the last equals the first`, { timeout: 120_000 }, async () => {
      const visuals = { loop: 15, layers: layers(), bar: { text } }
      const N = 15 * FPS
      const raw = await buildLoop({ visuals, dir, project: 'Test', size: SIZE, fps: FPS, frames: N + 1, raw: true })
      expect(raw.length).toBe((N + 1) * FRAME)
      expect(frame(raw, N).equals(frame(raw, 0))).toBe(true)
      // and it moves: half a loop in, the picture differs
      expect(frame(raw, N / 2).equals(frame(raw, 0))).toBe(false)
      expect(frame(raw, 1).equals(frame(raw, 0))).toBe(false)
    })
  }

  test('each motion alone repeats on its own period', { timeout: 120_000 }, async () => {
    // zoom every 5 s: frames 0 and 50 match even though the 15 s loop hasn't ended
    const visuals = { loop: 15, layers: [{ file: 'bg.png', zoom: { amount: 1.1, period: 5 } }], bar: {} }
    const raw = await buildLoop({ visuals, dir, size: SIZE, fps: FPS, frames: 51, raw: true, assets: { title: null, gear: null, font: null } })
    expect(frame(raw, 50).equals(frame(raw, 0))).toBe(true)
    expect(frame(raw, 25).equals(frame(raw, 0))).toBe(false)
  })

  test('fit "height": a wide strip keeps its width and turns round once per period, seamlessly', { timeout: 120_000 }, async () => {
    // red = x along a 900 px strip (5× the frame at this height)
    ff(['-f', 'lavfi', '-i', 'color=c=black:s=900x180', '-vf', "format=rgb24,geq=r='X*255/W':g=60:b=60", '-frames:v', '1', path.join(dir, 'stream/strip.png')])
    const visuals = { loop: 15, layers: [{ file: 'strip.png', fit: 'height', drift: { x: -1, period: 15 } }], bar: {} }
    const N = 15 * FPS
    const raw = await buildLoop({ visuals, dir, size: SIZE, fps: FPS, frames: N + 1, raw: true, assets: { title: null, gear: null, font: null } })
    expect(frame(raw, N).equals(frame(raw, 0))).toBe(true)
    const red = (i, x) => frame(raw, i)[x * 3]
    // not squashed: across the frame red climbs by 320 of the strip's 900 px
    expect(red(0, W - 1) - red(0, 0)).toBeGreaterThan(80)
    expect(red(0, W - 1) - red(0, 0)).toBeLessThan(100)
    // a quarter of the way through, the view starts a quarter of the way along
    expect(Math.abs(red(N / 4, 0) - 225 * 255 / 900)).toBeLessThan(4)
  })

  let built
  test('the loop is cached: a second start does not rebuild', { timeout: 120_000 }, async () => {
    const o = { visuals: { loop: 15, layers: layers(), bar: { text: { mode: 'static', lines: ['x'] } } }, dir, project: 'Test', size: SIZE, fps: FPS, videoBitrate: '500k', preset: 'ultrafast', outRoot: out }
    const first = await ensureLoop(o)
    expect(first.cached).toBe(false)
    const mtime = statSync(first.file).mtimeMs
    const second = await ensureLoop(o)
    expect(second).toMatchObject({ cached: true, file: first.file })
    expect(statSync(first.file).mtimeMs).toBe(mtime)
    expect(path.basename(first.file)).toBe(`loop-${first.key}.mp4`)
    // anything that changes the picture changes the key
    expect(loopKey({ ...o, project: 'Other' })).not.toBe(first.key)
    expect(loopKey({ ...o, size: [640, 360] })).not.toBe(first.key)
    // 15 s at 10 fps, keyframes every 2 s
    const probe = spawnSync(ffprobePath, ['-v', 'error', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', first.file], { encoding: 'utf8' })
    expect(Number(probe.stdout.trim())).toBe(150)
    built = first.file
  })

  test('start phase: a restart begins within 2 s of T mod L, on the same picture', { timeout: 120_000 }, async () => {
    expect(built).toBeTruthy()
    const T = 1_764_000_000 + 9.6 // T mod 15 = 9.6 (1_764_000_000 is a multiple of 15... and of 120)
    const p = startPhase(T, 15)
    expect(p.exact).toBeCloseTo(9.6, 6)
    expect(p.offset).toBe(8)
    const rotated = await rotateLoop(built, p.offset, path.join(out, 'phase.mp4'))
    const decode = (file, args = []) => spawnSync(ffmpegPath, ['-v', 'error', ...args, '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1e8 }).stdout
    // rotated frame 0 is the loop's frame at 8 s
    const want = spawnSync(ffmpegPath, ['-v', 'error', '-i', built, '-vf', `select=eq(n\\,${8 * FPS})`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1e8 }).stdout
    expect(decode(rotated).equals(want)).toBe(true)
    // still a whole loop
    const probe = spawnSync(ffprobePath, ['-v', 'error', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', rotated], { encoding: 'utf8' })
    expect(Number(probe.stdout.trim())).toBe(150)
    expect(await rotateLoop(built, 0, path.join(out, 'phase0.mp4'))).toBe(built)
  })

  test('drift check: 60 s of stream-copied rotated loop keeps step with the audio', { timeout: 180_000 }, async () => {
    expect(built).toBeTruthy()
    const tone = makeTone(dir, { freq: 220, seconds: 3.3 })
    const files = { bg: { validFiles: { main: [path.basename(tone)] }, playCounts: { main: {} }, lastPlayedFiles: { main: null }, durations: { main: [await getAudioDuration(tone)] } } }
    const mc = {
      config: { audioDir: dir, duration: 60, chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, volume: 1, seed: 'drift', constantEpoch: 30, outDir: dir, startTime: 1_764_000_000 },
      director: { maxLayers: 1, minDuration: 8, maxDuration: 12, slotCrossfade: 0.5 },
      layers: { bg: { isConstant: true, category: '', sets: { main: path.basename(tone) }, bufferBetweenSounds: true, crossfade: 0.05, intensity: { 0: { volume: 0.2, frequency: 0 } } } },
    }
    const rotated = await rotateLoop(built, 6, path.join(out, 'phase-drift.mp4'))
    const file = path.join(out, 'drift.mkv')
    await runStream({ soundscape: createSoundscape(mc, files), mainConfig: mc, output: file, videoLoop: rotated, seconds: 60, workers: 2, bufferChunks: 2 })
    const probe = (sel) =>
      spawnSync(ffprobePath, ['-v', 'error', '-select_streams', sel, '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file], { encoding: 'utf8' })
        .stdout.trim()
        .split(/\r?\n/)
        .map(Number)
    const v = probe('v')
    const a = probe('a')
    // monotonic video timestamps across four passes of the loop, at 10 fps
    for (let i = 1; i < v.length; i++) expect(v[i] - v[i - 1]).toBeCloseTo(0.1, 3)
    expect(v.length).toBeGreaterThanOrEqual(595)
    expect(Math.abs(v.at(-1) + 0.1 - (a.at(-1) + 1024 / 44100))).toBeLessThan(0.15)
  })

  test('a dry run to "null" runs and writes nothing', { timeout: 120_000 }, async () => {
    const tone = makeTone(dir, { freq: 330, seconds: 2 })
    const files = { bg: { validFiles: { main: [path.basename(tone)] }, playCounts: { main: {} }, lastPlayedFiles: { main: null }, durations: { main: [await getAudioDuration(tone)] } } }
    const mc = {
      config: { audioDir: dir, duration: 8, chunkDuration: 4, scheduleGranularity: 0.01, frequencyUnit: 1, volume: 1, seed: 'dry', constantEpoch: 30, outDir: dir, startTime: 1_764_000_000 },
      director: { maxLayers: 1, minDuration: 8, maxDuration: 12, slotCrossfade: 0.5 },
      layers: { bg: { isConstant: true, category: '', sets: { main: path.basename(tone) }, bufferBetweenSounds: true, intensity: { 0: { volume: 0.2, frequency: 0 } } } },
    }
    const r = await runStream({ soundscape: createSoundscape(mc, files), mainConfig: mc, output: 'null', videoLoop: built, seconds: 8, bufferChunks: 1 })
    expect(r.writtenSeconds).toBeCloseTo(8, 6)
  })
})

describe.skipIf(!hasFfmpeg)('stream loop: audit regressions', () => {
  test("a font under a folder with an apostrophe still draws text", async () => {
    const { filterPath, ASSETS } = await import('../../src/stream/loop.js')
    const { copyFileSync } = await import('fs')
    const dir = path.join(makeTempDir(), "it's [odd], dir; x")
    mkdirSync(dir, { recursive: true })
    const font = path.join(dir, 'font.ttf')
    copyFileSync(ASSETS.font, font)
    const r = spawnSync(ffmpegPath, ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:d=0.2', '-vf', `drawtext=fontfile=${filterPath(font)}:text=hi:fontcolor=white`, '-f', 'null', '-'], { encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
    rmSync(path.dirname(dir), { recursive: true, force: true })
  })

  test('old loops are pruned: the newest three stay, the one in use always stays', async () => {
    const { pruneLoops } = await import('../../src/stream/loop.js')
    const { writeFileSync, utimesSync, readdirSync } = await import('fs')
    const dir = makeTempDir()
    const names = ['loop-aa.mp4', 'loop-bb.mp4', 'loop-cc.mp4', 'loop-dd.mp4', 'loop-ee.mp4']
    names.forEach((n, i) => {
      writeFileSync(path.join(dir, n), 'x')
      utimesSync(path.join(dir, n), new Date(1000 * (i + 1)), new Date(1000 * (i + 1)))
    })
    writeFileSync(path.join(dir, 'loop-ff.mp4.123-abc.part'), 'x')
    utimesSync(path.join(dir, 'loop-ff.mp4.123-abc.part'), new Date(0), new Date(0))
    await pruneLoops(dir, path.join(dir, 'loop-aa.mp4'))
    expect(readdirSync(dir).sort()).toEqual(['loop-aa.mp4', 'loop-cc.mp4', 'loop-dd.mp4', 'loop-ee.mp4'])
    rmSync(dir, { recursive: true, force: true })
  })
})
