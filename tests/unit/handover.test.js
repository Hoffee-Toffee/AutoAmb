/**
 * Handover between two stream processes (src/stream/handover.js): finding the running one, the
 * old process's stop time, and the new one's wait for the old one to let go.
 */
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { liveRun, otherIngest, writeHandover, readHandover, handoverAt, waitForRelease } from '../../src/stream/handover.js'

let dir
const now = 1_800_000_000
const status = (s) => writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ handover: true, pid: 111, state: 'live', updated: now - 3, ...s }))
const isAlive = (pid) => pid === 111

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'handover-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('liveRun: who streams from this run folder now', () => {
  test('a live, recent, running process that can hand over', () => {
    status({})
    expect(liveRun(dir, { now, self: 222, isAlive })).toEqual({ pid: 111, handover: true, ingest: 'primary' })
  })
  test('an older version (no handover flag) is found, marked as unable', () => {
    status({ handover: undefined })
    expect(liveRun(dir, { now, self: 222, isAlive })).toEqual({ pid: 111, handover: false, ingest: 'primary' })
  })
  test('which ingest it sends to: primary unless it says backup; a takeover alternating takes the other', () => {
    status({ ingest: 'backup' })
    expect(liveRun(dir, { now, self: 222, isAlive }).ingest).toBe('backup')
    status({ ingest: 'something' })
    expect(liveRun(dir, { now, self: 222, isAlive }).ingest).toBe('primary')
    expect(otherIngest('primary')).toBe('backup')
    expect(otherIngest('backup')).toBe('primary')
  })
  test('none: no status, stopped, stale, dead, or this process itself', () => {
    expect(liveRun(dir, { now, self: 222, isAlive })).toBeNull()
    status({ state: 'stopped' })
    expect(liveRun(dir, { now, self: 222, isAlive })).toBeNull()
    status({ updated: now - 60 })
    expect(liveRun(dir, { now, self: 222, isAlive })).toBeNull()
    status({ pid: 333 })
    expect(liveRun(dir, { now, self: 222, isAlive })).toBeNull()
    status({})
    expect(liveRun(dir, { now, self: 111, isAlive })).toBeNull()
  })
  test('a half-written status counts as none', () => {
    writeFileSync(path.join(dir, 'status.json'), '{"pid": 1')
    expect(liveRun(dir, { now, self: 222, isAlive })).toBeNull()
  })
})

describe('the old process stops only once the new one is ready', () => {
  test('preparing, abandoned and someone else\'s handover leave it streaming', () => {
    expect(handoverAt(dir, 111)).toBeNull()
    writeHandover(dir, { from: 111, to: 222, at: now + 60, state: 'preparing' })
    expect(handoverAt(dir, 111)).toBeNull()
    writeHandover(dir, { from: 111, to: 222, at: now + 60, state: 'abandoned' })
    expect(handoverAt(dir, 111)).toBeNull()
    writeHandover(dir, { from: 999, to: 222, at: now + 60, state: 'ready' })
    expect(handoverAt(dir, 111)).toBeNull()
  })
  test('ready: the handover time', () => {
    writeHandover(dir, { from: 111, to: 222, at: now + 60, state: 'ready' })
    expect(handoverAt(dir, 111)).toBe(now + 60)
    expect(readHandover(dir).to).toBe(222)
  })
})

describe('the new process waits for the old one to let go', () => {
  test('"released" is enough, even while the old process lives on', async () => {
    writeHandover(dir, { from: 111, to: 222, at: now, state: 'ready' })
    setTimeout(() => writeHandover(dir, { from: 111, to: 222, at: now, state: 'released' }), 100)
    const began = Date.now()
    expect(await waitForRelease(111, 5, { runDir: dir, isAlive: () => true })).toBe(true)
    expect(Date.now() - began).toBeLessThan(1000)
  })
  test('an exited process is let go; one that never lets go times out', async () => {
    expect(await waitForRelease(111, 5, { runDir: dir, isAlive: () => false })).toBe(true)
    expect(await waitForRelease(111, 0.2, { runDir: dir, isAlive: () => true })).toBe(false)
  })
})
