// Audio processing utility functions
import { promises as fs } from 'fs'
import { mergeOwn } from './fileOptions.js'
import path from 'path'
import {
  getAudioDuration as getAudioDurationCli,
  getAudioChannels as getAudioChannelsCli,
  validateAudioFile as validateAudioFileCli,
  measureAudio,
} from './ffmpeg.js'
import { gaussianClamp } from './math.js'
import { random } from './rng.js'
import { fileURLToPath } from 'url'
import { resolveListed } from './library.js'
import { fadesOf, quietOf, usesAutoCrossfade, usesQuiet, hitsOf, levelsOf, usesHits, usesLevels, HITS_VERSION } from './envelopes.js'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
export function normalizeSets(sets) {
  if (typeof sets === 'string') {
    return { main: [sets] }
  }
  if (Array.isArray(sets)) {
    return { main: sets }
  }
  if (typeof sets === 'object' && sets !== null) {
    const newSets = {}
    for (const key in sets) {
      if (Object.prototype.hasOwnProperty.call(sets, key)) {
        const value = sets[key]
        if (typeof value === 'string') {
          newSets[key] = [value]
        } else if (Array.isArray(value)) {
          newSets[key] = value
        }
      }
    }
    return newSets
  }
  return {}
}

export async function getAudioDuration(filePath) {
  try {
    const duration = await getAudioDurationCli(filePath)
    if (duration <= 0) {
      console.warn(
        `Invalid duration (${duration}) for ${filePath} from CLI util.`,
      )
      return 0
    }
    return duration
  } catch (err) {
    console.warn(
      `Failed to get duration for ${filePath} using CLI util: ${err.message}`,
    )
    return 0
  }
}

// A file's channel layout never changes: probe it once per process. Every
// chunk asks for every sound's layout, which was ~65 ffprobe runs per chunk.
const channelsMemo = new Map()

export async function getAudioChannels(filePath) {
  if (!channelsMemo.has(filePath)) channelsMemo.set(filePath, probeChannels(filePath))
  return channelsMemo.get(filePath)
}

async function probeChannels(filePath) {
  try {
    const channelLayout = await getAudioChannelsCli(filePath)
    return channelLayout
  } catch (err) {
    console.warn(
      `Failed to get channels for ${filePath} using CLI util: ${err.message}`,
    )
    return 'unknown'
  }
}

export function weightedRandomFile(files, playCounts, lastPlayed, fileWeights) {
  const weights = files.map((file, index) => {
    if (file === lastPlayed) return 0
    // Favour files played less than their share (a weight w aims for w shares).
    const w = fileWeights?.[index] ?? 1
    return w > 0 ? w / (1 + (playCounts[index] || 0) / w) : 0
  })

  const totalWeight = weights.reduce((sum, w) => sum + w, 0)
  if (totalWeight === 0) {
    return files[Math.floor(random() * files.length)]
  }

  let r = random() * totalWeight
  for (let i = 0; i < files.length; i++) {
    r -= weights[i]
    if (r <= 0) return files[i]
  }
  return files[files.length - 1]
}

/**
 * Shuffle bag (round robin in a shuffled order): every file of a set plays
 * once, in a random order, before any plays again; then the bag is
 * reshuffled, never starting with the file that just played. The order
 * comes from the chain's seeded random (seed, layer, activation), so it is
 * deterministic. A bag lives as long as its per-set state object (one per
 * activation / epoch chain).
 *
 * Per-file weights make a weighted bag: a whole number is that many places in
 * each round, a fraction the chance of one more (0.25: in about 1 round in 4).
 */
const bags = new WeakMap()
export function shuffleBagFile(files, state, lastPlayed, fileWeights) {
  let bag = bags.get(state)
  if (!bag || bag.files !== files || bag.queue.length === 0) {
    const queue = fileWeights ? weightedRound(files, fileWeights) : [...files]
    for (let i = queue.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1))
      ;[queue[i], queue[j]] = [queue[j], queue[i]]
    }
    if (queue.length > 1 && queue[0] === lastPlayed) {
      const j = 1 + Math.floor(random() * (queue.length - 1))
      ;[queue[0], queue[j]] = [queue[j], queue[0]]
    }
    bag = { files, queue }
    bags.set(state, bag)
  }
  return bag.queue.shift()
}

