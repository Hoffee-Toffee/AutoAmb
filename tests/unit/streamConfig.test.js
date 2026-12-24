/**
 * stream.json (STREAM-SPEC.md section 3): the schema, the old project.json
 * block's migration, and the checks that suggest a fix (periods that don't
 * divide the loop, missing files, text too long for its mode).
 */
import { describe, test, expect, afterAll } from 'vitest'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { REPO, checkStreamJson, checkProject } from '../../src/project/load.js'
import {
  readStreamConfig,
  streamSettings,
  visualsFor,
  checkStreamConfig,
  fromProjectStream,
  dividesLoop,
  nearestDivisors,
  tickerPeriod,
  barGeometry,
} from '../../src/stream/config.js'
import { migrateStream } from '../../src/stream/migrate.js'
import { startPhase, breatheAt, breatheLevels, phaseAt } from '../../src/stream/loop.js'
import { secretsDir, secretPaths, maskSecrets } from '../../src/stream/secrets.js'
import { debugPanelSvg } from '../../src/stream/debugPanel.js'
import { barLayout } from '../../src/stream/visuals.js'

const DEADSPACE = path.join(REPO, 'projects/deadspace')
const temps = []
afterAll(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })))

const errorsOf = (config, o) => checkStreamConfig(config, o).filter((p) => p.level === 'error')

describe('stream.json', () => {
  test("deadspace's stream.json is valid and passes the checks", () => {
    const r = readStreamConfig(DEADSPACE)
    expect(r.source).toBe('stream.json')
    expect(r.problems).toEqual([])
    expect(errorsOf(r.config, { dir: DEADSPACE, project: 'Dead Space' })).toEqual([])
    const main = streamSettings(r.config, 'main')
    expect(main).toMatchObject({ kind: 'normal', mode: 'loop', size: [1920, 1080], fps: 30, videoBitrate: '4500k' })
    expect(visualsFor(r.config, main).layers).toHaveLength(2)
    // project.json no longer has the old block, and is still valid
    const project = JSON.parse(readFileSync(path.join(DEADSPACE, 'project.json'), 'utf8'))
    expect(project.stream).toBeUndefined()
    expect(checkProject({ project, layers: {} }).filter((p) => p.file === 'project.json')).toEqual([])
  })

  test('defaults: 1080p30 at 4500k, loop mode, a 120 s loop', () => {
    const s = streamSettings({ streams: { main: {} } })
    expect(s).toMatchObject({ size: [1920, 1080], fps: 30, videoBitrate: '4500k', audioBitrate: '192k', mode: 'loop', kind: 'normal' })
    expect(visualsFor({}).loop).toBe(120)
    expect(() => streamSettings({ streams: {} }, 'nope')).toThrow(/no stream 'nope'/)
  })

  test('the schema rejects stray keys, odd stream names and bad bitrates', () => {
    expect(checkStreamJson({ streams: { main: { title: 'x' } } }).join()).toMatch(/additional/)
    expect(checkStreamJson({ streams: { 'Main Stream': {} } }).length).toBeGreaterThan(0)
    expect(checkStreamJson({ streams: { main: { videoBitrate: '4.5M' } } }).length).toBeGreaterThan(0)
    expect(checkStreamJson({ visuals: { loop: 100 } }).join()).toMatch(/multiple of 15/)
  })

  test('background "still" drops the motions', () => {
    const v = visualsFor({ visuals: { layers: [{ file: 'a.jpg', pan: { x: 1, period: 60 }, opacity: 0.5 }] } }, { background: 'still' })
    expect(v.layers).toEqual([{ file: 'a.jpg', opacity: 0.5 }])
  })
})

