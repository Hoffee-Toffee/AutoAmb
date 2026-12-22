import { describe, expect, test } from 'vitest'
import { boxWords, parseStatus } from '../../src/studio/box.js'

const SAMPLE = [
  'commit=0a4567a9e3aed37fedc5bbd6627c7e08ecb11772|0a4567a|2026-12-11T19:33:31+13:00|HOSTING-SPEC: list | spacing',
  'branch=main',
  'library=/home/ubuntu/autoamb-library/releases/ee4a73855f34',
  'bad=',
  'projects=1',
  'default=deadspace',
  'deploy=inactive|success|1796985006',
  'next=1796985600',
  'unit=autoamb-stream@debug.service|active|running|enabled|388911104|5135327887000|1797114009',
  'unit=autoamb-stream@main:b.service|inactive|dead|disabled|||',
  'unit=autoamb-stream@nz-example.main.service|active|running|enabled|300000000|1000000000|1797180000',
  'enabled=autoamb-stream@debug.service enabled -',
  'enabled=autoamb-stream@nz-example.main.service enabled -',
  'status=out/stream/deadspace/debug/status.json|{  "state": "live",  "updated": 1796984880.5,  "underruns": 0}',
  'status=out/stream/deadspace/main/status.json|{ "state": "li',
  'status=out/stream/nz-example/main/status.json|{ "state": "live" }',
  'content=nz-example|20261213-180822-42d30b88',
  'cores=2',
  'load=0.06 0.08 0.09',
  'mem=12211396|11291068',
  'disk=49691512|38752564',
  'egress={"month":"2026-12","sent":19488654449,"rate":87965.6}',
  'now=1796985062',
].join('\n')

describe('the box status', () => {
  test('reads the commit, deploys, units (with projects and slots), statuses, content and health', () => {
    const r = parseStatus(SAMPLE)
    expect(r.commit).toMatchObject({ short: '0a4567a', subject: 'HOSTING-SPEC: list | spacing' })
    expect(r.branch).toBe('main')
    expect(r.library).toBe('ee4a73855f34')
    expect(r.bad).toBeNull()
    expect(r.projects).toBe(true)
    expect(r.defaultProject).toBe('deadspace')
    expect(r.deploy).toEqual({ state: 'inactive', result: 'success', exited: 1796985006 })
    expect(r.nextDeploy).toBe(1796985600)
    expect(r.units.map((u) => [u.project, u.stream, u.slot, u.active, u.enabled])).toEqual([
      ['deadspace', 'debug', 'a', 'active', true],
      ['deadspace', 'main', 'b', 'inactive', false],
      ['nz-example', 'main', 'a', 'active', true],
    ])
    expect(r.units[0]).toMatchObject({ memory: 388911104, cpuNs: 5135327887000, since: 1797114009 })
    expect(r.streams['deadspace/debug']).toMatchObject({ state: 'live', underruns: 0 })
    expect(r.streams['deadspace/main']).toBeUndefined() // half-written: skipped
    expect(r.content).toEqual({ 'nz-example': '20261213-180822-42d30b88' })
    expect(r.health).toMatchObject({ cores: 2, load: [0.06, 0.08, 0.09], memoryTotal: 12211396 * 1024, diskFree: 38752564 * 1024, egress: { month: '2026-12', sent: 19488654449 } })
    expect(r.list.map((e) => [e.id, e.running?.slot ?? null, e.enabled, e.release])).toEqual([
      ['deadspace/debug', 'a', true, null],
      ['deadspace/main', null, false, null],
      ['nz-example/main', 'a', true, '20261213-180822-42d30b88'],
    ])
    expect(r.now).toBe(1796985062)
  })
  test('no checkout on the box', () => expect(parseStatus('norepo=1').error).toMatch(/no ~\/AutoAmb/))
})

describe('box.sh words (the restricted key)', () => {
  test('plain words and base64 go, joined by spaces', () => {
    const b64 = Buffer.from(JSON.stringify({ title: "A b\nc; rm -rf ~", privacy: "private" })).toString("base64")
    expect(boxWords(['youtube', 'apply', 'deadspace.debug', b64])).toBe(`youtube apply deadspace.debug ${b64}`)
  })
  test('anything a shell could read is refused', () => {
    for (const w of ['a b', 'x;rm', '$(id)', '-x', '', 'a|b', "it's"]) expect(() => boxWords(['stream', w])).toThrow(/bad word/)
  })
})