/** One round of a weighted bag (never empty: the heaviest file if no file made it). */
function weightedRound(files, weights) {
  const out = []
  files.forEach((f, i) => {
    const w = Math.max(0, weights[i] ?? 1)
    let n = Math.floor(w)
    if (w > n && random() < w - n) n++
    for (let k = 0; k < n; k++) out.push(f)
  })
  if (!out.length) out.push(files[weights.indexOf(Math.max(...weights))] ?? files[0])
  return out
}

/**
 * Pick a set's next file. order: 'weighted' (default: random, favouring
 * files played less, never the last one) or 'shuffle' (a shuffle bag).
 */
export function selectFile(
  files,
  playCounts,
  lastPlayed,
  cycleFiles,
  setIndex,
  order = 'weighted',
  fileWeights = null,
) {
  if (!files || files.length === 0) {
    console.warn('No valid files provided to selectFile')
    return null
  }

  if (cycleFiles) {
    return files[setIndex % files.length]
  }
  if (order === 'shuffle' && playCounts) return shuffleBagFile(files, playCounts, lastPlayed, fileWeights)
  return weightedRandomFile(files, playCounts, lastPlayed, fileWeights)
}

export async function validateAudioFile(filePath) {
  try {
    const isValid = await validateAudioFileCli(filePath)
    if (!isValid) {
      console.warn(
        `Validation failed for ${filePath} (as reported by CLI util).`,
      )
    }
    return isValid
  } catch (error) {
    console.warn(
      `Error during validation for ${filePath} with CLI util: ${error.message}`,
    )
    return false
  }
}

// Bump when cached data changes meaning (v2: durations measured by decoding;
// v3: per-file loudness).
const CACHE_VERSION = 3

/**
 * Measurements of every file in one library folder (duration, loudness),
 * kept in <cacheDir>/files-<folder>.json and reused while a file's size and
 * modified time are unchanged. So re-linking files to layers or sets only
 * measures files never seen before, and unused files can show durations too.
 */
const stores = new Map()
export async function measurementStore(cacheDir, folder) {
  const file = path.join(cacheDir, `files-${folder}.json`)
  if (stores.has(file)) return stores.get(file)
  let data = { version: CACHE_VERSION, files: {} }
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
    if (parsed.version === CACHE_VERSION) data = parsed
  } catch {}
  let dirty = false
  const store = {
    data,
    /** { duration, loudness } for a valid file, else null. */
    async measure(name, filePath) {
      const stat = await fs.stat(filePath).catch(() => null)
      if (!stat) return null
      let known = data.files[name]
      // The library store (keyed by library path) reuses what the older
      // per-folder stores measured, while the file is unchanged.
      if (!known && folder === 'library' && name.includes('/')) {
        const legacy = await measurementStore(cacheDir, name.slice(0, name.lastIndexOf('/')).replace(/[\\/]/g, '_'))
        const old = legacy.data.files[name.slice(name.lastIndexOf('/') + 1)]
        if (old && old.size === stat.size && old.mtimeMs === stat.mtimeMs) {
          data.files[name] = known = { ...old }
          dirty = true
        }
      }
      if (known && known.size === stat.size && known.mtimeMs === stat.mtimeMs) return known.valid ? known : null
      const valid = await validateAudioFile(filePath)
      const m = valid ? await measureAudio(filePath).catch(() => ({ duration: 0, loudness: -Infinity })) : { duration: 0, loudness: -Infinity }
      data.files[name] = {
        valid: valid && m.duration > 0,
        duration: m.duration,
        loudness: Number.isFinite(m.loudness) ? m.loudness : null,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      }
      dirty = true
      return data.files[name].valid ? data.files[name] : null
    },
    /** A moved file keeps its measurements under its new name. */
    copy(from, to) {
      if (!data.files[from]) return
      data.files[to] = { ...data.files[from] }
      dirty = true
    },
    async save() {
      if (!dirty) return
      await fs.mkdir(cacheDir, { recursive: true })
      await fs.writeFile(file, JSON.stringify(data))
      dirty = false
    },
  }
  stores.set(file, store)
  return store
}

