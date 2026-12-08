/**
 * Projects: config as JSON files (project.json, tags.json, layers/*.json),
 * checked against the schemas and compiled to the engine's shape.
 */
import { describe, test, expect, afterEach } from 'vitest'
import { promises as fs, readFileSync, readdirSync, mkdtempSync, cpSync, rmSync, mkdirSync } from 'fs'
import os from 'os'
import path from 'path'
import { readProject, loadProject, resolveLibrary, REPO } from '../../src/project/load.js'
import { compileLayer, decompileLayer } from '../../src/project/compile.js'
import { diffLayers } from '../../src/project/compare.js'
import { formatJson } from '../../src/project/format.js'

const DS = path.join(REPO, 'projects/deadspace')
const temps = []
const tempProject = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'autoamb-project-'))
  temps.push(dir)
  cpSync(path.join(DS, 'project.json'), path.join(dir, 'project.json'))
  cpSync(path.join(DS, 'tags.json'), path.join(dir, 'tags.json'))
  mkdirSync(path.join(dir, 'layers'))
  return dir
}
afterEach(() => {
  while (temps.length) rmSync(temps.pop(), { recursive: true, force: true })
})
const writeLayer = (dir, name, json) => fs.writeFile(path.join(dir, 'layers', `${name}.json`), JSON.stringify(json))
const minimal = { status: 'published', tags: ['metal'], sets: { main: { files: ['sfx/a_1.ogg', 'sfx/a_2.ogg'] } }, intensity: [{ at: 0, volume: 1, spacing: 5 }] }

