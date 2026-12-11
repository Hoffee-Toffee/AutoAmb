import { describe, expect, test } from 'vitest'
import { parseStatus } from '../../src/studio/box.js'

const SAMPLE = [
  'commit=0a4567a9e3aed37fedc5bbd6627c7e08ecb11772|0a4567a|2026-12-11T19:33:31+13:00|HOSTING-SPEC: list | spacing',
  'branch=main',
  'library=/home/ubuntu/autoamb-library/releases/ee4a73855f34',
  'bad=',
  'deploy=inactive|success|1796985006',
  'next=1796985600',
  'unit=autoamb-stream@debug.service|active|running',
  'unit=autoamb-stream@main:b.service|inactive|dead',
  'status=out/stream/deadspace/debug/status.json|{  "state": "live",  "updated": 1796984880.5,  "underruns": 0}',
  'status=out/stream/deadspace/main/status.json|{ "state": "li',
  'now=1796985062',
].join('\n')

describe('the box status', () => {
  test('reads the commit, library release, deploy, units (with slots) and stream statuses', () => {
    const r = parseStatus(SAMPLE)
    expect(r.commit).toMatchObject({ short: '0a4567a', subject: 'HOSTING-SPEC: list | spacing' })
    expect(r.branch).toBe('main')
    expect(r.library).toBe('ee4a73855f34')
    expect(r.bad).toBeNull()
    expect(r.deploy).toEqual({ state: 'inactive', result: 'success', exited: 1796985006 })
    expect(r.nextDeploy).toBe(1796985600)
    expect(r.units).toEqual([
      { unit: 'autoamb-stream@debug.service', stream: 'debug', slot: 'a', active: 'active', sub: 'running' },
      { unit: 'autoamb-stream@main:b.service', stream: 'main', slot: 'b', active: 'inactive', sub: 'dead' },
    ])
    expect(r.streams.debug).toMatchObject({ state: 'live', underruns: 0 })
    expect(r.streams.main).toBeUndefined() // half-written: skipped
    expect(r.now).toBe(1796985062)
  })
  test('no checkout on the box', () => expect(parseStatus('norepo=1').error).toMatch(/no ~\/AutoAmb/))
})