/** Every file the layer's patterns match, with its size: { file: bytes }, sorted. */
async function fileStamps(dir, sets) {
  const res = Object.values(sets).flat().map((r) => new RegExp(`^${r}$`))
  const names = (await fs.readdir(dir).catch(() => [])).filter((f) => res.some((r) => r.test(f))).sort()
  const out = {}
  for (const name of names) out[name] = (await fs.stat(path.join(dir, name)).catch(() => null))?.size ?? null
  return out
}

/**
 * Each set's per-file settings, keyed by the name the file was found under (a moved file keeps its settings):
 * { set: { name: {...} } }. A file's own settings (fileSettings.json, `fileLevel`: library path → trims, fades,
 * level; made in the file editor) apply in every set; a set's settings for it (compiled `fileSettings`) win.
 */
export function fileOptions(layerData, found, fileLevel = {}) {
  const out = {}
  if (Object.keys(fileLevel).length) {
    for (const [set, list] of Object.entries(layerData.sets ?? {})) {
      for (const p of Array.isArray(list) ? list : []) {
        const now = found.get(p)
        const own = now && mergeOwn(fileLevel[now] ?? fileLevel[p], undefined)
        if (own) (out[set] ??= {})[now] = own
      }
    }
  }
  for (const [set, byPath] of Object.entries(layerData.fileSettings ?? {})) {
    for (const [p, v] of Object.entries(byPath)) {
      const now = found.get(p)
      if (now) (out[set] ??= {})[now] = mergeOwn(out[set]?.[now], v)
    }
  }
  return out
}

/**
 * A layer whose sets list library paths (LIBRARY-SPEC.md; compiled with
 * `fileList: true`): each set plays its files in the listed order. A listed
 * file that isn't on disk is looked up by its fingerprint (`config.fileIds`,
 * path → id): when found elsewhere the layer plays it from there (`moved`),
 * else it's left out (`missing`). Both are returned so callers can warn.
 */
