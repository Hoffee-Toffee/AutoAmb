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