describe('migration from project.json', () => {
  test('the old block maps to visuals, render and a main stream; output is dropped', () => {
    const s = fromProjectStream({ output: 'out/x.mp4', background: 'assets/bg.jpg', bufferChunks: 3, workers: 2, fps: 30, videoBitrate: '2500k' }, { copiedBackground: 'bg.jpg' })
    expect(s).toEqual({
      visuals: { loop: 120, layers: [{ file: 'bg.jpg' }] },
      render: { bufferChunks: 3, workers: 2 },
      streams: { main: { kind: 'normal', mode: 'loop', fps: 30, videoBitrate: '2500k' } },
    })
    expect(checkStreamJson(s)).toEqual([])
  })

  test('migrateStream writes stream.json, copies the background and keeps project.json valid', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'autoamb-migrate-'))
    temps.push(dir)
    const bg = path.join(dir, 'old-background.jpg')
    cpSync(path.join(DEADSPACE, 'stream/deadspace-background.jpg'), bg)
    const project = JSON.parse(readFileSync(path.join(DEADSPACE, 'project.json'), 'utf8'))
    project.stream = { output: 'out/stream/stream.mp4', background: bg, bufferChunks: 4, workers: 2, fps: 30, videoBitrate: '2500k', audioBitrate: '192k' }
    writeFileSync(path.join(dir, 'project.json'), JSON.stringify(project))
    // Before: the loader reads the old block, with a warning.
    const before = readStreamConfig(dir)
    expect(before.source).toBe('project.json')
    expect(before.problems[0]).toMatchObject({ level: 'warning' })
    expect(before.config.visuals.layers[0].file).toBe(bg)

    migrateStream(dir, { log: () => {} })
    const after = readStreamConfig(dir)
    expect(after.source).toBe('stream.json')
    expect(after.problems).toEqual([])
    expect(after.config.visuals.layers).toEqual([{ file: 'old-background.jpg' }])
    expect(existsSync(path.join(dir, 'stream/old-background.jpg'))).toBe(true)
    const p = JSON.parse(readFileSync(path.join(dir, 'project.json'), 'utf8'))
    expect(p.stream).toBeUndefined()
    expect(p.director).toEqual(project.director)
    expect(errorsOf(after.config, { dir })).toEqual([])
    expect(() => migrateStream(dir, { log: () => {} })).toThrow(/exists already/)
  })
})