async function loadListedFiles(layerName, layerData, config) {
  const cacheDir = config.cacheDir ?? path.join(__dirname, '..', '..', 'cache')
  const cacheFile = path.join(cacheDir, `${layerName}_audio_cache.json`)
  const useCache = !process.argv.includes('--no-cache')
  const sets = Object.keys(layerData.sets)
  const listed = [...new Set(Object.values(layerData.sets).flat())]
  const auto = usesAutoCrossfade(layerData)
  const quiet = usesQuiet(layerData)
  const quietKey = JSON.stringify([layerData.quiet ?? {}, Boolean(layerData.holdFile)])
  const hits = usesHits(layerData)
  const levels = usesLevels(layerData)
  const { found, moved, missing } = await resolveListed(config.audioDir ?? '', cacheDir, listed, config.fileIds ?? {})
  const stamps = {}
  for (const p of listed) {
    const now = found.get(p)
    stamps[p] = now ? [now, (await fs.stat(path.join(config.audioDir, now)).catch(() => null))?.size ?? null] : null
  }
  if (useCache) {
    try {
      const c = JSON.parse(await fs.readFile(cacheFile, 'utf8'))
      // crossfade "auto" needs each file's built-in fades (kept in this cache, so packs carry them).
      if (c.version === CACHE_VERSION && c.fileList && JSON.stringify(c.sets) === JSON.stringify(layerData.sets) && JSON.stringify(c.stamps) === JSON.stringify(stamps) && (c.fades || !auto) && (!quiet || c.quietKey === quietKey) && (c.hitsVersion === HITS_VERSION || !hits) && (c.levels || !levels)) {
        return { ...c, playCounts: Object.fromEntries(sets.map((s) => [s, {}])), moved, missing, options: fileOptions(layerData, found, config.fileSettings) }
      }
    } catch {}
  }
  const store = await measurementStore(cacheDir, 'library')
  const validFiles = {}
  const durations = {}
  const loudness = {}
  const playCounts = {}
  const lastPlayedFiles = {}
  for (const set of sets) {
    validFiles[set] = []
    durations[set] = []
    loudness[set] = []
    for (const p of layerData.sets[set]) {
      const now = found.get(p)
      if (!now) continue
      const m = await store.measure(now, path.join(config.audioDir, now))
      if (!m || !(m.duration > 0)) {
        console.warn(`Skipping invalid ${layerName} ${set} audio file: ${now}`)
        continue
      }
      validFiles[set].push(now)
      durations[set].push(m.duration)
      loudness[set].push(Number.isFinite(m.loudness) ? m.loudness : null)
    }
    if (!validFiles[set].length) console.warn(`No valid files found for ${layerName} set: ${set}`)
    playCounts[set] = {}
    lastPlayedFiles[set] = null
  }
  if (missing.length) console.warn(`${layerName}: ${missing.length} listed file(s) not found: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ', …' : ''}`)
  await store.save()
  const out = { version: CACHE_VERSION, fileList: true, sets: layerData.sets, validFiles, lastPlayedFiles, durations, loudness, stamps }
  if (auto) out.fades = await fadesOf(validFiles, config.audioDir, cacheDir)
  // Stingers: where each file hits; music a cut stops: its level over time (kept here, so packs carry them).
  if (hits) Object.assign(out, { hits: await hitsOf(validFiles, config.audioDir, cacheDir), hitsVersion: HITS_VERSION })
  if (levels) out.levels = await levelsOf(validFiles, config.audioDir, cacheDir)
  // enter / leave "quiet": each file's quiet regions (kept in this cache, so packs carry them).
  if (quiet) {
    out.quiet = await quietOf(validFiles, config.audioDir, cacheDir, { ...layerData.quiet, loops: Boolean(layerData.holdFile) })
    out.quietKey = quietKey
  }
  try {
    await fs.mkdir(cacheDir, { recursive: true })
    await fs.writeFile(cacheFile, JSON.stringify(out, null, 2))
  } catch (error) {
    console.warn(`Failed to save cache for ${layerName}: ${error.message}`)
  }
  return { ...out, playCounts, moved, missing, options: fileOptions(layerData, found, config.fileSettings) }
}

export async function loadAudioFiles(layerName, layerData, config) {
  if (layerData.fileList) return loadListedFiles(layerName, layerData, config)
  const files = await loadFolderFiles(layerName, layerData, config)
  // crossfade "auto": each file's built-in fades, from its cached envelope.
  const cacheDir = config.cacheDir ?? path.join(__dirname, '..', '..', 'cache')
  const dir = path.join(config.audioDir ?? '', layerData.category ?? '')
  let out = files
  if (usesAutoCrossfade(layerData) && !files.fades) out = { ...out, fades: await fadesOf(files.validFiles ?? {}, dir, cacheDir) }
  if (usesQuiet(layerData) && !files.quiet) out = { ...out, quiet: await quietOf(files.validFiles ?? {}, dir, cacheDir, { ...layerData.quiet, loops: Boolean(layerData.holdFile) }) }
  if (usesHits(layerData) && files.hitsVersion !== HITS_VERSION) out = { ...out, hits: await hitsOf(files.validFiles ?? {}, dir, cacheDir), hitsVersion: HITS_VERSION }
  if (usesLevels(layerData) && !files.levels) out = { ...out, levels: await levelsOf(files.validFiles ?? {}, dir, cacheDir) }
  return out
}

