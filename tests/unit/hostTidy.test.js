import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync, readFileSync, utimesSync, statSync } from 'fs'
import { gunzipSync } from 'zlib'
import os from 'os'
import path from 'path'
import { runDirs, tidy } from '../../scripts/host-tidy.js'

const DAY = 24 * 3600
describe('host-tidy', () => {
  let out
  beforeEach(() => { out = mkdtempSync(path.join(os.tmpdir(), 'tidy-')) })
  afterEach(() => rmSync(out, { recursive: true, force: true }))

  const log = (dir, name, ageDays) => {
    mkdirSync(dir, { recursive: true })
    const f = path.join(dir, name)
    writeFileSync(f, JSON.stringify({ id: name }))
    const t = Date.now() / 1000 - ageDays * DAY
    utimesSync(f, t, t)
    return f
  }

  it('finds every stream\'s runs folder', () => {
    log(path.join(out, 'deadspace', 'debug', 'runs'), 'a.json', 0)
    log(path.join(out, 'deadspace', 'main', 'runs'), 'b.json', 0)
    expect(runDirs(out).map((d) => path.relative(out, d)).sort()).toEqual([path.join('deadspace', 'debug', 'runs'), path.join('deadspace', 'main', 'runs')])
  })

  it('zips logs idle for a day, keeping their age, and deletes them after a week', () => {
    const runs = path.join(out, 'p', 's', 'runs')
    log(runs, 'today.json', 0.2)
    const old = log(runs, 'yesterday.json', 1.5)
    log(runs, 'lastweek.json', 8)
    log(runs, 'zipped-lastweek.json.gz', 9)
    const r = tidy([runs])
    expect(r.zipped.map((f) => path.basename(f))).toEqual(['yesterday.json'])
    expect(readdirSync(runs).sort()).toEqual(['today.json', 'yesterday.json.gz'])
    expect(JSON.parse(gunzipSync(readFileSync(`${old}.gz`)))).toEqual({ id: 'yesterday.json' })
    expect(Math.abs(statSync(`${old}.gz`).mtimeMs / 1000 - (Date.now() / 1000 - 1.5 * DAY))).toBeLessThan(5)
  })

  it('changes nothing on a dry run', () => {
    const runs = path.join(out, 'p', 's', 'runs')
    log(runs, 'yesterday.json', 1.5)
    log(runs, 'lastweek.json', 8)
    const r = tidy([runs], { dryRun: true })
    expect([r.zipped.length, r.deleted.length]).toEqual([1, 1])
    expect(readdirSync(runs).sort()).toEqual(['lastweek.json', 'yesterday.json'])
  })
})
