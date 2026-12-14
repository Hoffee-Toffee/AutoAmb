/**
 * What a stream host needs that git doesn't carry (host-bundle, host-sync): the audio the
 * project's layers use, its measurement caches, and the fonts stream.json uses that the repo
 * can't ship.
 */
import { existsSync, readdirSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { loadAudioFiles, normalizeSets } from '../src/utils/audio.js'
import { findFont, readStreamConfig } from '../src/stream/config.js'
import { SUBTEXT, titleAsset } from '../src/stream/logoTitle.js'
import { HEADING, SUBTEXT as VERSION_TEXT } from '../src/stream/brand.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * The fonts the visuals use that aren't in the repo's assets/fonts/: { files: [path], missing: [name] }.
 * Only ever copied to our own hosts, never into the repo (their licences don't allow it).
 */
export function hostFonts(projectDir) {
  const { config } = readStreamConfig(projectDir)
  const bar = config.visuals?.bar ?? {}
  // The logo's version text is drawn ahead (assets/titles/, scripts/make-title.js); Lucida only if it isn't.
  // The heading (visuals.heading) is drawn on the host, in the logo's font.
  const wanted = [bar.font, existsSync(titleAsset(VERSION_TEXT)) ? null : SUBTEXT.font, config.visuals?.heading ? HEADING.font : null].filter(Boolean)
  const shipped = path.join(ROOT, 'assets', 'fonts')
  const files = []
  const missing = []
  for (const name of new Set(wanted)) {
    const file = findFont(name, projectDir)
    if (!file) missing.push(name)
    else if (path.dirname(file) !== shipped) files.push(file) // else in git already
  }
  return { files, missing }
}

/**
 * The audio the layers play, as a pack takes it: Map(library path → file on this machine), and
 * problems (listed files moved or missing).
 */
export async function usedAudio(mainConfig) {
  const files = new Map()
  const problems = []
  const quiet = console.log
  for (const [layerName, layer] of Object.entries(mainConfig.layers)) {
    console.log = () => {}
    let data
    try {
      data = await loadAudioFiles(layerName, { ...layer, sets: normalizeSets(layer.sets) }, mainConfig.config)
    } finally {
      console.log = quiet
    }
    for (const [from, to] of Object.entries(data.moved ?? {})) problems.push(`${layerName}: ${from} moved to ${to}`)
    for (const p of data.missing ?? []) problems.push(`${layerName}: ${p} not found (left out)`)
    for (const list of Object.values(data.validFiles)) {
      for (const file of list) {
        const rel = layer.fileList ? file : `${layer.category}/${file}`
        files.set(rel.split(path.sep).join('/'), path.join(mainConfig.config.audioDir, rel))
      }
    }
  }
  return { files, problems }
}

/** Every file in a folder, recursively: [relative path with /]. */
export function filesUnder(dir, rel = '') {
  let entries
  try {
    entries = readdirSync(path.join(dir, rel), { withFileTypes: true })
  } catch {
    return []
  }
  return entries.flatMap((e) => {
    const p = rel ? `${rel}/${e.name}` : e.name
    return e.isDirectory() ? filesUnder(dir, p) : e.isFile() ? [p] : []
  })
}