/** The older form: each set is regexes over the names in one folder (`category`). */
async function loadFolderFiles(layerName, layerData, config) {
  // A project keeps its own cache (config.cacheDir); packs use engine/cache.
  const cacheDir = config.cacheDir ?? path.join(__dirname, '..', '..', 'cache')
  const cacheFile = path.join(cacheDir, `${layerName}_audio_cache.json`)
  const useCache = !process.argv.includes('--no-cache')

  // Try to load from cache
  if (useCache) {
    try {
      await fs.access(cacheFile)
      const cacheData = await fs.readFile(cacheFile, 'utf8')
      const parsedCache = JSON.parse(cacheData)

      // Validate cache structure
      if (
        parsedCache.version === CACHE_VERSION &&
        parsedCache.validFiles &&
        parsedCache.lastPlayedFiles &&
        parsedCache.durations &&
        parsedCache.loudness &&
        // Regenerate when the set patterns or folder change, not only when
        // set names change — otherwise edited regexes keep stale file lists.
        parsedCache.category === layerData.category &&
        JSON.stringify(parsedCache.sets) === JSON.stringify(layerData.sets) &&
        // ... and when a matching file is added, removed or changed (by size),
        // so an edited file is measured again (length, loudness).
        JSON.stringify(parsedCache.stamps) === JSON.stringify(await fileStamps(path.join(config.audioDir, layerData.category), layerData.sets))
      ) {
        const playCounts = {}
        for (const set in parsedCache.validFiles) {
          playCounts[set] = {}
        }
        return { ...parsedCache, playCounts }
      } else {
        console.warn(`Invalid cache for '${layerName}', regenerating...`)
      }
    } catch (error) {
      console.log(`Generating cache for '${layerName}'...`)
    }
  }

  // Process audio files if cache is not used or invalid
  const layerDir = path.join(config.audioDir, layerData.category)
  const validFiles = {}
  const playCounts = {}
  const lastPlayedFiles = {}
  const durations = {}
  const loudness = {}
  const sets = Object.keys(layerData.sets)

  try {
    // Sorted: readdir order differs by filesystem (e.g. Android), and the
    // order decides which file an index or a shuffle picks.
    const filesInDir = (await fs.readdir(layerDir)).sort()
    const store = await measurementStore(cacheDir, layerData.category)
    for (const set of sets) {
      const regexes = layerData.sets[set]
      const setFiles = filesInDir.filter((file) =>
        regexes.some((regex) => new RegExp(`^${regex}$`).test(file)),
      )

      if (setFiles.length === 0) {
        console.warn(
          `No files found for ${layerName} set: ${set} in directory ${layerDir} with regexes ${regexes.join(
            ', ',
          )}`,
        )
      }

      validFiles[set] = []
      durations[set] = []
      loudness[set] = []
      for (const file of setFiles) {
        const filePath = path.join(layerDir, file)
        const measured = await store.measure(file, filePath)
        if (measured) {
          const duration = measured.duration
          if (duration > 0) {
            validFiles[set].push(file)
            durations[set].push(duration)
            // JSON has no -Infinity: silent files are stored as null.
            loudness[set].push(Number.isFinite(measured.loudness) ? measured.loudness : null)
          } else {
            console.warn(
              `Skipping ${layerName} ${set} audio file ${file}: Invalid duration (${duration})`,
            )
          }
        } else {
          console.warn(
            `Skipping invalid ${layerName} ${set} audio file: ${file}`,
          )
        }
      }

      if (validFiles[set].length === 0) {
        console.warn(`No valid files found for ${layerName} set: ${set}`)
      }

      playCounts[set] = {}
      lastPlayedFiles[set] = null
    }

    await store.save()
    // Save to cache
    try {
      await fs.mkdir(cacheDir, { recursive: true })
      await fs.writeFile(
        cacheFile,
        JSON.stringify(
          {
            version: CACHE_VERSION,
            category: layerData.category,
            sets: layerData.sets,
            validFiles,
            lastPlayedFiles,
            durations,
            loudness,
            stamps: await fileStamps(layerDir, layerData.sets),
          },
          null,
          2,
        ),
      )
      console.log(`Saved audio data cache for ${layerName} to ${cacheFile}`)
    } catch (error) {
      console.warn(`Failed to save cache for ${layerName}: ${error.message}`)
    }
  } catch (error) {
    console.error(
      `Error reading directory for ${layerName} (${layerDir}): ${error.message}`,
    )
    for (const set of sets) {
      validFiles[set] = []
      playCounts[set] = []
      lastPlayedFiles[set] = null
      durations[set] = []
      loudness[set] = []
    }
  }

  return { validFiles, playCounts, lastPlayedFiles, durations, loudness }
}

export function generatePosition() {
  return {
    pan: gaussianClamp(0.5, 0.25) * (random() < 0.5 ? -1 : 1),
    dist: gaussianClamp(0.75, 0.25),
  }
}
