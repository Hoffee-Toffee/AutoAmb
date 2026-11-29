// Audio processing utility functions
import { promises as fs } from 'fs'
import path from 'path'
import {
  getAudioDuration as getAudioDurationCli,
  getAudioChannels as getAudioChannelsCli,
  validateAudioFile as validateAudioFileCli,
} from './ffmpeg.js'
import { gaussianClamp } from './math.js'
import { random } from './rng.js'
import { fileURLToPath } from 'url'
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

export async function getAudioChannels(filePath) {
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

export function weightedRandomFile(files, playCounts, lastPlayed) {
  const weights = files.map((file, index) => {
    if (file === lastPlayed) return 0
    return 1 / (1 + (playCounts[index] || 0))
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

export function selectFile(
  files,
  playCounts,
  lastPlayed,
  cycleFiles,
  setIndex,
) {
  if (!files || files.length === 0) {
    console.warn('No valid files provided to selectFile')
    return null
  }

  if (cycleFiles) {
    return files[setIndex % files.length]
  }
  return weightedRandomFile(files, playCounts, lastPlayed)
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

// Bump when cached data changes meaning (v2: durations measured by decoding).
const CACHE_VERSION = 2

export async function loadAudioFiles(layerName, layerData, config) {
  const cacheDir = path.join(__dirname, '..', '..', 'cache')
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
        // Regenerate when the set patterns or folder change, not only when
        // set names change — otherwise edited regexes keep stale file lists.
        parsedCache.category === layerData.category &&
        JSON.stringify(parsedCache.sets) === JSON.stringify(layerData.sets)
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
  const sets = Object.keys(layerData.sets)

  try {
    const filesInDir = await fs.readdir(layerDir)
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
      for (const file of setFiles) {
        const filePath = path.join(layerDir, file)
        if (await validateAudioFile(filePath)) {
          const duration = await getAudioDuration(filePath)
          if (duration > 0) {
            validFiles[set].push(file)
            durations[set].push(duration)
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
    }
  }

  return { validFiles, playCounts, lastPlayedFiles, durations }
}

export function generatePosition() {
  return {
    pan: gaussianClamp(0.5, 0.25) * (random() < 0.5 ? -1 : 1),
    dist: gaussianClamp(0.75, 0.25),
  }
}
