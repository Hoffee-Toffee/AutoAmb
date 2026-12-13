import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'fs'
import os from 'os'
import path from 'path'
import { renderSlots } from '../../src/stream/renderSlots.js'

describe('renderSlots', () => {
  let dir
  beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'slots-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('lets at most `slots` renders hold a slot at once, across instances', async () => {
    const a = renderSlots({ dir, slots: 2, poll: 5 })
    const b = renderSlots({ dir, slots: 2, poll: 5 })
    const r1 = await a.acquire()
    const r2 = await b.acquire()
    let third = false
    const p = a.acquire().then((r) => { third = true; return r })
    await new Promise((r) => setTimeout(r, 30))
    expect(third).toBe(false)
    r1()
    const r3 = await p
    expect(third).toBe(true)
    r2(); r3()
    expect(readdirSync(dir)).toEqual([])
  })

  it('frees a slot whose owner has died', async () => {
    writeFileSync(path.join(dir, 'slot-0'), '999999')
    const s = renderSlots({ dir, slots: 1, poll: 5, isAlive: () => false })
    const release = await s.acquire()
    release()
    expect(readdirSync(dir)).toEqual([])
  })

  it('keeps a slot whose owner is alive', async () => {
    writeFileSync(path.join(dir, 'slot-0'), '1234')
    const s = renderSlots({ dir, slots: 1, poll: 5, isAlive: () => true })
    let got = false
    s.acquire().then(() => { got = true })
    await new Promise((r) => setTimeout(r, 30))
    expect(got).toBe(false)
    rmSync(path.join(dir, 'slot-0'))
    await new Promise((r) => setTimeout(r, 30))
    expect(got).toBe(true)
  })

  it('release is idempotent and never frees another holder', async () => {
    const s = renderSlots({ dir, slots: 1, poll: 5 })
    const r1 = await s.acquire()
    r1()
    const r2 = await s.acquire()
    r1()
    expect(readdirSync(dir)).toEqual(['slot-0'])
    r2()
  })
})
