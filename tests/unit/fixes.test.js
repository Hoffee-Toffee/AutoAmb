import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { checkFixes, filterChain, fixedPath, sourceFor } from '../../src/utils/fixes.js'

describe('fixes', () => {
  it('checks a list of fixes', () => {
    expect(checkFixes([{ type: 'declick', start: 1, end: 2 }, { type: 'denoise' }, { type: 'gain', start: 0, end: 1, db: -6 }])).toEqual([])
    expect(checkFixes('x')).toEqual(['fixes must be a list'])
    expect(checkFixes([{ type: 'nope' }])[0]).toMatch(/type must be/)
    expect(checkFixes([{ type: 'declick', start: 2, end: 1 }])[0]).toMatch(/end after start/)
    expect(checkFixes([{ type: 'gain', db: -6 }])[0]).toMatch(/needs a range/)
    expect(checkFixes([{ type: 'denoise', amount: 99 }])[0]).toMatch(/1–40/)
  })

  it('makes one FFmpeg chain, ranged fixes only within their range', () => {
    expect(filterChain([])).toBe(null)
    // clicks, noise and odd sounds are fixed on the decoded audio (cleanup.js, repair.js), not in the chain
    expect(filterChain([{ type: 'declick', start: 1.25, end: 2 }, { type: 'denoise' }])).toBe(null)
    const c = filterChain([{ type: 'declip', start: 1.25, end: 2 }])
    expect(c).toBe("adeclip=w=55:o=75:enable='between(t,1.25,2)'")
    const g = filterChain([{ type: 'gain', start: 1, end: 2, db: -20 }])
    expect(g).toMatch(/^volume=volume='if\(between\(t,1,2\),0\.1,/)
    expect(g).toMatch(/:eval=frame$/)
  })

  it('plays the fixed copy only when the file has fixes and the copy is built', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fixes-'))
    const abs = path.join(dir, 'a.ogg')
    writeFileSync(abs, 'audio')
    const list = [{ type: 'declick' }]
    const config = { cacheDir: path.join(dir, 'cache'), fixes: { 'a.ogg': list } }
    expect(sourceFor(abs, 'a.ogg', config)).toBe(abs) // not built yet
    const copy = fixedPath(config.cacheDir, abs, list)
    expect(path.dirname(copy)).toBe(path.join(dir, 'cache', 'fixed'))
    mkdirSync(path.dirname(copy), { recursive: true })
    writeFileSync(copy, 'fixed')
    expect(sourceFor(abs, 'a.ogg', config)).toBe(copy)
    expect(sourceFor(abs, 'b.ogg', config)).toBe(abs) // no fixes
    // another list of fixes is another copy
    expect(fixedPath(config.cacheDir, abs, [{ type: 'declip' }])).not.toBe(copy)
  })
})
