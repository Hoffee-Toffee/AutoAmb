/**
 * Fixes from Studio audit round 1 (audits/2026-12-04-combined.md): exact key
 * editing helpers (1.1, 1.2, 1.7, 1.8) and unsaved drafts surviving a reload (2.1).
 */
import { describe, test, expect, beforeEach } from 'vitest'
import { movePoint, removePoint, clearOn, snapAt, spacingAxis, setKey } from '../../studio/src/model/points.ts'
import { useDraft, keepOf } from '../../studio/src/state/draft.ts'

const pts = [
  { at: 0, volume: 0.25, on: ['soft'] },
  { at: 1, volume: 0.4, sets: { soft: { spacing: 7 } } },
]

describe('key helpers', () => {
  test('a whole key moves with all its values, but not onto another key', () => {
    expect(movePoint(pts, 1, 1.5)).toEqual([pts[0], { ...pts[1], at: 1.5 }])
    expect(movePoint(pts, 1, 0)).toBeNull()
    expect(movePoint(pts, 1, 1)).toBe(pts)
  })
  test('remove a key; remove only its on/off list', () => {
    expect(removePoint(pts, 0)).toEqual([pts[1]])
    expect(clearOn(pts, 0)[0]).toEqual({ at: 0, volume: 0.25 })
    // A point left with nothing is dropped.
    expect(clearOn([{ at: 0.5, on: ['a'] }], 0.5)).toEqual([])
  })
  test('clicks near 0, 1, 2 or a key snap to it', () => {
    expect(snapAt(0.01, pts)).toBe(0)
    expect(snapAt(0.98, pts)).toBe(1)
    expect(snapAt(0.5, pts)).toBe(0.5)
    expect(snapAt(1.52, [{ at: 1.5 }])).toBe(1.5)
  })
  test('the spacing axis: whole decades with headroom, ticks at 1-2-5', () => {
    const a = spacingAxis([20])
    // One key isn't pinned to the top any more.
    expect(a.max).toBeGreaterThan(20)
    expect(a.min).toBeLessThan(20)
    expect(spacingAxis([4, 20])).toMatchObject({ min: 1, max: 100 })
    expect(spacingAxis([4, 20]).ticks).toEqual([1, 2, 5, 10, 20, 50, 100])
    expect(spacingAxis([]).max / spacingAxis([]).min).toBeGreaterThanOrEqual(10)
  })
  test('setKey with undefined clears one value only', () => {
    expect(setKey(pts, 1, { set: 'soft', field: 'spacing' }, undefined)).toEqual([pts[0], { at: 1, volume: 0.4 }])
  })
})

describe('unsaved drafts survive a reload', () => {
  const disk = { 'layers/a.json': { folder: 'sfx', volume: 1 }, 'layers/b.json': { folder: 'sfx' } }
  beforeEach(() => useDraft.getState().load(disk))
  const editA = () => useDraft.getState().edit('a: volume', (d) => { d['layers/a.json'].volume = 0.5 })

  test('nothing to keep without changes', () => {
    expect(keepOf(useDraft.getState())).toBeNull()
  })
  test('the drafted file and its history come back on the same disk', () => {
    editA()
    useDraft.getState().edit('new c', (d) => { d['layers/c.json'] = { folder: 'npc' } })
    const kept = JSON.parse(JSON.stringify(keepOf(useDraft.getState())))
    expect(Object.keys(kept.draft).sort()).toEqual(['layers/a.json', 'layers/c.json'])
    useDraft.getState().load(disk)
    useDraft.getState().restore(kept)
    const s = useDraft.getState()
    expect(s.draft['layers/a.json'].volume).toBe(0.5)
    expect(s.draft['layers/c.json']).toEqual({ folder: 'npc' })
    expect(s.dirty()).toEqual(['layers/a.json', 'layers/c.json'])
    expect(s.outside).toEqual([])
    s.undo()
    expect(useDraft.getState().draft['layers/c.json']).toBeUndefined()
    useDraft.getState().undo()
    expect(useDraft.getState().draft['layers/a.json'].volume).toBe(1)
  })
  test('a file changed on disk since comes back flagged (reload / keep mine)', () => {
    editA()
    const kept = keepOf(useDraft.getState())
    useDraft.getState().load({ ...disk, 'layers/a.json': { folder: 'sfx', volume: 2 } })
    useDraft.getState().restore(kept)
    const s = useDraft.getState()
    expect(s.draft['layers/a.json'].volume).toBe(0.5)
    expect(s.outside).toEqual(['layers/a.json'])
    s.reload('layers/a.json')
    expect(useDraft.getState().draft['layers/a.json'].volume).toBe(2)
  })
})
