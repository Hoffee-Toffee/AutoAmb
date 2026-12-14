/** The site's credits (scripts/site-build.js): every file a stream plays is credited, none in doubt. */
import { describe, test, expect, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { creditsFor, creditName, licenceLabel, build } from '../../scripts/site-build.js'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'site-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
const credit = (file, more = {}) => ({ file, title: file, source: 'xeno-canto', sourceUrl: 'https://xeno-canto.org/1', licence: 'CC BY 4.0', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/', recordist: 'someone', ...more })
function project(files, credits) {
  const dir = mkdtempSync(path.join(tmp, 'p-'))
  writeFileSync(path.join(dir, 'files.json'), JSON.stringify(Object.fromEntries(files.map((f) => [f, 'x']))))
  writeFileSync(path.join(dir, 'credits.json'), JSON.stringify(credits))
  return [dir, path.join(dir, 'credits.json')]
}

describe('site credits', () => {
  test('licence names and who made it', () => {
    expect(licenceLabel('Creative Commons Attribution 4.0 International (CC BY 4.0)')).toBe('CC BY 4.0')
    expect(licenceLabel('CC BY-SA 3.0')).toBe('CC BY-SA 3.0')
    expect(licenceLabel('CC0 1.0 Universal')).toBe('CC0')
    expect(licenceLabel('Public Domain Mark 1.0')).toBe('Public domain')
    expect(creditName({ source: 'DOC' })).toBe('Department of Conservation (NZ)')
    expect(creditName({ author: 'name123@hotma...' })).toBe('name123')
    expect(creditName({ recordist: 'craig wilson' })).toBe('craig wilson')
  })
  test('grouped by source, most first, each keeping its folder; share-alike noticed', () => {
    const [dir, file] = project(['Birds/a.mp3', 'Birds/b.mp3', 'Rain/c.mp3'], [credit('Birds/a.mp3', { source: 'DOC' }), credit('Birds/b.mp3', { licence: 'CC BY-SA 4.0' }), credit('Rain/c.mp3'), credit('Rain/unused.mp3')])
    const c = creditsFor(dir, file)
    expect(c.total).toBe(3)
    expect(c.groups.map((g) => [g.source, g.items.length])).toEqual([['xeno-canto', 2], ['Department of Conservation (NZ)', 1]])
    expect(c.groups[0].items.map((i) => i.folder)).toEqual(['Birds', 'Rain'])
    expect(c.shareAlike).toBe(true)
  })
  test('a played file without credits, or in doubt, stops the build', () => {
    expect(() => creditsFor(...project(['Birds/a.mp3'], []))).toThrow(/no credits/)
    expect(() => creditsFor(...project(['Birds/a.mp3'], [credit('Birds/a.mp3', { doubt: true })]))).toThrow(/doubt/)
  })
  test('the page: credits sections by id, Dead Space\'s games and notice, no version', () => {
    const [dir, file] = project(['Birds/a.mp3'], [credit('Birds/a.mp3', { title: 'Tūī <song>' })])
    const out = path.join(tmp, 'out')
    build({ out, credits: { nz: creditsFor(dir, file) } })
    const html = readFileSync(path.join(out, 'index.html'), 'utf8')
    expect(html).toMatch(/id="nz-credits"/)
    expect(html).toContain('Tūī &lt;song&gt;')
    expect(html).not.toMatch(/\{\{|<!--CREDITS-->/)
    expect(html).toMatch(/id="deadspace-credits"/)
    expect(html).toMatch(/Dead Space 3<\/i> \(2013\)/)
    expect(html).toMatch(/<h3>Sound effects <span class="n">4<\/span>/)
    expect(html).toMatch(/<h3>Score <span class="n">4<\/span>/)
    expect(html).toMatch(/<h3>Pictures /)
    expect(html).toMatch(/trademark of Electronic Arts Inc/)
    expect(html).toMatch(/class="rights"/)
    expect(html).toMatch(/<animate attributeName="height"/) // the logo moves by itself
    expect(html).not.toMatch(/class="state"/)
    expect(html).not.toMatch(/v0\.\d|planned|\{\{/)
    expect(html).toMatch(/<details class="credits" id="nz-credits">/)
    expect(html).toMatch(/style\.css\?v=[0-9a-f]{8}/)
  }, 60_000)
})