describe('checks, each with a fix', () => {
  const base = (visuals, streams = { main: {} }) => ({ visuals: { loop: 120, ...visuals }, streams })

  test('a period that does not divide the loop suggests the nearest that do', () => {
    const e = errorsOf(base({ layers: [{ file: 'a.jpg', pan: { x: 10, period: 45 } }] }))
    expect(e.map((x) => x.message)).toContain("period 45 doesn't divide the 120 s loop → 40 or 60")
    expect(nearestDivisors(45, 120)).toEqual([40, 60])
    expect(dividesLoop(40, 120, 30)).toBe(true)
    expect(dividesLoop(0.05, 120, 30)).toBe(false) // not a whole number of frames
  })

  test('every motion is checked, at every stream frame rate', () => {
    const layers = [{ file: 'a.jpg', zoom: { amount: 1.05, period: 50 }, breathe: { opacity: [0.2, 0.5], period: 7 }, drift: { x: 1, period: 120 } }]
    const e = errorsOf(base({ layers })).map((x) => x.where)
    expect(e).toEqual(expect.arrayContaining(['visuals.layers[0].zoom', 'visuals.layers[0].breathe']))
    expect(e).not.toContain('visuals.layers[0].drift')
    // 2.5 s is 75 frames at 30 fps but 37.5 at 15 fps
    const two = base({ layers: [{ file: 'a.jpg', zoom: { amount: 1.05, period: 2.5 } }] }, { main: { fps: 30 }, debug: { fps: 15 } })
    expect(errorsOf(two).map((x) => x.where)).toContain('visuals.layers[0].zoom')
  })

  test('a drift must wrap a whole number of frames', () => {
    const e = errorsOf(base({ layers: [{ file: 'a.jpg', drift: { x: 0.5, period: 120 } }] }))
    expect(e[0].message).toMatch(/whole number/)
  })

  test('fit "height" turns across only: no pan, zoom or drift.y', () => {
    expect(errorsOf(base({ layers: [{ file: 'a.jpg', fit: 'height', drift: { x: -1, period: 120 } }] }))).toEqual([])
    const e = errorsOf(base({ layers: [{ file: 'a.jpg', fit: 'height', pan: { x: 40, period: 120 }, drift: { y: 1, period: 120 } }] }))
    expect(e.map((x) => x.where)).toEqual(['visuals.layers[0].fit', 'visuals.layers[0].drift.y'])
  })

  test('a missing file, and a loop that is not a multiple of the logo', () => {
    const e = errorsOf({ visuals: { loop: 100, layers: [{ file: 'nope.png' }] }, streams: { main: {} } }, { dir: DEADSPACE })
    expect(e.map((x) => x.message).join('\n')).toMatch(/no file nope\.png/)
    expect(e.map((x) => x.message).join('\n')).toMatch(/100 s isn't a multiple of the logo's 15 s → 90 or 105/)
  })

  test('several lines take turns, 15 s each (brand.js): they must divide the loop', () => {
    const e = errorsOf(base({ bar: { text: { lines: ['a', 'b', 'c'] } } }))
    expect(e[0].message).toContain("3 lines take 45 s (15 s each), which doesn't divide the 120 s loop → visuals.loop 45 or 90")
    expect(errorsOf(base({ loop: 90, bar: { text: { lines: ['a', 'b', 'c'] } } }))).toEqual([])
    expect(errorsOf(base({ bar: { text: { lines: ['a', 'b', 'c', 'd'] } } }))).toEqual([])
  })

  test('the logo, its version and the text timing are shared: a project setting them is told', () => {
    const p = checkStreamConfig({ visuals: { loop: 120, layers: [], bar: { logo: { subtext: '(v9)' }, text: { mode: 'ticker', hold: 3, lines: ['a', 'b'] } } } })
    const w = p.filter((x) => x.level === 'warning').map((x) => x.where)
    expect(w).toEqual(expect.arrayContaining(['visuals.bar.text.mode', 'visuals.bar.text.hold', 'visuals.bar.logo']))
    const v = visualsFor({ visuals: { bar: { logo: { subtext: '(v9)' }, text: { mode: 'ticker', hold: 3, lines: ['a', 'b'] } } } })
    expect(v.bar.text).toMatchObject({ mode: 'rotate', fade: 2.5, hold: 7.5, gap: 2.5, lines: ['a', 'b'] })
    expect(v.bar.logo.subtext).toMatch(/^\(v\d+\.\d+\)$/)
    expect(visualsFor({ visuals: { bar: { text: { lines: ['one'] } } } }).bar.text).toEqual({ mode: 'static', lines: ['one'] })
  })

  test('text too long for the bar', () => {
    const long = 'x'.repeat(200)
    expect(errorsOf(base({ bar: { text: { lines: [long] } } }))[0].message).toMatch(/too long for the bar.*split it into two lines/)
    expect(errorsOf(base({ bar: { text: { lines: ['short', 'lines'] } } }))).toEqual([])
  })

  test('the ticker period divides the loop and is near the speed aimed for', () => {
    for (const speed of ['slow', 'medium', 'fast']) {
      const t = tickerPeriod('Dead Space · Generated live; it never repeats · AutoAmb', { loop: 120, size: [1920, 1080], speed })
      expect(120 % t.period).toBe(0)
      expect(t.needs).toBeNull()
      expect(Math.abs(Math.log(t.period / t.ideal))).toBeLessThan(Math.log(2))
    }
  })

  test('segment mode and the debug panel say they are not built yet', () => {
    const w = checkStreamConfig({ streams: { debug: { kind: 'debug', mode: 'segments' } } }).filter((p) => p.level === 'warning')
    expect(w.map((p) => p.message).join()).toMatch(/not built yet/)
  })

  test('a description line starting with - or * is flagged (YouTube makes it a bullet point)', () => {
    const desc = '– Fine (an en dash)\n\n- Currently in development -\nok\n  * starred'
    const w = checkStreamConfig({ streams: { main: { youtube: { title: 't', description: desc } } } }).filter((p) => p.where === 'streams.main.youtube.description')
    expect(w).toHaveLength(1)
    expect(w[0].level).toBe('warning')
    expect(w[0].message).toMatch(/lines 3, 5 \("- Currently in development -"\)/)
    expect(checkStreamConfig({ streams: { main: { youtube: { description: 'a - b\n• c' } } } }).filter((p) => /description/.test(p.where))).toEqual([])
  })

  test('the bar geometry matches visuals.js at 1080p', () => {
    const g = barGeometry([1920, 1080])
    expect(g).toMatchObject({ logo: 80, pad: 20, barHeight: 120, x: 28, y: 980 })
    expect(barLayout({ width: 1920, height: 1080 })).toMatchObject({ logo: g.logo, barHeight: g.barHeight, x: g.x, y: g.y })
    expect(g.text.x).toBeGreaterThan(g.x + g.logo * 6)
    expect(g.text.x + g.text.width).toBe(1920 - 28)
  })
})

