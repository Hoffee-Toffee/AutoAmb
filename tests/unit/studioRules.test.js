/**
 * The Studio's design rules that code can check (the redesign plan's R-rules).
 * R4: one listen path. A file is heard through the player's playFile (as it plays, or as it is with Original on);
 * only the player builds a file's address, and nothing plays the old seam route.
 */
import { describe, test, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import path from 'path'
import { REPO } from '../../src/project/load.js'

const SRC = path.join(REPO, 'studio/src')
function sources(dir = SRC) {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n)
    return statSync(p).isDirectory() ? sources(p) : /\.(ts|tsx)$/.test(n) ? [p] : []
  })
}
const rel = (p) => path.relative(SRC, p).split(path.sep).join('/')

describe('R4: one listen path', () => {
  test("only the player builds a file's address", () => {
    const bad = sources()
      .filter((p) => rel(p) !== 'transport/preview.ts')
      .filter((p) => /[`'"]\/audio\/|\baudioUrl\(|\/api\/seam\b/.test(readFileSync(p, 'utf8')))
      .map(rel)
    expect(bad).toEqual([])
  })

  test('one Original switch, on the player', () => {
    const users = sources().filter((p) => /<OriginalSwitch\b/.test(readFileSync(p, 'utf8'))).map(rel)
    expect(users).toEqual(['transport/PreviewControls.tsx'])
    expect(sources().some((p) => /RawSwitch/.test(readFileSync(p, 'utf8')))).toBe(false)
  })
})

// R8: UI text names no spec sections, stages or codes (comments may).
describe('R8: copy has no spec names or codes', () => {
  const SPEC = /\bstage \d|[A-Z]+-SPEC|SPEC\.md|§|\baudit \d\.\d/i
  const CODE = /\((?:E|R)\d+\)/ // E3, R4: spec item codes (case matters: not `catch (e2)`)
  const strip = (src) => src.replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
  test('no UI string mentions a spec', () => {
    const bad = sources().flatMap((p) => strip(readFileSync(p, 'utf8')).split('\n').map((l, i) => [rel(p), i + 1, l]).filter(([, , l]) => SPEC.test(l) || CODE.test(l)))
    expect(bad.map(([p, i, l]) => `${p}:${i} ${l.trim()}`)).toEqual([])
  })
})

// R3: every value can say where it comes from. The inspector's fields have a label, a place and one line of help;
// a file's values in a set each come with their source.
describe('R3: every value shows its source', () => {
  test("the inspector's fields each have a label, a section or level, and one line of help", async () => {
    const schema = JSON.parse(readFileSync(path.join(REPO, 'src/project/schema/layer.schema.json'), 'utf8'))
    const { ELSEWHERE, SECTIONS } = await import('../../studio/src/model/inspector.ts')
    const bad = []
    for (const [k, p] of Object.entries(schema.properties)) {
      if (ELSEWHERE.has(k)) continue
      if (!p['x-label']) bad.push(`${k}: no label`)
      if (!p['x-module'] && !['core', 'more', 'expert'].includes(p['x-level'])) bad.push(`${k}: no level`)
      if (p['x-level'] === 'core' && !SECTIONS.includes(p['x-section'])) bad.push(`${k}: no section`)
      const def = p.$ref ? schema.definitions[p.$ref.split('/').pop()] : null
      if (!p.description && !p['x-help'] && !def?.description) bad.push(`${k}: no help`)
    }
    expect(bad).toEqual([])
  })

  test("a file's values in a set each say where they come from", async () => {
    const { OWN_KEYS, resolveFile, SOURCE_LABEL } = await import('../../src/utils/fileOptions.js')
    const layer = { fadeIn: 2, crossfade: 'auto', sets: { a: { fadeOut: 1, fileSettings: { 'x.wav': { volume: 0.5 } } } } }
    const r = resolveFile(layer, 'a', 'x.wav', { trimStart: 3 })
    for (const k of OWN_KEYS) expect(SOURCE_LABEL[r[k].from], k).toBeTruthy()
    expect([r.volume.from, r.trimStart.from, r.fadeIn.from, r.fadeOut.from]).toEqual(['this set', 'file', 'layer', 'set'])
  })
})
