/**
 * A new, empty project folder (STREAM-SPEC.md section 4, "New project"):
 *
 *   projects/<slug>/project.json   the engine's defaults, no seed
 *   projects/<slug>/tags.json      {}
 *   projects/<slug>/layers/        empty
 *   projects/<slug>/stream.json    one "main" stream: no layers (a plain dark
 *                                  background) and the project's name in the bar
 *   projects/<slug>/audio/         only with "own audio folder"
 *
 * Refuses an existing folder and any name that isn't a plain folder name.
 * Not built yet: "Copy rules from <project>" (director/render and tags.json).
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'fs'
import path from 'path'
import { formatJson } from './format.js'
import { checkProject, checkStreamJson } from './load.js'

/** "Alien Isolation" → "alien-isolation". */
export function slugify(name) {
  return String(name)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

/** The project folders under `root` (any folder with a project.json). */
export function listProjects(root) {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(path.join(root, d.name, 'project.json')))
    .map((d) => d.name)
    .sort()
}

/** The files a new project starts with, as { relative path: json }. */
export function projectTemplate({ name, library }) {
  return {
    'project.json': {
      name,
      library,
      render: { masterVolume: 0.6, chunkDuration: 15, scheduleGranularity: 0.01 },
      director: {},
    },
    'tags.json': {},
    'stream.json': {
      visuals: { loop: 120, layers: [], bar: { text: { mode: 'static', lines: ['{project}'] } } },
      streams: { main: { kind: 'normal', mode: 'loop' } },
    },
  }
}

/**
 * Create projects/<slug>/ under `root`. `library` is a library name from
 * autoamb.local.json; with `ownAudio`, the project gets its own audio/
 * folder instead (and the library name is just its name). Returns { slug, dir }.
 */
export function createProject(root, { name, library = null, ownAudio = false }) {
  const title = String(name ?? '').trim()
  const slug = slugify(title)
  if (!slug) throw new Error('give the project a name with letters or digits')
  // Names Windows reserves for devices make folders other tools (zips, git elsewhere) trip on.
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(slug)) throw new Error(`"${slug}" is a name Windows reserves: pick another`)
  const dir = path.join(root, slug)
  if (existsSync(dir)) throw new Error(`projects/${slug} exists already`)
  const lib = ownAudio ? title : String(library ?? '').trim()
  if (!lib) throw new Error('choose a library, or the project\'s own audio folder')
  const files = projectTemplate({ name: title, library: lib })
  const problems = [
    ...checkProject({ project: files['project.json'], tags: files['tags.json'], layers: {} }).map((p) => p.message),
    ...checkStreamJson(files['stream.json']),
  ]
  if (problems.length) throw new Error(`the template has problems: ${problems.join('; ')}`)
  mkdirSync(path.join(dir, 'layers'), { recursive: true })
  if (ownAudio) mkdirSync(path.join(dir, 'audio'))
  for (const [file, json] of Object.entries(files)) writeFileSync(path.join(dir, file), formatJson(json))
  return { slug, dir }
}