describe('periodic motion', () => {
  test('phase and breathing repeat exactly every period, in frames', () => {
    const b = { opacity: [0.25, 0.6], period: 40 }
    expect(breatheAt(b, 0, 30)).toBe(0.25)
    expect(breatheAt(b, 600, 30)).toBeCloseTo(0.6, 12)
    expect(breatheAt(b, 1200, 30)).toBe(breatheAt(b, 0, 30))
    expect(phaseAt(3600, 120, 30)).toBe(0)
    // opacity levels in steps of 1/200, each on runs of frames that cover the period exactly once
    const levels = breatheLevels(b, 30)
    expect(levels.length).toBe(71)
    expect(levels[0].value).toBe(0.25)
    expect(levels.at(-1).value).toBeCloseTo(0.6, 12)
    const covered = levels.flatMap((l) => l.runs.flatMap(([s, e]) => Array.from({ length: e - s + 1 }, (_, i) => s + i))).sort((x, y) => x - y)
    expect(covered).toEqual(Array.from({ length: 1200 }, (_, i) => i))
    for (const l of levels) for (const [s, e] of l.runs) for (let n = s; n <= e; n++) expect(Math.abs(breatheAt(b, n, 30) - l.value)).toBeLessThanOrEqual(1 / 400 + 1e-9)
  })

  test('the start phase is T mod L, snapped back to a keyframe', () => {
    expect(startPhase(1_764_000_007, 120)).toEqual({ exact: 1_764_000_007 % 120, offset: Math.floor((1_764_000_007 % 120) / 2) * 2 })
    for (const T of [0, 1, 119.5, 1_764_000_000 + 77.3]) {
      const p = startPhase(T, 120)
      expect(p.exact - p.offset).toBeGreaterThanOrEqual(0)
      expect(p.exact - p.offset).toBeLessThan(2)
      expect(p.offset % 2).toBe(0)
    }
  })
})

describe('stubs and helpers', () => {
  test('secrets: paths in the per-user folder, never read; keys masked in log lines', () => {
    expect(secretsDir()).toBe(path.join(os.homedir(), '.autoamb'))
    const p = secretPaths()
    expect(path.dirname(p.keys)).toBe(secretsDir())
    expect(p.keys.startsWith(REPO)).toBe(false)
    expect(maskSecrets('rtmp://a.rtmp.youtube.com/live2/abcd-efgh-ijkl failed')).toBe('rtmp://a.rtmp.youtube.com/live2/<stream-key> failed')
    expect(maskSecrets('rtmps://b.rtmps.youtube.com:443/live2?backup=1/abcd-efgh-ijkl failed')).toBe('rtmps://b.rtmps.youtube.com:443/live2?backup=1/<stream-key> failed')
  })

  test('the debug panel stub returns an SVG of the right size', () => {
    const svg = debugPanelSvg({ t: 1_764_000_000, size: [853, 720], seed: 'autoamb' })
    expect(svg).toMatch(/^<svg[^>]*width="853"[^>]*height="720"/)
    expect(svg).toMatch(/not built yet/)
  })
})
