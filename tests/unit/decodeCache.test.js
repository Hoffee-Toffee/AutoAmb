import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readdirSync, utimesSync } from 'fs'
import os from 'os'
import path from 'path'
import { autoBytes, cacheKey, evict, limitOf, lookup } from '../../src/processor/decodeCache.js'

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

  it('sizes itself to the free memory when auto', () => {
    const GiB = 2 ** 30
    const MiB = 2 ** 20
    const box = { total: 11 * GiB }
    // 9 GiB free: 40% of the memory at most
    expect(autoBytes(0, { mem: { ...box, available: 9 * GiB } })).toBeCloseTo(0.4 * 11 * GiB)
    // more streams, 4 GiB free: free less the 1.65 GiB reserve
    expect(autoBytes(0, { mem: { ...box, available: 4 * GiB } })).toBeCloseTo(4 * GiB - 0.15 * 11 * GiB)
    // a cache in memory counts its own bytes as free
    expect(autoBytes(2 * GiB, { inMemory: true, mem: { ...box, available: 2 * GiB } })).toBeCloseTo(4 * GiB - 0.15 * 11 * GiB)
    // never below 64 MiB
    expect(autoBytes(0, { mem: { ...box, available: 0 } })).toBe(64 * MiB)
    expect(limitOf({ mb: 64 })).toBe(64 * MiB)
    expect(typeof limitOf({ mb: 'auto' })).toBe('function')
  })

  it('leaves room on its own filesystem (18-12: a full /dev/shm failed every stream write)', () => {
    const GiB = 2 ** 30
    // /dev/shm 5.9 GiB, the cache holds 5.4 of it, memory looks free: it shrinks to leave 15% free
    const disk = { size: 5.9 * GiB, free: 0.5 * GiB }
    const limit = autoBytes(5.4 * GiB, { inMemory: true, mem: { total: 11.6 * GiB, available: 5.2 * GiB }, disk })
    expect(limit).toBeLessThanOrEqual(5.4 * GiB + 0.5 * GiB - 0.15 * 5.9 * GiB)
    expect(limit).toBeLessThanOrEqual(0.4 * 11.6 * GiB)
    // a filesystem with room still lets it grow to the memory rule
    expect(autoBytes(0, { mem: { total: 11.6 * GiB, available: 10 * GiB }, disk: { size: 5.9 * GiB, free: 5.9 * GiB } })).toBeCloseTo(0.4 * 11.6 * GiB)
    expect(5.9 * GiB - limit).toBeGreaterThanOrEqual(0.15 * 5.9 * GiB - 1)
  })

  it('evicts to a limit that depends on what it holds', async () => {
    for (const k of ['a', 'b', 'c']) writeFileSync(path.join(dir, `${k}.f32`), Buffer.alloc(1000))
    let seen
    await evict(dir, (held) => ((seen = held), 1500))
    expect(seen).toBe(3000)
    expect(readdirSync(dir)).toHaveLength(1)
  })
})
