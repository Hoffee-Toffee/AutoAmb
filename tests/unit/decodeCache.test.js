import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readdirSync, utimesSync } from 'fs'
import os from 'os'
import path from 'path'
import { cacheKey, evict, lookup } from '../../src/processor/decodeCache.js'

describe('decodeCache', () => {
  let dir
  beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'decoded-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('keys on the file as it is and on the chain', () => {
    const f = path.join(dir, 'a.ogg')
    writeFileSync(f, 'x')
    const k = cacheKey(f, 'chain')
    expect(cacheKey(f, 'chain')).toBe(k)
    expect(cacheKey(f, 'other')).not.toBe(k)
    writeFileSync(f, 'xy')
    expect(cacheKey(f, 'chain')).not.toBe(k)
  })

  it('looks up only whole entries', () => {
    writeFileSync(path.join(dir, 'k1.f32.123.tmp'), 'partial')
    expect(lookup(dir, 'k1')).toBe(null)
    writeFileSync(path.join(dir, 'k1.f32'), 'whole')
    expect(lookup(dir, 'k1')).toBe(path.join(dir, 'k1.f32'))
  })

  it('drops the least recently used entries to fit', async () => {
    const t = Date.now() / 1000
    for (const [k, age] of [['old', 300], ['mid', 200], ['new', 100]]) {
      const f = path.join(dir, `${k}.f32`)
      writeFileSync(f, Buffer.alloc(1000))
      utimesSync(f, t - age, t - age)
    }
    await evict(dir, 2000)
    expect(readdirSync(dir).sort()).toEqual(['mid.f32', 'new.f32'])
    await evict(dir, 0)
    expect(readdirSync(dir)).toEqual([])
  })
})