describe('the Dead Space project', () => {
  test('every file passes the schema and cross-checks', () => {
    expect(readProject(DS).problems).toEqual([])
  })

  test('loads into an engine config with every layer', () => {
    const cfg = loadProject(DS)
    // Published layers play; unpublished ones are left out of the engine config (but listed).
    expect(Object.keys(cfg.layers).length + cfg.unpublishedLayers.length).toBe(readdirSync(path.join(DS, 'layers')).length)
    for (const n of cfg.unpublishedLayers) expect(cfg.layers[n]).toBeUndefined()
    expect(cfg.config.cacheDir).toBe(path.join(DS, 'cache'))
    expect(cfg.director.tagLimits.music).toBe(1)
  })

  test('every layer survives compile → decompile → compile unchanged', () => {
    for (const [name, json] of Object.entries(readProject(DS).layers)) {
      const engine = compileLayer(json)
      expect(diffLayers(compileLayer(decompileLayer(engine)), engine), name).toEqual([])
    }
  })

  test('holds no machine paths, so the folder can be zipped and moved', () => {
    const strings = []
    const walk = (v) => (typeof v === 'string' ? strings.push(v) : v && typeof v === 'object' && Object.values(v).forEach(walk))
    const { project, tags, layers } = readProject(DS)
    walk([project, tags, layers])
    expect(strings.filter((s) => /^[A-Za-z]:[\\/]|^\/(Users|home)\//.test(s))).toEqual([])
  })

  test('files are written in the canonical format', () => {
    for (const f of ['project.json', 'tags.json', ...readdirSync(path.join(DS, 'layers')).map((f) => `layers/${f}`)]) {
      const text = readFileSync(path.join(DS, f), 'utf8').replace(/\r\n/g, '\n')
      expect(formatJson(JSON.parse(text)), f).toBe(text)
    }
  })
})

describe('checks', () => {
  test('a valid minimal layer loads', async () => {
    const dir = tempProject()
    await writeLayer(dir, 'clank', minimal)
    expect(readProject(dir).problems).toEqual([])
    const layer = loadProject(dir).layers.clank
    expect(layer).toMatchObject({ category: '', fileList: true, sets: { main: ['sfx/a_1.ogg', 'sfx/a_2.ogg'] }, intensity: { 0: { volume: 1, frequency: 0.2 } } })
  })

  test('schema errors name the file and field', async () => {
    const dir = tempProject()
    await writeLayer(dir, 'bad', { ...minimal, colour: 'red', play: 'sideways', spacing: -1 })
    const msgs = readProject(dir).problems.map((p) => `${p.file} ${p.message}`)
    expect(msgs.some((m) => m.includes('layers/bad.json') && m.includes("'colour'"))).toBe(true)
    expect(msgs.some((m) => m.includes('/play'))).toBe(true)
    expect(msgs.some((m) => m.includes('/spacing'))).toBe(true)
    expect(() => loadProject(dir)).toThrow(/layers\/bad\.json/)
  })

  test('a layer without sets is rejected; the old folder + pattern fields are refused', async () => {
    const dir = tempProject()
    await writeLayer(dir, 'nosets', { tags: [], intensity: minimal.intensity })
    await writeLayer(dir, 'old', { ...minimal, folder: 'sfx' })
    await writeLayer(dir, 'oldstem', { preset: 'stems', folder: 'mus', tags: ['music'], stemFiles: 'x 0{n}\\.mp3' })
    const stems = Object.fromEntries([1, 2, 3, 4].map((n) => [String(n - 1), { files: [`mus/x 0${n}.mp3`] }]))
    await writeLayer(dir, 'stem', { preset: 'stems', tags: ['music'], sets: stems })
    const files = readProject(dir).problems.map((p) => p.file)
    expect(files).toContain('layers/nosets.json')
    expect(files).toContain('layers/old.json')
    expect(files).toContain('layers/oldstem.json')
    expect(files).not.toContain('layers/stem.json')
  })

  test('references to unknown sets and tags are caught', async () => {
    const dir = tempProject()
    await writeLayer(dir, 'refs', { ...minimal, tags: ['nope'], intensity: [{ at: 0, on: ['main', 'ghost'] }] })
    const msgs = readProject(dir).problems.map((p) => p.message)
    expect(msgs).toContain("intensity 0 on: no set 'ghost'")
    expect(msgs).toContain("tag 'nope' is not in tags.json")
  })
})

describe('presets', () => {
  test('heartbeat: BPM becomes the two beat gaps (40:60 by default)', () => {
    const l = compileLayer({
      preset: 'heartbeat',
      folder: 'isc',
      sets: { systolic: { files: ['b'] }, diastolic: { files: ['a'] } },
      intensity: [{ at: 0, bpm: 60, volume: 1 }],
    })
    expect(l.cycleMode).toBe('sets')
    expect(1 / l.intensity[0].diastolic_frequency).toBeCloseTo(0.4, 9)
    expect(1 / l.intensity[0].systolic_frequency).toBeCloseTo(0.6, 9)
  })

  test('bed: each tier peaks at its point and is silent at the others', () => {
    const l = compileLayer({
      preset: 'bed',
      folder: 'amb',
      sets: { far: { files: ['f'] }, near: { files: ['n'] } },
      tiers: [{ at: 0, set: 'far', volume: 0.3 }, { at: 1.5, set: 'near', volume: 0.2 }],
    })
    expect(l.intensity).toEqual({ 0: { far_volume: 0.3, near_volume: 0 }, 1.5: { far_volume: 0, near_volume: 0.2 } })
    expect(l).toMatchObject({ holdFile: true, transition: 'slow', frequency: 0 })
    expect(l.cycleMode).toBeUndefined() // together: every tier loops on its own clock (R2)
  })

  test('stems: four sets from one pattern; layer fields override the preset', () => {
    const l = compileLayer({ preset: 'stems', folder: 'mus', stemFiles: 'Piece 0{n}\\.mp3', crossfade: 1 })
    expect(l.sets).toEqual({ 0: 'Piece 01\\.mp3', 1: 'Piece 02\\.mp3', 2: 'Piece 03\\.mp3', 3: 'Piece 04\\.mp3' })
    expect(l.crossfade).toBe(1)
    expect(l.cycleMode).toBe('stems')
  })
})

describe('library', () => {
  test("a project's own audio/ folder wins (self-contained projects)", () => {
    const dir = tempProject()
    mkdirSync(path.join(dir, 'audio'))
    expect(resolveLibrary(dir, 'Anything')).toBe(path.join(dir, 'audio'))
  })

  test('else AUTOAMB_LIBRARY', () => {
    const dir = tempProject()
    process.env.AUTOAMB_LIBRARY = '/libs/here'
    try {
      expect(resolveLibrary(dir, 'Anything')).toBe('/libs/here')
    } finally {
      delete process.env.AUTOAMB_LIBRARY
    }
  })
})

describe('format', () => {
  test('round-trips any JSON and keeps short objects on one line', () => {
    const value = { a: [1, 2], points: Array.from({ length: 6 }, (_, i) => ({ at: i / 3, volume: 0.5, on: ['x', 'y'] })), s: 'q"uote' }
    const text = formatJson(value)
    expect(JSON.parse(text)).toEqual(value)
    expect(text).toContain('{ "at": 0, "volume": 0.5, "on": ["x", "y"] }')
  })
})

describe('the old folder + pattern form (still compiled, for old packs and the migration)', () => {
  const matches = (layer, name) => [].concat(layer.sets.main).some((p) => new RegExp(`^${p}$`).test(name))

  test('include adds exact names (special characters too); exclude removes them even when a pattern matches', () => {
    const l = compileLayer({ ...minimal, folder: 'sfx', sets: { main: { files: ['a_\\d+\\.ogg'], include: ['b (2).exa.ogg'], exclude: ['a_3.ogg'] } } })
    expect(matches(l, 'a_1.ogg')).toBe(true)
    expect(matches(l, 'a_3.ogg')).toBe(false)
    expect(matches(l, 'a_33.ogg')).toBe(true)
    expect(matches(l, 'b (2).exa.ogg')).toBe(true)
    expect(matches(l, 'b (2)xexa.ogg')).toBe(false)
  })

  test('a set is a list of library paths from any folders, in the listed order', async () => {
    const dir = tempProject()
    await writeLayer(dir, 'list', { ...minimal, sets: { main: { files: ['nec/z.ogg', 'To Sort/a b.ogg', 'amb/m.ogg'] } } })
    await writeLayer(dir, 'old', { ...minimal, sets: { main: { include: ['x.ogg'] } } })
    await writeLayer(dir, 'rooted', { ...minimal, sets: { main: { files: ['/nec/z.ogg'] } } })
    const files = readProject(dir).problems.map((p) => p.file)
    expect(files).not.toContain('layers/list.json')
    expect(files).toContain('layers/old.json') // include / exclude are gone
    expect(files).toContain('layers/rooted.json') // paths are relative to the library root
  })
})

describe('layer status', () => {
  test('an unpublished layer (the default) is left out of the engine config; a published layer plays', async () => {
    const dir = tempProject()
    await writeLayer(dir, 'pub', minimal)
    const { status, ...draft } = minimal
    await writeLayer(dir, 'wip', draft)
    await writeLayer(dir, 'wip2', { ...minimal, status: 'unpublished' })
    const cfg = loadProject(dir)
    expect(Object.keys(cfg.layers)).toEqual(['pub'])
    expect(cfg.unpublishedLayers.sort()).toEqual(['wip', 'wip2'])
    expect(cfg.unpublished).toBeUndefined()
  })
})
