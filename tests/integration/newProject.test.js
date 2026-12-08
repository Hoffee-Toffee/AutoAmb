/**
 * "New project" (STREAM-SPEC.md section 4): a folder from the template that
 * passes every schema, compiles with no layers, and has a main stream.
 */
import { describe, test, expect, afterAll } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'fs'
import os from 'os'
import path from 'path'
import { createProject, listProjects, slugify } from '../../src/project/create.js'
import { readProject, loadProject, REPO } from '../../src/project/load.js'
import { readStreamConfig, checkStreamConfig, streamSettings } from '../../src/stream/config.js'

const root = mkdtempSync(path.join(os.tmpdir(), 'autoamb-projects-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('new project', () => {
  test('names become folder names', () => {
    expect(slugify('Alien Isolation')).toBe('alien-isolation')
    expect(slugify('  Café: Night / Rain!  ')).toBe('cafe-night-rain')
    expect(slugify('***')).toBe('')
  })

  test('an empty project from the template is valid, compiles and opens', () => {
    const { slug, dir } = createProject(root, { name: 'Alien Isolation', ownAudio: true })
    expect(slug).toBe('alien-isolation')
    for (const f of ['project.json', 'tags.json', 'stream.json', 'layers', 'audio']) expect(existsSync(path.join(dir, f)), f).toBe(true)
    const read = readProject(dir)
    expect(read.problems).toEqual([])
    const config = loadProject(dir)
    expect(Object.keys(config.layers)).toEqual([])
    expect(config.project.name).toBe('Alien Isolation')
    const s = readStreamConfig(dir)
    expect(s.problems).toEqual([])
    expect(checkStreamConfig(s.config, { dir, project: 'Alien Isolation' }).filter((p) => p.level === 'error')).toEqual([])
    expect(streamSettings(s.config, 'main')).toMatchObject({ mode: 'loop', size: [1920, 1080] })
    expect(listProjects(root)).toEqual(['alien-isolation'])
  })

  test('refuses an existing folder, an empty name and no library', () => {
    expect(() => createProject(root, { name: 'Alien Isolation', ownAudio: true })).toThrow(/exists already/)
    expect(() => createProject(root, { name: '!!!', ownAudio: true })).toThrow(/name/)
    expect(() => createProject(root, { name: 'No Library' })).toThrow(/library/)
  })

  test('the repo lists its projects', () => {
    expect(listProjects(path.join(REPO, 'projects'))).toContain('deadspace')
  })
})

describe('new project: audit regressions', () => {
  test('names Windows reserves for devices are refused', () => {
    for (const name of ['CON', 'nul', 'Aux', 'com1', 'LPT9']) expect(() => createProject(root, { name }), name).toThrow(/reserves/)
    expect(createProject(root, { name: 'Console', ownAudio: true }).slug).toBe('console')
  })
})
